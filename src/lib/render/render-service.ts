// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render service — T07/T08
 * Orchestrates job creation, submission, polling, and completion.
 * Does not directly modify domain Stores.
 */

import type { GenerationJob } from '@/lib/render/types';
import { normalizeRenderError } from '@/lib/render/types';
import type { RenderRequest } from './providers/provider-adapter';
import { getAdapter } from './render-router';
import { useRenderJobStore } from '@/stores/render-job-store';

export interface RenderServiceOptions {
  pollIntervalMs?: number;
  maxPollDurationMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 2000;
const SLOW_POLL_AFTER_MS = 30_000;
const SLOW_POLL_INTERVAL_MS = 5000;

/**
 * Creates and submits a render job.
 * Persists the job before submission so no remote work is ever lost.
 * Returns the job ID immediately; use polling or job store subscription for updates.
 */
export async function submitRenderJob(input: RenderRequest): Promise<string> {
  const store = useRenderJobStore.getState();

  // Check for existing active/completed job with same fingerprint
  const duplicate = store.findDuplicate(input);
  if (duplicate && (duplicate.status === 'submitted' || duplicate.status === 'running')) {
    return duplicate.id;
  }

  // Create job record before any network activity
  const job = store.createJob({
    projectId: input.projectId,
    shotId: input.shotId,
    type: input.type,
    backend: input.backend,
    providerId: input.providerId,
    modelId: input.modelId,
    workflowId: input.workflowId,
    inputAssetIds: input.inputAssetIds,
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    parameters: input.parameters,
  });

  // Validate first (does not call remote)
  const adapter = getAdapter(input.backend);
  try {
    await adapter.validate(input);
  } catch (err) {
    const error = normalizeRenderError(err);
    store.markFailed(job.id, error.code, error.message, false);
    throw err;
  }

  // Submit to remote
  try {
    const submitted = await adapter.submit(input);
    store.markSubmitted(job.id, submitted.remoteTaskId, submitted.instanceId);
    return job.id;
  } catch (err) {
    const error = normalizeRenderError(err);
    store.markFailed(job.id, error.code, error.message, error.unknownOutcome);
    throw err;
  }
}

/**
 * Polls a job until it reaches a terminal state.
 * Returns when the job succeeds or fails.
 * Safe to call for unknown-outcome jobs (treats them like submitted).
 */
export async function pollJobUntilDone(jobId: string): Promise<GenerationJob> {
  const store = useRenderJobStore.getState();
  const startMs = Date.now();

  return new Promise((resolve, reject) => {
    const poll = async () => {
      const job = useRenderJobStore.getState().getJob(jobId);
      if (!job) { reject(new Error(`Job ${jobId} not found`)); return; }
      if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled') {
        resolve(job);
        return;
      }

      try {
        const adapter = getAdapter(job.backend);
        const statusResult = await adapter.getStatus(job);

        if (statusResult.status === 'running') {
          useRenderJobStore.getState().markRunning(jobId, statusResult.progress);
        } else if (statusResult.status === 'succeeded') {
          // Downloads are handled separately to keep this function lightweight
          useRenderJobStore.getState().markSucceeded(jobId, statusResult.outputAssetIds ?? []);
          resolve(useRenderJobStore.getState().getJob(jobId)!);
          return;
        } else if (statusResult.status === 'failed') {
          useRenderJobStore.getState().markFailed(
            jobId,
            statusResult.errorCode ?? 'COMFY_TASK_FAILED',
            statusResult.errorMessage ?? 'Unknown error',
            statusResult.unknownOutcome ?? false,
          );
          resolve(useRenderJobStore.getState().getJob(jobId)!);
          return;
        }
      } catch (err) {
        // Network error during polling — do not fail the job, retry next interval
        console.warn(`[render-service] Poll error for job ${jobId}:`, err);
      }

      const elapsed = Date.now() - startMs;
      const interval = elapsed > SLOW_POLL_AFTER_MS ? SLOW_POLL_INTERVAL_MS : DEFAULT_POLL_INTERVAL_MS;
      setTimeout(poll, interval);
    };

    poll();
  });
}

/**
 * Downloads outputs for a succeeded job and updates outputAssetIds.
 */
export async function downloadJobOutputs(
  jobId: string,
  onAssetCreated: (asset: import('@/lib/render/types').AssetRecord) => void,
): Promise<void> {
  const job = useRenderJobStore.getState().getJob(jobId);
  if (!job || job.status !== 'succeeded') return;

  const adapter = getAdapter(job.backend);
  if (!adapter.downloadOutputs) return;

  const assets = await adapter.downloadOutputs(job);
  for (const asset of assets) {
    onAssetCreated(asset);
  }

  useRenderJobStore.getState().markSucceeded(jobId, assets.map((a) => a.id));
}
