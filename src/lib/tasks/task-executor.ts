import { classifyTaskError } from './task-center';
import { useTaskCenterStore } from '@/stores/task-center-store';
import type { GenerationTask, TaskKind } from '@/types/task-center';

export type PersistentTaskHandler = (task: GenerationTask, signal: AbortSignal) => Promise<void>;

const handlers = new Map<TaskKind, PersistentTaskHandler>();
const controllers = new Map<string, AbortController>();
const externalCancellationHandlers = new Map<string, () => void>();
const retryDelaysMs = [2_000, 4_000, 8_000];

let sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const timeout = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => {
    clearTimeout(timeout);
    reject(new DOMException('任务已取消', 'AbortError'));
  }, { once: true });
});

export function setTaskSleepForTest(next?: (ms: number, signal: AbortSignal) => Promise<void>): void {
  sleep = next || ((ms, signal) => new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timeout);
      reject(new DOMException('任务已取消', 'AbortError'));
    }, { once: true });
  }));
}

export function registerTaskHandler(kind: TaskKind, handler: PersistentTaskHandler): void {
  handlers.set(kind, handler);
}

/** Registers cancellation for work that is owned by a browser Worker, not this executor. */
export function registerExternalTaskCancellation(taskId: string, handler: () => void): () => void {
  externalCancellationHandlers.set(taskId, handler);
  return () => externalCancellationHandlers.delete(taskId);
}

export async function resumeTask(taskId: string): Promise<boolean> {
  const store = useTaskCenterStore.getState();
  const task = store.tasks[taskId];
  if (!task || !store.retryTask(taskId)) return false;
  const handler = handlers.get(task.kind);
  if (!handler) {
    store.setStatus(taskId, 'failed', {
      code: 'TASK_HANDLER_UNAVAILABLE',
      message: `任务类型 ${task.kind} 暂不支持恢复`,
      retryable: false,
    });
    return false;
  }
  const controller = new AbortController();
  controllers.set(taskId, controller);
  store.setStatus(taskId, 'running');
  try {
    while (!controller.signal.aborted) {
      try {
        await handler(useTaskCenterStore.getState().tasks[taskId], controller.signal);
        if (useTaskCenterStore.getState().tasks[taskId]?.status === 'running') store.setStatus(taskId, 'completed');
        return true;
      } catch (error) {
        if (controller.signal.aborted) return false;
        const classified = classifyTaskError(error) || { code: 'TASK_FAILED', message: error instanceof Error ? error.message : String(error), retryable: false };
        store.setStatus(taskId, 'failed', classified);
        const current = useTaskCenterStore.getState().tasks[taskId];
        if (!classified.retryable || !current || current.retryCount >= current.maxRetries) return false;
        const delayMs = retryDelaysMs[Math.min(current.retryCount - 1, retryDelaysMs.length - 1)];
        store.appendEvent(taskId, 'retry-scheduled', { delayMs, retryCount: current.retryCount, error: classified.code });
        await sleep(delayMs, controller.signal);
        if (!store.retryTask(taskId)) return false;
        store.setStatus(taskId, 'running');
      }
    }
    return false;
  } finally {
    controllers.delete(taskId);
  }
}

export function cancelTask(taskId: string): boolean {
  const task = useTaskCenterStore.getState().tasks[taskId];
  if (!task || ['completed', 'failed', 'cancelled'].includes(task.status)) return false;
  controllers.get(taskId)?.abort();
  externalCancellationHandlers.get(taskId)?.();
  externalCancellationHandlers.delete(taskId);
  useTaskCenterStore.getState().setStatus(taskId, 'cancelled');
  return true;
}

export function resetTaskHandlersForTest(): void {
  handlers.clear();
  controllers.clear();
  externalCancellationHandlers.clear();
  setTaskSleepForTest();
}
