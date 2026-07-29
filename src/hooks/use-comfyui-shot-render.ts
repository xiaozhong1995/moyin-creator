// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * useComfyUIShotRender — T10
 * Submits a SplitScene to the unified ComfyUI render pipeline.
 * Polls for completion and writes results back to director-store.
 * Does NOT replace the existing cloud-provider flow; both can coexist.
 */

import { useCallback, useRef, type MutableRefObject } from 'react';
import { toast } from 'sonner';
import { useDirectorStore, type SplitScene } from '@/stores/director-store';
import { useWorkflowStore } from '@/stores/workflow-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { submitRenderJob, pollJobUntilDone, downloadJobOutputs } from '@/lib/render/render-service';
import { useProjectStore } from '@/stores/project-store';

export interface ComfyUIShotRenderOptions {
  /** ComfyUI instance URL, e.g. http://127.0.0.1:8188 */
  instanceUrl: string;
  /** Workflow template ID to use */
  workflowId: string;
  /** Local directory to download outputs into (electron userData/renders) */
  mediaDir: string;
}

export interface ComfyUIShotRenderResult {
  /** Submit a single SplitScene for ComfyUI rendering. */
  submitShotRender: (scene: SplitScene, opts: ComfyUIShotRenderOptions) => Promise<void>;
  /** Cancel an in-flight render job for a given scene. */
  cancelShotRender: (sceneId: number) => Promise<void>;
  /** True if there is an active job for this scene. */
  isRendering: (sceneId: number) => boolean;
}

/**
 * Maps sceneId (number) → jobId (string) for active renders.
 * Module-level so it survives component re-renders without persisting to disk.
 */
const _activeRenders = new Map<number, string>();

export function useComfyUIShotRender(): ComfyUIShotRenderResult {
  const activeRendersRef = useRef(_activeRenders);
  const directorStore = useDirectorStore.getState;
  const getProjectId = () => useProjectStore.getState().activeProjectId ?? '';

  const submitShotRender = useCallback(async (scene: SplitScene, opts: ComfyUIShotRenderOptions) => {
    const projectId = getProjectId();
    if (!projectId) {
      toast.error('没有活跃项目，无法提交渲染');
      return;
    }

    // Do not re-submit if already in flight
    const existingJobId = activeRendersRef.current.get(scene.id);
    if (existingJobId) {
      const job = useRenderJobStore.getState().getJob(existingJobId);
      if (job && (job.status === 'submitted' || job.status === 'running')) {
        toast.info(`场景 ${scene.id} 正在渲染中`);
        return;
      }
    }

    // Validate template exists
    const template = useWorkflowStore.getState().getTemplate(opts.workflowId);
    if (!template) {
      toast.error(`工作流模板 "${opts.workflowId}" 不存在，请在设置中导入`);
      return;
    }

    // Mark scene as generating in director store
    directorStore().updateSplitSceneVideo(scene.id, {
      videoStatus: 'generating',
      videoProgress: 0,
      videoError: null,
      videoUrl: null,
    });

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
          // Pass filenames for the workflow builder
          mainImageFilename: scene.imageHttpUrl ?? undefined,
          endFrameFilename: scene.needsEndFrame ? (scene.endFrameHttpUrl ?? undefined) : undefined,
        },
      });

      activeRendersRef.current.set(scene.id, jobId);
      toast.info(`场景 ${scene.id} 已提交 ComfyUI 渲染`);

      // Poll until done (non-blocking — runs in background)
      void pollAndWriteBack(scene.id, jobId, opts.mediaDir, directorStore, activeRendersRef);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      directorStore().updateSplitSceneVideo(scene.id, {
        videoStatus: 'failed',
        videoProgress: 0,
        videoError: message,
      });
      toast.error(`场景 ${scene.id} 提交失败: ${message}`);
    }
  }, []);

  const cancelShotRender = useCallback(async (sceneId: number) => {
    const jobId = activeRendersRef.current.get(sceneId);
    if (!jobId) return;

    const store = useRenderJobStore.getState();
    const job = store.getJob(jobId);
    if (!job || job.status === 'cancelled' || job.status === 'failed' || job.status === 'succeeded') {
      activeRendersRef.current.delete(sceneId);
      return;
    }

    store.markCancelled(jobId);
    activeRendersRef.current.delete(sceneId);

    directorStore().updateSplitSceneVideo(sceneId, {
      videoStatus: 'failed',
      videoError: '已取消',
    });
    toast.info(`场景 ${sceneId} 渲染已取消`);
  }, []);

  const isRendering = useCallback((sceneId: number): boolean => {
    const jobId = activeRendersRef.current.get(sceneId);
    if (!jobId) return false;
    const job = useRenderJobStore.getState().getJob(jobId);
    return job?.status === 'submitted' || job?.status === 'running';
  }, []);

  return { submitShotRender, cancelShotRender, isRendering };
}

// ─────────────────────────────────────────────
// Internal helper
// ─────────────────────────────────────────────

async function pollAndWriteBack(
  sceneId: number,
  jobId: string,
  mediaDir: string,
  directorStore: typeof useDirectorStore.getState,
  activeRendersRef: MutableRefObject<Map<number, string>>,
): Promise<void> {
  try {
    const completedJob = await pollJobUntilDone(jobId);

    if (completedJob.status === 'succeeded') {
      // Download output files and build local path
      let outputPath: string | null = null;
      await downloadJobOutputs(jobId, (asset) => {
        if (!outputPath && (asset.kind === 'video' || asset.kind === 'image')) {
          outputPath = asset.localUri ?? null;
        }
      });

      directorStore().updateSplitSceneVideo(sceneId, {
        videoStatus: 'completed',
        videoProgress: 100,
        videoUrl: outputPath,
        videoError: null,
      });
      toast.success(`场景 ${sceneId} 渲染完成`);
    } else if (completedJob.status === 'cancelled') {
      // Already handled in cancelShotRender
    } else {
      directorStore().updateSplitSceneVideo(sceneId, {
        videoStatus: 'failed',
        videoProgress: 0,
        videoError: completedJob.errorMessage ?? '渲染失败',
      });
      toast.error(`场景 ${sceneId} 渲染失败: ${completedJob.errorMessage ?? '未知错误'}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    directorStore().updateSplitSceneVideo(sceneId, {
      videoStatus: 'failed',
      videoError: message,
    });
    toast.error(`场景 ${sceneId} 渲染出错: ${message}`);
  } finally {
    activeRendersRef.current.delete(sceneId);
  }
}
