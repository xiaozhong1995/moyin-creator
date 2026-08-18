// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render service — T07/T08
 * Orchestrates job creation, submission, polling, and completion.
 * Does not directly modify domain Stores.
 */

import type { GenerationJob } from '@/lib/render/types';
import { normalizeRenderError, isTerminalStatus, isActiveStatus } from '@/lib/render/types';
import type { RenderRequest } from './providers/provider-adapter';
import { getAdapter } from './render-router';
import { useRenderJobStore } from '@/stores/render-job-store';

export interface RenderServiceOptions {
  pollIntervalMs?: number;
  maxPollDurationMs?: number;
}

/**
 * Creates a persisted job and lets the instance scheduler submit it when a
 * compatible GPU is free. This is the entry point for multi-instance render
 * queues; submitRenderJob remains available for providers that submit inline.
 */
export async function enqueueRenderJob(input: RenderRequest): Promise<string> {
  const store = useRenderJobStore.getState();
  const duplicate = store.findDuplicate(input);
  if (duplicate && isActiveStatus(duplicate.status)) return duplicate.id;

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
  return job.id;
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
  if (duplicate && isActiveStatus(duplicate.status)) {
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
    store.markUploading(job.id);
    const submitted = await adapter.submit(input);
    if (submitted.parameters) store.updateJob(job.id, { parameters: { ...store.getJob(job.id)?.parameters, ...submitted.parameters } });
    store.markSubmitted(job.id, submitted.remoteTaskId, submitted.instanceId);
    return job.id;
  } catch (err) {
    const error = normalizeRenderError(err);
    store.markFailed(job.id, error.code, error.message, error.unknownOutcome);
    throw err;
  }
}

/** Re-submit a completed failure as a new remote job while preserving its request parameters. */
export async function retryRenderJob(jobId: string): Promise<string> {
  const job = useRenderJobStore.getState().getJob(jobId);
  if (!job) throw new Error(`Render job ${jobId} not found`);
  if (job.status !== 'failed' && job.status !== 'archive_failed') {
    throw new Error(`Render job ${jobId} is not retryable from status ${job.status}`);
  }
  const request: RenderRequest = {
    projectId: job.projectId,
    shotId: job.shotId,
    type: job.type,
    backend: job.backend,
    providerId: job.providerId,
    modelId: job.modelId,
    workflowId: job.workflowId,
    inputAssetIds: job.inputAssetIds,
    prompt: job.prompt,
    negativePrompt: job.negativePrompt,
    parameters: {
      ...job.parameters,
      ...(job.parameters.h3ReferenceManifest ? { h3ReferenceManifest: job.parameters.h3ReferenceManifest } : {}),
      ...(job.parameters.finalPrompt ? { finalPrompt: job.parameters.finalPrompt } : {}),
      ...(job.parameters.directorImageInputsSnapshot ? { directorImageInputsSnapshot: job.parameters.directorImageInputsSnapshot } : {}),
      ...(job.parameters.ignoredInputs ? { ignoredInputs: job.parameters.ignoredInputs } : {}),
    },
  };
  return job.backend === 'comfyui' || job.backend === 'comfyui_image' ? enqueueRenderJob(request) : submitRenderJob(request);
}

/** Cancels a remote task when the backend supports cancellation, then closes the local job. */
export async function cancelRenderJob(jobId: string): Promise<void> {
  const store = useRenderJobStore.getState();
  const job = store.getJob(jobId);
  if (!job || !isActiveStatus(job.status)) return;
  const adapter = getAdapter(job.backend);
  await adapter.cancel?.(job);
  store.markCancelled(jobId);
}

/** Dedupes concurrent pollers for the same job so only one poll loop runs at a time. */
const _activePolls = new Map<string, Promise<GenerationJob>>();

/**
 * Polls a job until it reaches a terminal state.
 * Returns when the job succeeds, fails, is cancelled, or its outcome becomes unknown.
 * Concurrent calls for the same jobId share a single underlying poll loop.
 */
export function pollJobUntilDone(jobId: string): Promise<GenerationJob> {
  const existing = _activePolls.get(jobId);
  if (existing) return existing;

  const promise = pollJobUntilDoneInternal(jobId).finally(() => {
    _activePolls.delete(jobId);
  });
  _activePolls.set(jobId, promise);
  return promise;
}

async function pollJobUntilDoneInternal(jobId: string): Promise<GenerationJob> {
  const startMs = Date.now();

  return new Promise((resolve, reject) => {
    const poll = async () => {
      const job = useRenderJobStore.getState().getJob(jobId);
      if (!job) { reject(new Error(`Job ${jobId} not found`)); return; }
      if (isTerminalStatus(job.status)) {
        resolve(job);
        return;
      }
      if (job.status === 'queued') {
        setTimeout(poll, DEFAULT_POLL_INTERVAL_MS);
        return;
      }

      try {
        const adapter = getAdapter(job.backend);
        const statusResult = await adapter.getStatus(job);

        // Re-check terminal status right before writing — another writer
        // (e.g. cancel, or a concurrent submit path) may have already resolved it.
        const current = useRenderJobStore.getState().getJob(jobId);
        if (!current) { reject(new Error(`Job ${jobId} not found`)); return; }
        if (isTerminalStatus(current.status)) {
          resolve(current);
          return;
        }

        if (statusResult.status === 'running') {
          useRenderJobStore.getState().markRunning(jobId, statusResult.progress);
        } else if (statusResult.status === 'succeeded') {
          // Downloads are handled separately to keep this function lightweight
          useRenderJobStore.getState().markSucceeded(jobId, statusResult.outputAssetIds ?? [], statusResult.remoteOutputs);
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
        } else if (statusResult.status === 'unknown') {
          // Do not poll indefinitely on an unresolvable status — surface it for reconciliation.
          useRenderJobStore.getState().markFailed(
            jobId,
            statusResult.errorCode ?? 'COMFY_TASK_UNKNOWN',
            statusResult.errorMessage ?? 'Job outcome could not be determined',
            true,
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
  onAssetCreated: (asset: import('@/lib/render/types').AssetRecord) => void | Promise<void>,
): Promise<void> {
  const job = useRenderJobStore.getState().getJob(jobId);
  if (!job || !['succeeded', 'downloading', 'importing'].includes(job.status)) return;

  const adapter = getAdapter(job.backend);
  if (!adapter.downloadOutputs) return;

  try {
    useRenderJobStore.getState().markDownloading(jobId);
    const assets = await adapter.downloadOutputs(job);
    useRenderJobStore.getState().markImporting(jobId);
    for (const asset of assets) await onAssetCreated(asset);
    useRenderJobStore.getState().markImported(jobId, assets.map((a) => a.id));
  } catch (error) {
    useRenderJobStore.getState().markArchiveFailed(jobId, error instanceof Error ? error.message : String(error));
    throw error;
  }
}
