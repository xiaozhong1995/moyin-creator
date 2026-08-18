// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Task reconciliation — T09
 * On app startup, scans submitted/running/unknown jobs and reconciles
 * their state against remote backends. Never auto-resubmits unknown jobs.
 */

import type { GenerationJob } from '@/lib/render/types';
import { useRenderJobStore } from '@/stores/render-job-store';
import { getAdapter } from './render-router';
import { archiveDirectorRenderJob } from './director-render-service';

export type ReconciliationResult = {
  jobId: string;
  previousStatus: GenerationJob['status'];
  newStatus: GenerationJob['status'];
  message: string;
};

export type ReconciliationReport = {
  checked: number;
  updated: number;
  stillUnknown: number;
  results: ReconciliationResult[];
};

/**
 * Reconciles all active/unknown jobs for a given project.
 * Call once at app startup or on demand via "re-reconcile" button.
 *
 * Jobs in `unknown` state are NEVER automatically resubmitted.
 * They are reported back to the caller for user review.
 */
export async function reconcileJobs(projectId: string): Promise<ReconciliationReport> {
  const store = useRenderJobStore.getState();
  const jobs = store.getJobsByProject(projectId).filter(
    (j) =>
    j.status === 'submitted' ||
    j.status === 'running' ||
    j.status === 'unknown' ||
    j.status === 'succeeded' ||
    j.status === 'downloading' ||
    j.status === 'importing' ||
    j.status === 'archive_failed',
  );

  const results: ReconciliationResult[] = [];
  let updated = 0;
  let stillUnknown = 0;

  for (const job of jobs) {
    const previous = job.status;
    let result: ReconciliationResult;

    try {
      if (['succeeded', 'downloading', 'importing', 'archive_failed'].includes(job.status)) {
        await archiveDirectorRenderJob(job.id);
        result = { jobId: job.id, previousStatus: previous, newStatus: 'imported', message: '已完成并归档' };
        updated++;
        results.push(result);
        continue;
      }

      // A missing prompt ID does not prove that ComfyUI rejected the request:
      // the remote queue may already be running it while the response is lost.
      // Keep it unknown to avoid a false failure and duplicate submission.
      if (job.status === 'unknown' && !job.remoteTaskId) {
        const message = '未收到 ComfyUI 的任务 ID，远端结果未知；请先检查 ComfyUI 任务列表，避免重复提交';
        store.updateJob(job.id, {
          status: 'unknown',
          unknownOutcome: true,
          errorCode: 'COMFY_UNKNOWN',
          errorMessage: message,
        });
        result = { jobId: job.id, previousStatus: previous, newStatus: 'unknown', message };
        updated++;
        stillUnknown++;
        results.push(result);
        continue;
      }

      const adapter = getAdapter(job.backend);
      const statusResult = await adapter.getStatus(job);

      if (statusResult.status === 'succeeded') {
        store.markSucceeded(job.id, statusResult.outputAssetIds ?? [], statusResult.remoteOutputs);
        await archiveDirectorRenderJob(job.id);
        result = { jobId: job.id, previousStatus: previous, newStatus: 'imported', message: '已完成并归档' };
        updated++;
      } else if (statusResult.status === 'failed') {
        store.markFailed(
          job.id,
          statusResult.errorCode ?? 'COMFY_TASK_FAILED',
          statusResult.errorMessage ?? '远程任务失败',
          false,
        );
        result = { jobId: job.id, previousStatus: previous, newStatus: 'failed', message: statusResult.errorMessage ?? '失败' };
        updated++;
      } else if (statusResult.status === 'running') {
        store.markRunning(job.id, statusResult.progress);
        result = { jobId: job.id, previousStatus: previous, newStatus: 'running', message: '仍在运行' };
      } else {
        // unknown — do not resubmit
        store.markFailed(job.id, 'COMFY_UNKNOWN', '对账后结果仍未知，请人工确认', true);
        result = { jobId: job.id, previousStatus: previous, newStatus: 'unknown', message: '结果未知，需人工确认' };
        stillUnknown++;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const currentStatus = useRenderJobStore.getState().getJob(job.id)?.status;
      if (['succeeded', 'downloading', 'importing', 'archive_failed'].includes(job.status) || currentStatus === 'archive_failed') {
        store.markArchiveFailed(job.id, message);
        result = { jobId: job.id, previousStatus: previous, newStatus: 'archive_failed', message };
      } else {
        // Network error during remote reconciliation: keep outcome unknown.
        store.updateJob(job.id, {
          status: 'unknown',
          unknownOutcome: true,
          errorMessage: `对账时网络错误: ${message}`,
        });
        result = { jobId: job.id, previousStatus: previous, newStatus: 'unknown', message: `网络错误: ${message}` };
        stillUnknown++;
      }
    }

    results.push(result);
  }

  return {
    checked: jobs.length,
    updated,
    stillUnknown,
    results,
  };
}

/**
 * Returns all jobs that need manual review (unknown outcome).
 */
export function getJobsNeedingReview(projectId: string): GenerationJob[] {
  return useRenderJobStore
    .getState()
    .getJobsByProject(projectId)
    .filter((j) => j.status === 'unknown' || j.unknownOutcome);
}
