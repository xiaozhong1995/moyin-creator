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
import { submitRenderJob, pollJobUntilDone, cancelRenderJob } from '@/lib/render/render-service';
import { useProjectStore } from '@/stores/project-store';
import { buildDirectorNegativePrompt, buildDirectorRenderInputs, buildDirectorRenderPrompt, getDirectorRenderGovernanceErrors } from '@/lib/render/director-render-input-builder';
import { archiveDirectorRenderJob } from '@/lib/render/director-render-service';
import { useMediaStore } from '@/stores/media-store';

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
    });

    const jobIds: string[] = [];
    const failedScenes: number[] = [];

    for (const scene of scenesToRender) {
      try {
        const built = buildDirectorRenderInputs(scene, {
          previousScenes: splitScenes,
          workflowId: opts.workflowId,
          instanceUrl: opts.instanceUrl,
          prompt: buildDirectorRenderPrompt(scene),
        });
        const governanceErrors = getDirectorRenderGovernanceErrors(scene, opts.workflowId, splitScenes, built.fingerprint);
        if (built.report.errors.length > 0 || governanceErrors.length > 0) throw new Error([...built.report.errors, ...governanceErrors].join('；'));
        const jobId = await submitRenderJob({
          projectId,
          shotId: String(scene.id),
          type: 'video',
          backend: 'comfyui',
          workflowId: opts.workflowId,
          inputAssetIds: [],
            prompt: buildDirectorRenderPrompt(scene),
            negativePrompt: buildDirectorNegativePrompt(scene),
          parameters: {
            instanceUrl: opts.instanceUrl,
            mediaDir: opts.mediaDir,
            mainImageUri: built.inputs.main?.uri,
            startFrameUri: built.inputs.startFrame?.uri,
            endFrameUri: built.inputs.endFrame?.uri,
            characterReferenceInputs: built.inputs.characterReferences,
            characterReferenceUris: built.inputs.characterReferences.map((item) => item.uri),
            sceneReferenceUris: built.inputs.sceneReferences.map((item) => item.uri),
            locationReferenceUris: built.inputs.locationReferences.map((item) => item.uri),
            inputResolutionNotes: built.report.notes,
            renderInputFingerprint: built.fingerprint,
            startFrameRequired: Boolean(built.inputs.startFrame?.required),
            endFrameRequired: Boolean(built.inputs.endFrame?.required),
            durationSeconds: Number(scene.duration) || 5,
            groupId: group.id,
          },
        });
        jobIds.push(jobId);
        useDirectorStore.getState().updateSplitSceneVideo(scene.id, {
          videoStatus: 'generating',
          videoProgress: 0,
          videoError: null,
          activeRenderJobId: jobId,
          renderInputFingerprint: built.fingerprint,
        });
        useDirectorStore.getState().markDownstreamContinuityStaleForProject(projectId, scene.id);
        if (scene.workflowSelection) useDirectorStore.getState().updateSplitSceneField(scene.id, 'workflowSelection', { ...scene.workflowSelection, inputFingerprint: built.fingerprint, status: 'ready' });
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
        await cancelRenderJob(jobId);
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

  const unknown = results.filter(
    (r) => r.status === 'fulfilled' && r.value.status === 'unknown',
  );

  if (succeeded.length === 0 && unknown.length > 0) {
    useSClassStore.getState().updateGroupVideoStatus(group.id, {
      videoStatus: 'failed',
      videoProgress: 0,
      videoError: '部分任务结果未知，请在任务中心对账',
    });
    toast.warning(`分组 "${group.name}" 有任务结果未知，请人工对账`);
    activeGroupJobsRef.current.delete(group.id);
    return;
  }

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

  // Archive outputs for succeeded jobs. Each scene remains an independent job.
  const outputPaths: string[] = [];
  const archivedResults = await Promise.allSettled(succeeded.map((r) => archiveDirectorRenderJob(r.value.id)));
  for (const result of archivedResults) {
    if (result.status !== 'fulfilled') continue;
    const outputMediaId = result.value.outputAssetIds[0];
    const media = useMediaStore.getState().mediaFiles.find((item) => item.id === outputMediaId);
    if (media?.url) outputPaths.push(media.url);
  }

  const primaryUrl = outputPaths[0] ?? null;
  const progress = Math.round((succeeded.length / jobIds.length) * 100);
  const archiveFailures = archivedResults.filter((result) => result.status === 'rejected').length;
  const hasPartialFailure = failed.length > 0 || archiveFailures > 0;

  if (outputPaths.length === 0) {
    useSClassStore.getState().updateGroupVideoStatus(group.id, {
      videoStatus: 'failed',
      videoProgress: 0,
      videoError: '远端任务完成，但视频素材归档失败，请在任务中心重试归档',
    });
    activeGroupJobsRef.current.delete(group.id);
    toast.error(`分组 "${group.name}" 归档失败`);
    return;
  }

  useSClassStore.getState().updateGroupVideoStatus(group.id, {
    videoStatus: 'completed',
    videoProgress: progress,
    videoUrl: primaryUrl,
    videoError: hasPartialFailure ? `${failed.length + archiveFailures}/${jobIds.length} 个任务失败，请检查任务中心` : null,
  });

  if (hasPartialFailure) {
    toast.warning(`分组 "${group.name}" 部分完成 (${succeeded.length}/${jobIds.length})`);
  } else {
    toast.success(`分组 "${group.name}" 渲染完成`);
  }

  activeGroupJobsRef.current.delete(group.id);
}
