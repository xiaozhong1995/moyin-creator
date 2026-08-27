import { beforeEach, describe, expect, it } from 'vitest';
import { cancelTask, registerExternalTaskCancellation, registerTaskHandler, resumeTask, resetTaskHandlersForTest, setTaskSleepForTest } from '@/lib/tasks/task-executor';
import { useTaskCenterStore } from '@/stores/task-center-store';

describe('task executor', () => {
  beforeEach(() => {
    useTaskCenterStore.setState({ activeProjectId: null, tasks: {}, events: [] });
    resetTaskHandlersForTest();
    setTaskSleepForTest();
  });

  it('retries retryable handler failures with persisted retry state', async () => {
    const taskId = useTaskCenterStore.getState().enqueue({
      projectId: 'p1', kind: 'agent-run', inputHash: 'input', scope: {},
      progress: { current: 0, total: 1, message: 'queued' }, maxRetries: 3,
    });
    useTaskCenterStore.getState().setStatus(taskId, 'interrupted');
    setTaskSleepForTest(async () => undefined);
    let attempts = 0;
    registerTaskHandler('agent-run', async () => {
      attempts++;
      if (attempts < 3) throw new Error('network timeout');
    });

    await expect(resumeTask(taskId)).resolves.toBe(true);
    expect(attempts).toBe(3);
    expect(useTaskCenterStore.getState().tasks[taskId]).toMatchObject({ status: 'completed', retryCount: 3 });
    expect(useTaskCenterStore.getState().events.map(event => event.type)).toContain('retry-scheduled');
  });

  it('requeues an interrupted task and invokes its registered handler', async () => {
    const taskId = useTaskCenterStore.getState().enqueue({
      projectId: 'p1', kind: 'agent-run', inputHash: 'input', scope: {},
      progress: { current: 0, total: 1, message: 'queued' }, maxRetries: 2,
    });
    useTaskCenterStore.getState().setStatus(taskId, 'interrupted');
    const seen: string[] = [];
    registerTaskHandler('agent-run', async task => { seen.push(task.id); });

    await expect(resumeTask(taskId)).resolves.toBe(true);
    expect(seen).toEqual([taskId]);
    expect(useTaskCenterStore.getState().tasks[taskId].status).toBe('completed');
  });

  it('aborts a running task through the executor cancellation registry', async () => {
    const taskId = useTaskCenterStore.getState().enqueue({
      projectId: 'p1', kind: 'agent-run', inputHash: 'input', scope: {},
      progress: { current: 0, total: 1, message: 'queued' }, maxRetries: 2,
    });
    useTaskCenterStore.getState().setStatus(taskId, 'interrupted');
    let aborted = false;
    registerTaskHandler('agent-run', async (_task, signal) => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true }));
    });
    const running = resumeTask(taskId);
    expect(cancelTask(taskId)).toBe(true);
    await running;
    expect(aborted).toBe(true);
    expect(useTaskCenterStore.getState().tasks[taskId].status).toBe('cancelled');
  });

  it('notifies an external media runner when its persisted task is cancelled', () => {
    const taskId = useTaskCenterStore.getState().enqueue({
      projectId: 'p1', kind: 'video', inputHash: 'input', scope: {},
      progress: { current: 0, total: 100, message: 'queued' }, maxRetries: 2,
    });
    let calls = 0;
    registerExternalTaskCancellation(taskId, () => { calls++; });

    expect(cancelTask(taskId)).toBe(true);
    expect(calls).toBe(1);
    expect(useTaskCenterStore.getState().tasks[taskId].status).toBe('cancelled');
  });
});
