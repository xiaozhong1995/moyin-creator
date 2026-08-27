import { describe, expect, it } from 'vitest';
import { TaskPoller } from '../task-poller';
import { TaskQueue } from '../task-queue';

describe('AI core task lifecycle hooks', () => {
  it('reports polling progress and completion for a remote provider task', async () => {
    const events: string[] = [];
    let request = 0;
    const result = await new TaskPoller().poll('remote_1', 'video', {
      interval: 0,
      fetchStatus: async () => (++request === 1
        ? { status: 'processing', progress: 35 }
        : { status: 'completed', progress: 100 }),
      onLifecycle: event => events.push(event.type + ':' + (event.progress ?? '')),
    });

    expect(result.status).toBe('completed');
    expect(events).toEqual(['polling:', 'progress:35', 'progress:100', 'completed:100']);
  });

  it('does not execute an already-aborted queue item and reports cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    const states: string[] = [];
    const queue = new TaskQueue(() => 1);
    queue.setHandler('image', async () => 'unexpected');

    await expect(queue.enqueue({
      id: 'image_1', type: 'image', priority: 1, payload: {}, retryCount: 0, maxRetries: 0,
      signal: controller.signal,
      onStatusChange: event => states.push(event.status),
    })).rejects.toThrow('Task cancelled');
    expect(states).toEqual(['queued', 'cancelled']);
  });
});
