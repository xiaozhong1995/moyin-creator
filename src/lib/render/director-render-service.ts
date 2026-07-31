import type { AssetRecord, GenerationJob } from './types';
import { useMediaStore } from '@/stores/media-store';
import { useDirectorStore } from '@/stores/director-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { getAdapter } from './render-router';

export interface ArchivedDirectorVideo {
  mediaId: string;
  localUri: string;
  asset: AssetRecord;
}

/**
 * Archives a render output in the existing media library. The local URI is
 * already downloaded by the provider adapter, so the Zustand write is
 * synchronous; keeping this function async gives callers one archive gate.
 */
export async function archiveDirectorOutput(
  job: GenerationJob,
  asset: AssetRecord,
): Promise<ArchivedDirectorVideo> {
  if (!['image', 'video', 'audio'].includes(asset.kind) || !asset.localUri) {
    throw new Error('渲染输出不是可归档的媒体文件');
  }

  const mediaStore = useMediaStore.getState();
  const existing = mediaStore.mediaFiles.find((file) =>
    file.sourceJobId === job.id && file.sourceOutputName === (asset.sourceOutputName ?? asset.name),
  );
  if (existing) {
    return { mediaId: existing.id, localUri: existing.url ?? asset.localUri, asset };
  }

  const mediaType = asset.kind === 'image' ? 'image' : asset.kind === 'audio' ? 'audio' : 'video';
  const folderId = mediaStore.getOrCreateCategoryFolder(asset.kind === 'image' ? 'ai-image' : 'ai-video');
  const mediaId = mediaStore.addMediaFromUrl({
    url: asset.localUri,
    name: `${asset.kind === 'image' ? '分镜图片' : asset.kind === 'audio' ? '分镜音频' : '分镜视频'} - ${asset.name}`,
    type: mediaType,
    source: asset.kind === 'image' ? 'ai-image' : 'ai-video',
    duration: asset.durationMs ? asset.durationMs / 1000 : undefined,
    folderId,
    projectId: job.projectId,
    sourceJobId: job.id,
    sourceOutputName: asset.sourceOutputName ?? asset.name,
  });
  return { mediaId, localUri: asset.localUri, asset };
}

export function findArchivedDirectorOutput(job: GenerationJob, outputName: string): string | undefined {
  return useMediaStore.getState().mediaFiles.find((file) =>
    file.sourceJobId === job.id && file.sourceOutputName === outputName,
  )?.id;
}

export function isCurrentDirectorRenderJob(sceneId: number, jobId: string, projectId?: string): boolean {
  const state = useDirectorStore.getState();
  const projects = projectId ? [state.projects[projectId]].filter(Boolean) : Object.values(state.projects);
  return projects.some((project) => project.splitScenes.some((item) => item.id === sceneId && item.activeRenderJobId === jobId));
}

/** Complete remote success: download, archive, then update the current shot. */
export async function archiveDirectorRenderJob(jobId: string): Promise<GenerationJob> {
  const store = useRenderJobStore.getState();
  const job = store.getJob(jobId);
  if (!job) throw new Error(`Render job ${jobId} not found`);
  if (job.status === 'imported') return job;
  if (!['succeeded', 'archive_failed', 'downloading', 'importing'].includes(job.status)) {
    throw new Error(`Render job ${jobId} is not ready for archive: ${job.status}`);
  }

  try {
    store.markDownloading(jobId);
    const adapter = getAdapter(job.backend);
    if (!adapter.downloadOutputs) throw new Error('当前渲染后端不支持输出下载');
    const assets = await adapter.downloadOutputs(job);
    store.markImporting(jobId);
    const archivedOutputs: ArchivedDirectorVideo[] = [];
    for (const asset of assets) {
      if (!['image', 'video', 'audio'].includes(asset.kind)) continue;
      const archived = await archiveDirectorOutput(job, asset);
      archivedOutputs.push(archived);
    }
    const archivedIds = archivedOutputs.map((output) => output.mediaId);
    const videoOutputs = archivedOutputs.filter((output) => output.asset.role === 'video_result' && output.asset.kind === 'video');
    if (job.type === 'video' && videoOutputs.length !== 1) {
      throw new Error('渲染成功但没有唯一可归档的视频输出');
    }
    const wasCurrentJob = Boolean(job.shotId && isCurrentDirectorRenderJob(Number(job.shotId), job.id, job.projectId));
    if (job.shotId && videoOutputs.length === 1 && wasCurrentJob) {
      const archived = videoOutputs[0];
      useDirectorStore.getState().updateSplitSceneVideoForProject(job.projectId, Number(job.shotId), {
        videoStatus: 'completed', videoProgress: 100,
        videoUrl: archived.localUri, videoMediaId: archived.mediaId, videoError: null,
        activeRenderJobId: undefined,
        isStale: false,
        continuityStaleAfterActiveJob: false,
      });
      useDirectorStore.getState().markDownstreamContinuityStaleForProject(job.projectId, Number(job.shotId));
    }
    store.markImported(jobId, archivedIds);
    // A superseded/old job may still be archived successfully after a newer
    // job has become active for the same shot. Its completion must not clear
    // the newer job's deferred continuity-stale marker.
    if (job.shotId && wasCurrentJob) {
      useDirectorStore.getState().finalizeContinuityStaleForProject(job.projectId, Number(job.shotId));
    }
    return store.getJob(jobId)!;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store.markArchiveFailed(jobId, message);
    throw error;
  }
}
