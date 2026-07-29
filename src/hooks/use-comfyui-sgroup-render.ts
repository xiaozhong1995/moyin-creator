// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * useComfyUISGroupRender — T11
 * Submits an S-class ShotGroup to ComfyUI via the unified render pipeline.
 * Strategy: each scene in the group gets a separate job; the group status is
 * derived from all constituent jobs.
 * ComfyUI does not support true multi-shot generation — if the selected template
 * lacks required capabilities, the hook rejects with a clear error rather than
 * silently degrading.
 */

import { useCallback, useRef, type MutableRefObject } from 'react';
import { toast } from 'sonner';
import { useSClassStore, type ShotGroup } from '@/stores/sclass-store';
import { useDirectorStore } from '@/stores/director-store';
import { useWorkflowStore } from '@/stores/workflow-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { submitRenderJob, pollJobUntilDone, downloadJobOutputs } from '@/lib/render/render-service';
import { useProjectStore } from '@/stores/project-store';

export interface ComfyUISGroupRenderOptions {
  instanceUrl: string;
  workflowId: string;
  mediaDir: string;
}

export interface ComfyUISGroupRenderResult {
  submitGroupRender: (group: ShotGroup, opts: ComfyUISGroupRenderOptions) => Promise<void>;
  cancelGroupRender: (groupId: string) => Promise<void>;
  isGroupRendering: (groupId: string) => boolean;
}

/** Maps groupId → list of jobIds for scenes in that group */
const _activeGroupJobs = new Map<string, string[]>();

export function useComfyUISGroupRender(): ComfyUISGroupRenderResult {
  const activeGroupJobsRef = useRef(_activeGroupJobs);
  const getProjectId = () => useProjectStore.getState().activeProjectId ?? '';

  const submitGroupRender = useCallback(async (group: ShotGroup, opts: ComfyUISGroupRenderOptions) => {
    const projectId = getProjectId();
    if (!projectId) {
      toast.error('没有活跃项目，无法提交渲染');
      return;
    }

    if (activeGroupJobsRef.current.has(group.id)) {
      toast.info(`分组 "${group.name}" 正在渲染中`);
      return;
    }

    if (group.sceneIds.length === 0) {
      toast.error('分组中没有场景');
      return;
    }

    // Validate template capabilities
    const template = useWorkflowStore.getState().getTemplate(opts.workflowId);
    if (!template) {
      toast.error(`工作流模板 "${opts.workflowId}" 不存在`);
      return;
    }
    if (!template.capabilities.mainImage && !template.capabilities.startFrame) {
      toast.error(`模板 "${template.name}" 不支持图像输入，无法用于视频生成组`);
      return;
    }

    const splitScenes = useDirectorStore.getState().getProjectData(projectId).splitScenes;
    const scenesToRender = group.sceneIds
      .map((id) => splitScenes.find((s) => s.id === id))
      .filter(Boolean) as (typeof splitScenes)[number][];

    if (scenesToRender.length === 0) {
      toast.error('分组中的场景均不存在');
      return;
    }

    useSClassStore.getState().updateGroupVideoStatus(group.id, {
      videoStatus: 'generating',
      videoProgress: 0,
      videoError: null,
      videoUrl: null,
    });

    const jobIds: string[] = [];
    const failedScenes: number[] = [];

    for (const scene of scenesToRender) {
      try {
        const jobId = await submitRenderJob({
          projectId,
          type: 'video',
          backend: 'comfyui',
          workflowId: opts.workflowId,
          inputAssetIds: [],
          prompt: scene.videoPrompt,
          parameters: {
            instanceUrl: opts.instanceUrl,
            mediaDir: opts.mediaDir,
            mainImageFilename: scene.imageHttpUrl ?? undefined,
            endFrameFilename: scene.needsEndFrame ? (scene.endFrameHttpUrl ?? undefined) : undefined,
            groupId: group.id,
          },
        });
        jobIds.push(jobId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[useComfyUISGroupRender] scene ${scene.id} submit failed:`, message);
        failedScenes.push(scene.id);
      }
    }

    if (jobIds.length === 0) {
      useSClassStore.getState().updateGroupVideoStatus(group.id, {
        videoStatus: 'failed',
        videoError: `所有场景提交失败 (${failedScenes.join(', ')})`,
      });
      toast.error(`分组 "${group.name}" 所有场景提交失败`);
      return;
    }

    activeGroupJobsRef.current.set(group.id, jobIds);
    toast.info(`分组 "${group.name}" 已提交 ${jobIds.length} 个渲染任务`);

    // Poll all jobs; update group progress as each completes
    void pollGroupJobsAndWriteBack(group, jobIds, activeGroupJobsRef);
  }, []);

  const cancelGroupRender = useCallback(async (groupId: string) => {
    const jobIds = activeGroupJobsRef.current.get(groupId);
    if (!jobIds) return;

    const store = useRenderJobStore.getState();
    for (const jobId of jobIds) {
      const job = store.getJob(jobId);
      if (job && (job.status === 'submitted' || job.status === 'running')) {
        store.markCancelled(jobId);
      }
    }
    activeGroupJobsRef.current.delete(groupId);

    useSClassStore.getState().updateGroupVideoStatus(groupId, {
      videoStatus: 'failed',
      videoError: '已取消',
    });
    toast.info(`分组渲染已取消`);
  }, []);

  const isGroupRendering = useCallback((groupId: string): boolean => {
    const jobIds = activeGroupJobsRef.current.get(groupId);
    if (!jobIds || jobIds.length === 0) return false;
    const store = useRenderJobStore.getState();
    return jobIds.some((id) => {
      const job = store.getJob(id);
      return job?.status === 'submitted' || job?.status === 'running';
    });
  }, []);

  return { submitGroupRender, cancelGroupRender, isGroupRendering };
}

// ─────────────────────────────────────────────
// Internal helper
// ─────────────────────────────────────────────

async function pollGroupJobsAndWriteBack(
  group: ShotGroup,
  jobIds: string[],
  activeGroupJobsRef: MutableRefObject<Map<string, string[]>>,
): Promise<void> {
  const results = await Promise.allSettled(jobIds.map((id) => pollJobUntilDone(id)));

  const succeeded = results.filter(
    (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof pollJobUntilDone>>> =>
      r.status === 'fulfilled' && r.value.status === 'succeeded',
  );
  const failed = results.filter(
    (r) => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.status !== 'succeeded'),
  );

  if (succeeded.length === 0) {
    useSClassStore.getState().updateGroupVideoStatus(group.id, {
      videoStatus: 'failed',
      videoProgress: 0,
      videoError: '所有任务失败，请检查任务中心',
    });
    toast.error(`分组 "${group.name}" 渲染全部失败`);
    activeGroupJobsRef.current.delete(group.id);
    return;
  }

  // Download outputs for succeeded jobs
  const outputPaths: string[] = [];
  for (const r of succeeded) {
    await downloadJobOutputs(r.value.id, (asset) => {
      if (asset.localUri) outputPaths.push(asset.localUri);
    });
  }

  const primaryUrl = outputPaths[0] ?? null;
  const progress = Math.round((succeeded.length / jobIds.length) * 100);
  const hasPartialFailure = failed.length > 0;

  useSClassStore.getState().updateGroupVideoStatus(group.id, {
    videoStatus: 'completed',
    videoProgress: progress,
    videoUrl: primaryUrl,
    videoError: hasPartialFailure ? `${failed.length}/${jobIds.length} 个任务失败，请检查任务中心` : null,
  });

  if (hasPartialFailure) {
    toast.warning(`分组 "${group.name}" 部分完成 (${succeeded.length}/${jobIds.length})`);
  } else {
    toast.success(`分组 "${group.name}" 渲染完成`);
  }

  activeGroupJobsRef.current.delete(group.id);
}
