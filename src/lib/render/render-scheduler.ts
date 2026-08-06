// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/**
 * One queued ComfyUI job per GPU instance. The scheduler is deliberately
 * provider-agnostic at its boundary: jobs carry a snapshot of the instance
 * pool, while the workstation store supplies the latest pool after restart.
 */

import type { GenerationJob } from './types';
import type { RenderRequest } from './providers/provider-adapter';
import { getAdapter } from './render-router';
import { normalizeRenderError } from './types';
import { useRenderJobStore } from '@/stores/render-job-store';
import { useWorkstationStore } from '@/stores/workstation-store';
import { useDirectorStore } from '@/stores/director-store';
import { buildDirectorRenderInputs, buildDirectorRenderPrompt } from './director-render-input-builder';
import { normalizeXgcComfyUrl } from './xgc-types';

export interface RenderInstanceSlot {
  id: string;
  url: string;
  name?: string;
}

interface SchedulerParameters {
  instanceUrl?: string;
  instancePool?: RenderInstanceSlot[];
  useWorkstationPool?: boolean;
  dependsOnJobId?: string;
  _schedulerAssigned?: boolean;
}

let timer: ReturnType<typeof setInterval> | undefined;
let pumping = false;
const reserved = new Set<string>();
let lastQueueDiagnostic = '';

function isReadyStatus(status: string): boolean {
  return /running|ready|online|active|started/i.test(status);
}

function currentSlots(job: GenerationJob): RenderInstanceSlot[] {
  const state = useWorkstationStore.getState();
  const live = state.instances
    .filter((instance) => instance.webUrl && isReadyStatus(instance.status))
    .map((instance) => ({ id: instance.id, url: normalizeXgcComfyUrl(instance.webUrl!), name: instance.name }));
  const parameters = job.parameters as SchedulerParameters;
  if (parameters.useWorkstationPool) {
    if (live.length > 0) return live;

    // Keep a queued job dispatchable when the workstation store has not
    // finished refreshing yet. The snapshot was captured when the job was
    // created and contains the instance's ComfyUI endpoint.
    const snapshot = Array.isArray(parameters.instancePool) ? parameters.instancePool : [];
    if (snapshot.length > 0) return snapshot.map((slot) => ({ ...slot, url: normalizeXgcComfyUrl(slot.url) }));
    return [];
  }

  // A manually selected endpoint is authoritative when the pool is disabled,
  // even if live GPU instances happen to be present in the workstation store.
  if (parameters.instanceUrl) return [{ id: `manual:${parameters.instanceUrl}`, url: normalizeXgcComfyUrl(parameters.instanceUrl) }];
  return [];
}

function occupiesInstance(job: GenerationJob): boolean {
  if (!job.instanceId) return false;
  // An unknown job without a remote task ID never reached ComfyUI. It must
  // not permanently occupy the only GPU after a failed local submission.
  if (job.status === 'unknown') return Boolean(job.remoteTaskId);
  return ['uploading', 'submitted', 'running', 'downloading', 'importing'].includes(job.status);
}

function dependencyReady(job: GenerationJob): boolean {
  const dependencyId = (job.parameters as SchedulerParameters).dependsOnJobId;
  if (!dependencyId) return true;
  const dependency = useRenderJobStore.getState().getJob(dependencyId);
  return Boolean(dependency && ['succeeded', 'imported'].includes(dependency.status));
}

function requestFromJob(job: GenerationJob, instance: RenderInstanceSlot): RenderRequest {
  const parameters: Record<string, unknown> = { ...job.parameters, instanceUrl: instance.url, _schedulerAssigned: true };
  delete parameters._dedupKey;
  return {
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
    parameters,
  };
}

function refreshDeferredShotInputs(job: GenerationJob, instance: RenderInstanceSlot): Record<string, unknown> {
  if (!job.shotId) return { ...job.parameters, instanceUrl: instance.url };
  const project = useDirectorStore.getState().getProjectData(job.projectId);
  const scene = project.splitScenes.find((item) => String(item.id) === job.shotId);
  if (!scene) return { ...job.parameters, instanceUrl: instance.url };
  const built = buildDirectorRenderInputs(scene, {
    previousScenes: project.splitScenes,
    workflowId: job.workflowId,
    instanceUrl: instance.url,
    prompt: buildDirectorRenderPrompt(scene),
    aspectRatio: project.storyboardConfig.aspectRatio,
    videoResolution: project.storyboardConfig.videoResolution,
  });
  return {
    ...job.parameters,
    instanceUrl: instance.url,
    mainImageUri: built.inputs.main?.uri,
    startFrameUri: built.inputs.startFrame?.uri,
    endFrameUri: built.inputs.endFrame?.uri,
    characterReferenceInputs: built.inputs.characterReferences,
    characterReferenceUris: built.inputs.characterReferences.map((item) => item.uri),
    sceneReferenceUris: built.inputs.sceneReferences.map((item) => item.uri),
    locationReferenceUris: built.inputs.locationReferences.map((item) => item.uri),
    referenceMedia: built.inputs.referenceMedia ?? [],
    inputResolutionNotes: built.report.notes,
    renderInputFingerprint: built.fingerprint,
  };
}

async function submitQueuedJob(jobId: string, instance: RenderInstanceSlot): Promise<void> {
  const store = useRenderJobStore.getState();
  const job = store.getJob(jobId);
  if (!job || job.status !== 'queued') return;
  const refreshedParameters = refreshDeferredShotInputs(job, instance);
  store.updateJob(jobId, {
    instanceId: instance.id,
    parameters: { ...refreshedParameters, assignedInstanceName: instance.name },
  });
  const refreshedJob = store.getJob(jobId)!;
  const adapter = getAdapter(job.backend);
  try {
    console.info('[render-scheduler] assigning job to ComfyUI instance', { jobId, instanceId: instance.id, instanceUrl: instance.url });
    const request = requestFromJob(refreshedJob, instance);
    await adapter.validate(request);
    if (store.getJob(jobId)?.status !== 'queued') return;
    store.markUploading(jobId);
    const submitted = await adapter.submit(request);
    const current = store.getJob(jobId);
    if (current?.status !== 'uploading') {
      // Cancellation may win while the network submit is in flight. The
      // remote prompt still needs a best-effort cancellation once its ID is
      // known, otherwise a late response leaves an untracked GPU task.
      if (submitted.remoteTaskId) {
        try {
          await adapter.cancel?.({
            ...refreshedJob,
            remoteTaskId: submitted.remoteTaskId,
            instanceId: instance.id,
            parameters: { ...request.parameters, instanceUrl: instance.url },
          });
        } catch (cancelError) {
          console.warn('[render-scheduler] late submission cancellation failed', { jobId, instanceId: instance.id, cancelError });
        }
      }
      return;
    }
    store.markSubmitted(jobId, submitted.remoteTaskId, instance.id);
    void import('./render-service').then(({ pollJobUntilDone }) => pollJobUntilDone(jobId))
      .then(async (finished) => {
        if (finished.status === 'succeeded' && finished.type === 'video') {
          const { archiveDirectorRenderJob } = await import('./director-render-service');
          await archiveDirectorRenderJob(jobId);
        }
      })
      .catch((error) => console.warn('[render-scheduler] completion handling failed', error));
  } catch (error) {
    console.error('[render-scheduler] job submission failed before remote completion', { jobId, instanceId: instance.id, error });
    const normalized = normalizeRenderError(error);
    store.markFailed(jobId, normalized.code, normalized.message, normalized.unknownOutcome);
  }
}

export function startRenderScheduler(): void {
  if (timer) return;
  console.info('[render-scheduler] started');
  timer = setInterval(() => void pumpRenderQueue(), 500);
  void pumpRenderQueue();
}

export function isRenderSchedulerRunning(): boolean {
  return Boolean(timer);
}

export function stopRenderScheduler(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  reserved.clear();
  lastQueueDiagnostic = '';
  console.info('[render-scheduler] stopped');
}

export async function pumpRenderQueue(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    const store = useRenderJobStore.getState();
    const queued = Object.values(store.jobs)
      .filter((job) => job.status === 'queued' && (job.backend === 'comfyui' || job.backend === 'comfyui_image'))
      .sort((a, b) => a.createdAt - b.createdAt);
    const used = new Set(
      Object.values(store.jobs)
        .filter(occupiesInstance)
        .map((job) => job.instanceId!),
    );

    if (queued.length > 0) {
      const available = currentSlots(queued[0]).filter((slot) => !used.has(slot.id) && !reserved.has(slot.id));
      const diagnostic = available.length > 0
        ? `queued=${queued.length}, available=${available.length}`
        : `queued=${queued.length}, no available ComfyUI instance`;
      if (diagnostic !== lastQueueDiagnostic) {
        lastQueueDiagnostic = diagnostic;
        console.info('[render-scheduler] queue status', diagnostic);
      }
    }

    await Promise.all(queued.map(async (job) => {
      if (!dependencyReady(job)) return;
      const slot = currentSlots(job).find((candidate) => !used.has(candidate.id) && !reserved.has(candidate.id));
      if (!slot) return;
      reserved.add(slot.id);
      used.add(slot.id);
      try {
        await submitQueuedJob(job.id, slot);
      } finally {
        reserved.delete(slot.id);
      }
    }));
  } finally {
    pumping = false;
  }
}
