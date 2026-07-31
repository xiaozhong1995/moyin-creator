// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render Job Store — T08
 * Persistent, project-scoped generation job center.
 * Covers image, video, character, scene, and ComfyUI jobs.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { nanoid } from 'nanoid';
import { createProjectScopedStorage } from '@/lib/project-storage';
import type { GenerationJob, RenderBackend, GenerationJobType } from '@/lib/render/types';
import { isActiveStatus } from '@/lib/render/types';

// ─────────────────────────────────────────────
// Job creation input
// ─────────────────────────────────────────────

export interface CreateJobInput {
  projectId: string;
  shotId?: string;
  type: GenerationJobType;
  backend: RenderBackend;
  providerId?: string;
  modelId?: string;
  workflowId?: string;
  inputAssetIds?: string[];
  prompt?: string;
  negativePrompt?: string;
  parameters?: Record<string, unknown>;
  /** Custom dedup key; if not provided, one is computed */
  dedupKey?: string;
}

// ─────────────────────────────────────────────
// Job deduplication
// ─────────────────────────────────────────────

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

function computeDedupKey(input: CreateJobInput): string {
  const parts = [
    input.projectId,
    input.shotId ?? '',
    input.type,
    input.backend,
    input.providerId ?? '',
    input.modelId ?? '',
    input.workflowId ?? '',
    [...(input.inputAssetIds ?? [])].sort().join(','),
    input.prompt ?? '',
    input.negativePrompt ?? '',
    stableStringify(input.parameters ?? {}),
  ];
  return parts.join('|');
}

// ─────────────────────────────────────────────
// Store state
// ─────────────────────────────────────────────

interface RenderJobStoreState {
  jobs: Record<string, GenerationJob>;

  // CRUD
  createJob: (input: CreateJobInput) => GenerationJob;
  updateJob: (id: string, updates: Partial<GenerationJob>) => void;
  getJob: (id: string) => GenerationJob | undefined;
  removeJob: (id: string) => void;

  // Queries
  getJobsByProject: (projectId: string) => GenerationJob[];
  getJobsByShot: (shotId: string) => GenerationJob[];
  getActiveJobs: (projectId: string) => GenerationJob[];
  getPendingReconciliation: (projectId: string) => GenerationJob[];
  findDuplicate: (input: CreateJobInput) => GenerationJob | undefined;

  // Lifecycle
  markSubmitted: (id: string, remoteTaskId: string, instanceId?: string) => void;
  markUploading: (id: string) => void;
  markRunning: (id: string, progress?: number) => void;
  markSucceeded: (id: string, outputAssetIds: string[], remoteOutputs?: GenerationJob['remoteOutputs']) => void;
  markDownloading: (id: string) => void;
  markImporting: (id: string) => void;
  markImported: (id: string, outputAssetIds: string[]) => void;
  markArchiveFailed: (id: string, errorMessage: string) => void;
  markFailed: (id: string, errorCode: string, errorMessage: string, unknownOutcome?: boolean) => void;
  markCancelled: (id: string) => void;
  confirmUnknownSucceeded: (id: string) => void;
  resolveUnknownFailed: (id: string, errorMessage?: string) => void;
  resolveUnknownCancelled: (id: string) => void;
  retry: (id: string) => GenerationJob;
}

// ─────────────────────────────────────────────
// Store implementation
// ─────────────────────────────────────────────

export const useRenderJobStore = create<RenderJobStoreState>()(
  persist(
    (set, get) => ({
      jobs: {},

      createJob(input) {
        const now = Date.now();
        const dedupKey = input.dedupKey ?? computeDedupKey(input);
        const job: GenerationJob = {
          id: nanoid(),
          projectId: input.projectId,
          shotId: input.shotId,
          type: input.type,
          backend: input.backend,
          providerId: input.providerId,
          modelId: input.modelId,
          workflowId: input.workflowId,
          inputAssetIds: input.inputAssetIds ?? [],
          outputAssetIds: [],
          prompt: input.prompt,
          negativePrompt: input.negativePrompt,
          parameters: { ...(input.parameters ?? {}), _dedupKey: dedupKey },
          status: 'queued',
          progress: 0,
          retryCount: 0,
          unknownOutcome: false,
          createdAt: now,
          updatedAt: now,
        };
        set((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
        return job;
      },

      updateJob(id, updates) {
        set((s) => {
          const existing = s.jobs[id];
          if (!existing) return s;
          return {
            jobs: {
              ...s.jobs,
              [id]: { ...existing, ...updates, updatedAt: Date.now() },
            },
          };
        });
      },

      getJob(id) {
        return get().jobs[id];
      },

      removeJob(id) {
        set((s) => {
          const next = { ...s.jobs };
          delete next[id];
          return { jobs: next };
        });
      },

      getJobsByProject(projectId) {
        return Object.values(get().jobs).filter((j) => j.projectId === projectId);
      },

      getJobsByShot(shotId) {
        return Object.values(get().jobs).filter((j) => j.shotId === shotId);
      },

      getActiveJobs(projectId) {
        return Object.values(get().jobs).filter(
          (j) => j.projectId === projectId && isActiveStatus(j.status),
        );
      },

      getPendingReconciliation(projectId) {
        return Object.values(get().jobs).filter(
          (j) =>
            j.projectId === projectId &&
            (j.status === 'unknown' || j.unknownOutcome),
        );
      },

      findDuplicate(input) {
        const key = input.dedupKey ?? computeDedupKey(input);
        return Object.values(get().jobs).find((j) => {
          if (j.projectId !== input.projectId) return false;
          if (
            j.status !== 'queued' &&
            j.status !== 'uploading' &&
            j.status !== 'submitted' &&
            j.status !== 'running' &&
            j.status !== 'downloading' &&
            j.status !== 'importing' &&
            j.status !== 'unknown'
          ) {
            return false;
          }
          const jobKey =
            typeof j.parameters?._dedupKey === 'string'
              ? (j.parameters._dedupKey as string)
              : computeDedupKey({
                  projectId: j.projectId,
                  shotId: j.shotId,
                  type: j.type,
                  backend: j.backend,
                  providerId: j.providerId,
                  modelId: j.modelId,
                  workflowId: j.workflowId,
                  inputAssetIds: j.inputAssetIds,
                  prompt: j.prompt,
                  negativePrompt: j.negativePrompt,
                  parameters: j.parameters,
                });
          return jobKey === key;
        });
      },

      markSubmitted(id, remoteTaskId, instanceId) {
        get().updateJob(id, {
          status: 'submitted',
          remoteTaskId,
          instanceId,
          submittedAt: Date.now(),
        });
      },

      markUploading(id) {
        get().updateJob(id, { status: 'uploading', progress: 0 });
      },

      markRunning(id, progress = 0) {
        get().updateJob(id, { status: 'running', progress });
      },

      markSucceeded(id, outputAssetIds, remoteOutputs) {
        get().updateJob(id, {
          status: 'succeeded',
          outputAssetIds,
          ...(remoteOutputs ? { remoteOutputs } : {}),
          progress: 100,
          unknownOutcome: false,
          completedAt: Date.now(),
        });
      },

      markDownloading(id) {
        get().updateJob(id, { status: 'downloading', progress: 100, errorCode: undefined, errorMessage: undefined });
      },

      markImporting(id) {
        get().updateJob(id, { status: 'importing', progress: 100 });
      },

      markImported(id, outputAssetIds) {
        get().updateJob(id, {
          status: 'imported', outputAssetIds, progress: 100,
          unknownOutcome: false, completedAt: Date.now(), errorCode: undefined, errorMessage: undefined,
        });
      },

      markArchiveFailed(id, errorMessage) {
        get().updateJob(id, {
          status: 'archive_failed', errorCode: 'COMFY_DOWNLOAD_FAILED', errorMessage,
          unknownOutcome: false, completedAt: Date.now(),
        });
      },

      markFailed(id, errorCode, errorMessage, unknownOutcome = false) {
        get().updateJob(id, {
          status: unknownOutcome ? 'unknown' : 'failed',
          errorCode,
          errorMessage,
          unknownOutcome,
          completedAt: unknownOutcome ? undefined : Date.now(),
        });
      },

      markCancelled(id) {
        get().updateJob(id, { status: 'cancelled', completedAt: Date.now() });
      },

      confirmUnknownSucceeded(id) {
        const job = get().getJob(id);
        if (!job || job.status !== 'unknown') throw new Error('只有未知结果任务可以确认成功');
        get().updateJob(id, {
          status: 'succeeded', progress: 100, unknownOutcome: false,
          errorCode: undefined, errorMessage: undefined,
        });
      },

      resolveUnknownFailed(id, errorMessage = '用户确认远端任务失败') {
        const job = get().getJob(id);
        if (!job || job.status !== 'unknown') throw new Error('只有未知结果任务可以确认失败');
        get().markFailed(id, 'USER_CONFIRMED_FAILED', errorMessage, false);
      },

      resolveUnknownCancelled(id) {
        const job = get().getJob(id);
        if (!job || job.status !== 'unknown') throw new Error('只有未知结果任务可以取消');
        get().markCancelled(id);
      },

      retry(id) {
        const existing = get().getJob(id);
        if (!existing) throw new Error(`Job ${id} not found`);
        if (existing.status !== 'failed' && existing.status !== 'archive_failed') {
          throw new Error(
            `Cannot retry job ${id}: status is "${existing.status}", only "failed" jobs can be retried`,
          );
        }

        const newJob: GenerationJob = {
          ...existing,
          id: nanoid(),
          status: 'queued',
          progress: 0,
          retryCount: existing.retryCount + 1,
          outputAssetIds: [],
          remoteOutputs: existing.remoteOutputs,
          remoteTaskId: undefined,
          instanceId: undefined,
          errorCode: undefined,
          errorMessage: undefined,
          unknownOutcome: false,
          submittedAt: undefined,
          completedAt: undefined,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        set((s) => ({ jobs: { ...s.jobs, [newJob.id]: newJob } }));
        return newJob;
      },
    }),
    {
      name: 'moyin-render-job-store',
      storage: createJSONStorage(() => createProjectScopedStorage('render-jobs')),
    },
  ),
);

// ─────────────────────────────────────────────
// Selectors
// ─────────────────────────────────────────────

export function selectJobsNeedingReconciliation(jobs: GenerationJob[]): GenerationJob[] {
  return jobs.filter((j) => j.status === 'unknown' || j.unknownOutcome);
}

export function selectJobsForRecovery(jobs: GenerationJob[]): GenerationJob[] {
  return jobs.filter((j) =>
    j.status === 'submitted' || j.status === 'running' || j.status === 'unknown' ||
    j.status === 'succeeded' || j.status === 'downloading' || j.status === 'importing' ||
    j.status === 'archive_failed',
  );
}
