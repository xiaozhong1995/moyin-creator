import { canonicalHash } from '@/lib/story-planning/hash';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { classifyTaskError, enqueuePersistentTask } from './task-center';
import type { GenerationTask } from '@/types/task-center';
import { TaskPoller } from '@/packages/ai-core/api/task-poller';
import type { AsyncTaskResult } from '@/packages/ai-core/types';

type MediaRecoveryFetcher = (remoteTaskId: string, providerId: string) => Promise<AsyncTaskResult>;
const mediaRecoveryFetchers = new Map<string, MediaRecoveryFetcher>();

export function registerMediaRecoveryProvider(providerId: string, fetchStatus: MediaRecoveryFetcher): () => void {
  mediaRecoveryFetchers.set(providerId, fetchStatus);
  return () => mediaRecoveryFetchers.delete(providerId);
}

/** Resume a persisted provider task after the renderer has restarted. */
export async function resumePersistentMediaTask(taskId: string, signal?: AbortSignal, interval = 2000): Promise<boolean> {
  const task = useTaskCenterStore.getState().tasks[taskId];
  const handle = task?.providerHandle;
  if (!task || !handle) throw new Error('媒体任务缺少远端任务句柄，无法恢复');
  if (task.kind !== 'image' && task.kind !== 'video') throw new Error('只有图片或视频任务支持供应商恢复');
  const fetchStatus = mediaRecoveryFetchers.get(handle.providerId);
  if (!fetchStatus) throw new Error(`未注册供应商恢复适配器: ${handle.providerId}`);
  useTaskCenterStore.getState().setStatus(taskId, 'running');
  try {
    await new TaskPoller().poll(handle.remoteTaskId, task.kind, {
      fetchStatus: () => fetchStatus(handle.remoteTaskId, handle.providerId),
      interval,
      isCancelled: () => Boolean(signal?.aborted),
      onLifecycle: event => {
        if (event.type === 'progress') {
          useTaskCenterStore.getState().setProgress(taskId, {
            current: Math.max(0, Math.min(100, Math.round(event.progress ?? 0))),
            total: 100,
            message: event.status || '供应商处理中',
          }, 'polling');
        } else if (event.type === 'completed') {
          useTaskCenterStore.getState().setStatus(taskId, 'completed');
        } else if (event.type === 'failed') {
          useTaskCenterStore.getState().setStatus(taskId, 'failed', classifyTaskError(event.error || '供应商任务失败'));
        } else if (event.type === 'cancelled') {
          useTaskCenterStore.getState().setStatus(taskId, 'cancelled');
        }
      },
    });
    return true;
  } catch (error) {
    if (signal?.aborted) {
      useTaskCenterStore.getState().setStatus(taskId, 'cancelled');
      return false;
    }
    if (!['completed', 'failed', 'cancelled'].includes(useTaskCenterStore.getState().tasks[taskId]?.status || '')) {
      useTaskCenterStore.getState().setStatus(taskId, 'failed', classifyTaskError(error));
    }
    return false;
  }
}

export interface CreateMediaTaskLifecycleInput {
  projectId: string;
  kind: 'image' | 'video';
  input: Record<string, unknown>;
  scope: GenerationTask['scope'];
  providerId: string;
  maxRetries?: number;
}

export interface MediaTaskLifecycle {
  taskId: string;
  submitted: (remoteTaskId: string) => void;
  progress: (current: number, message: string) => void;
  completed: () => void;
  failed: (error: unknown) => void;
  cancelled: () => void;
}

/**
 * Keeps browser-side media requests observable without making provider code
 * depend on Zustand. The task payload is hashed before persistence; prompts
 * and credentials are never stored in the task snapshot.
 */
export async function createMediaTaskLifecycle(input: CreateMediaTaskLifecycleInput): Promise<MediaTaskLifecycle> {
  const inputHash = await canonicalHash({ kind: input.kind, scope: input.scope, input: input.input });
  const taskId = await enqueuePersistentTask({
    projectId: input.projectId,
    kind: input.kind,
    inputHash,
    scope: input.scope,
    stage: 'submitting',
    progress: { current: 0, total: 100, message: '正在提交给供应商' },
    maxRetries: input.maxRetries ?? 3,
  });

  const getStore = () => useTaskCenterStore.getState();
  const setRunning = () => {
    const task = getStore().tasks[taskId];
    if (task && task.status === 'queued') getStore().setStatus(taskId, 'running');
  };

  return {
    taskId,
    submitted: remoteTaskId => {
      setRunning();
      getStore().updateTask(taskId, {
        providerHandle: { providerId: input.providerId, remoteTaskId, submittedAt: Date.now() },
      });
      getStore().setCheckpoint(taskId, { stage: 'polling', artifactIds: [], itemIds: [remoteTaskId] });
      getStore().setProgress(taskId, { current: 0, total: 100, message: '供应商任务已提交' }, 'polling');
    },
    progress: (current, message) => {
      setRunning();
      getStore().setProgress(taskId, { current: Math.max(0, Math.min(100, Math.round(current))), total: 100, message }, 'polling');
    },
    completed: () => {
      setRunning();
      const task = getStore().tasks[taskId];
      if (task && !['completed', 'failed', 'cancelled'].includes(task.status)) getStore().setStatus(taskId, 'completed');
    },
    failed: error => {
      setRunning();
      const task = getStore().tasks[taskId];
      if (task && !['completed', 'failed', 'cancelled'].includes(task.status)) getStore().setStatus(taskId, 'failed', classifyTaskError(error));
    },
    cancelled: () => {
      const task = getStore().tasks[taskId];
      if (task && !['completed', 'failed', 'cancelled'].includes(task.status)) getStore().setStatus(taskId, 'cancelled');
    },
  };
}
