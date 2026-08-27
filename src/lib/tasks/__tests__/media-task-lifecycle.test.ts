import { beforeEach, describe, expect, it } from 'vitest';
import { createMediaTaskLifecycle, registerMediaRecoveryProvider, resumePersistentMediaTask } from '@/lib/tasks/media-task-lifecycle';
import { useTaskCenterStore } from '@/stores/task-center-store';

describe('media task lifecycle', () => {
  beforeEach(() => useTaskCenterStore.setState({ activeProjectId: null, tasks: {}, events: [] }));

  it('persists a remote media handle and mirrors polling lifecycle events', async () => {
    const lifecycle = await createMediaTaskLifecycle({
      projectId: 'project_1',
      kind: 'video',
      input: { screenplayId: 'screenplay_1', sceneId: 2, prompt: '人物转身看向门口' },
      scope: { sceneId: 'screenplay_1:2' },
      providerId: 'memefast',
    });

    lifecycle.submitted('remote_video_1');
    lifecycle.progress(35, 'processing');
    lifecycle.completed();

    const task = useTaskCenterStore.getState().tasks[lifecycle.taskId];
    expect(task).toMatchObject({
      kind: 'video',
      status: 'completed',
      providerHandle: { providerId: 'memefast', remoteTaskId: 'remote_video_1' },
      checkpoint: { stage: 'polling', itemIds: ['remote_video_1'] },
      progress: { current: 35, total: 100, message: 'processing' },
    });
  });

  it('records cancellation without converting it into a retryable provider error', async () => {
    const lifecycle = await createMediaTaskLifecycle({
      projectId: 'project_1',
      kind: 'image',
      input: { screenplayId: 'screenplay_1', sceneId: 2 },
      scope: { sceneId: 'screenplay_1:2' },
      providerId: 'memefast',
    });

    lifecycle.cancelled();

    expect(useTaskCenterStore.getState().tasks[lifecycle.taskId]).toMatchObject({
      status: 'cancelled',
      error: undefined,
    });
  });

  it('resumes a persisted remote task through a registered provider adapter', async () => {
    const lifecycle = await createMediaTaskLifecycle({
      projectId: 'project_1', kind: 'video', input: { sceneId: 3 }, scope: { sceneId: 'scene-3' }, providerId: 'provider-1',
    });
    lifecycle.submitted('remote-3');
    useTaskCenterStore.getState().setStatus(lifecycle.taskId, 'interrupted');
    let calls = 0;
    const cleanup = registerMediaRecoveryProvider('provider-1', async () => (++calls === 1
      ? { status: 'processing', progress: 40 }
      : { status: 'completed', progress: 100 }));

    await expect(resumePersistentMediaTask(lifecycle.taskId, undefined, 0)).resolves.toBe(true);
    cleanup();
    expect(calls).toBe(2);
    expect(useTaskCenterStore.getState().tasks[lifecycle.taskId].status).toBe('completed');
  });
});
