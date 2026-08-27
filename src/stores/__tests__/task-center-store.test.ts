import { beforeEach, describe, expect, it } from 'vitest';
import { useTaskCenterStore } from '@/stores/task-center-store';

describe('task center store', () => {
  beforeEach(() => useTaskCenterStore.setState({ activeProjectId: null, tasks: {}, events: [] }));

  it('deduplicates active tasks by project, input hash and scope', () => {
    const store = useTaskCenterStore.getState();
    const id = store.enqueue({
      projectId: 'p1', kind: 'story-planning', inputHash: 'same', scope: { episodeIndex: 1 },
      progress: { current: 0, total: 1, message: 'queued' }, maxRetries: 3,
    });
    expect(store.findByIdempotency('p1', 'story-planning', 'same', { episodeIndex: 1 })?.id).toBe(id);
  });

  it('marks previously running tasks as interrupted on recovery', () => {
    const store = useTaskCenterStore.getState();
    const id = store.enqueue({
      projectId: 'p1', kind: 'story-planning', inputHash: 'same', scope: {},
      progress: { current: 0, total: 1, message: 'queued' }, maxRetries: 3,
    });
    store.setStatus(id, 'running');
    store.recoverInterrupted();
    expect(useTaskCenterStore.getState().tasks[id].status).toBe('interrupted');
  });

  it('requeues an interrupted task with a bounded retry count', () => {
    const store = useTaskCenterStore.getState();
    const id = store.enqueue({
      projectId: 'p1', kind: 'story-planning', inputHash: 'same', scope: { episodeIndex: 1 },
      progress: { current: 2, total: 5, message: 'planning' }, maxRetries: 2,
    });
    store.setStatus(id, 'interrupted');

    expect(store.retryTask(id)).toBe(true);
    expect(useTaskCenterStore.getState().tasks[id]).toMatchObject({
      status: 'queued', retryCount: 1, error: undefined,
    });
    store.setStatus(id, 'failed');
    expect(store.retryTask(id)).toBe(true);
    store.setStatus(id, 'failed');
    expect(store.retryTask(id)).toBe(false);
  });
});
