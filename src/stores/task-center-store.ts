import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { nanoid } from 'nanoid';
import { createProjectScopedStorage } from '@/lib/project-storage';
import type { GenerationTask, TaskEvent, TaskKind, TaskStatus } from '@/types/task-center';

interface TaskCenterState {
  activeProjectId: string | null;
  tasks: Record<string, GenerationTask>;
  events: TaskEvent[];
  enqueue: (task: Omit<GenerationTask, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'retryCount' | 'artifactIds'> & Partial<Pick<GenerationTask, 'status' | 'retryCount' | 'artifactIds'>>) => string;
  updateTask: (taskId: string, patch: Partial<GenerationTask>) => void;
  appendEvent: (taskId: string, type: string, payload?: Record<string, unknown>) => void;
  setStatus: (taskId: string, status: TaskStatus, error?: GenerationTask['error']) => void;
  setProgress: (taskId: string, progress: GenerationTask['progress'], stage?: string) => void;
  setCheckpoint: (taskId: string, checkpoint: GenerationTask['checkpoint']) => void;
  addArtifacts: (taskId: string, artifactIds: string[]) => void;
  findByIdempotency: (projectId: string, kind: TaskKind, inputHash: string, scope: GenerationTask['scope']) => GenerationTask | undefined;
  recoverInterrupted: () => void;
  retryTask: (taskId: string) => boolean;
  removeTask: (taskId: string) => void;
}

function sameScope(a: GenerationTask['scope'], b: GenerationTask['scope']): boolean {
  return a.episodeIndex === b.episodeIndex && a.sceneId === b.sceneId && a.chapterId === b.chapterId;
}

export const useTaskCenterStore = create<TaskCenterState>()(
  persist(
    (set, get) => ({
      activeProjectId: null,
      tasks: {},
      events: [],
      enqueue: (input) => {
        const now = Date.now();
        const id = nanoid();
        const task: GenerationTask = {
          ...input,
          id,
          status: input.status || 'queued',
          retryCount: input.retryCount || 0,
          artifactIds: input.artifactIds || [],
          createdAt: now,
          updatedAt: now,
        };
        set(state => ({ tasks: { ...state.tasks, [id]: task } }));
        get().appendEvent(id, 'queued', { kind: task.kind, inputHash: task.inputHash });
        return id;
      },
      updateTask: (taskId, patch) => set(state => {
        const current = state.tasks[taskId];
        if (!current) return state;
        return { tasks: { ...state.tasks, [taskId]: { ...current, ...patch, updatedAt: Date.now() } } };
      }),
      appendEvent: (taskId, type, payload = {}) => set(state => ({
        events: [...state.events, { id: nanoid(), taskId, type, at: Date.now(), payload }].slice(-500),
      })),
      setStatus: (taskId, status, error) => {
        const now = Date.now();
        get().updateTask(taskId, {
          status,
          error,
          ...(status === 'running' ? { startedAt: now } : {}),
          ...(['completed', 'failed', 'cancelled'].includes(status) ? { finishedAt: now } : {}),
        });
        get().appendEvent(taskId, status, error ? { error } : {});
      },
      setProgress: (taskId, progress, stage) => {
        get().updateTask(taskId, { progress, stage });
        get().appendEvent(taskId, 'progress', { progress, stage });
      },
      setCheckpoint: (taskId, checkpoint) => {
        get().updateTask(taskId, { checkpoint });
        get().appendEvent(taskId, 'checkpoint', checkpoint || {});
      },
      addArtifacts: (taskId, artifactIds) => {
        const task = get().tasks[taskId];
        if (!task) return;
        get().updateTask(taskId, { artifactIds: [...new Set([...task.artifactIds, ...artifactIds])] });
        get().appendEvent(taskId, 'artifacts', { artifactIds });
      },
      findByIdempotency: (projectId, kind, inputHash, scope) => Object.values(get().tasks)
        .find(task => task.projectId === projectId && task.kind === kind && task.inputHash === inputHash && sameScope(task.scope, scope) && !['failed', 'cancelled'].includes(task.status)),
      recoverInterrupted: () => {
        const running = Object.values(get().tasks).filter(task => task.status === 'running');
        for (const task of running) get().setStatus(task.id, 'interrupted');
      },
      retryTask: taskId => {
        const task = get().tasks[taskId];
        if (!task || !['failed', 'interrupted'].includes(task.status) || task.retryCount >= task.maxRetries) return false;
        get().updateTask(taskId, {
          status: 'queued',
          retryCount: task.retryCount + 1,
          error: undefined,
          finishedAt: undefined,
        });
        get().appendEvent(taskId, 'requeued', { retryCount: task.retryCount + 1 });
        return true;
      },
      removeTask: (taskId) => set(state => {
        const tasks = { ...state.tasks };
        delete tasks[taskId];
        return { tasks };
      }),
    }),
    {
      name: 'moyin-task-center',
      storage: createJSONStorage(() => createProjectScopedStorage('task-center')),
      partialize: state => ({ activeProjectId: state.activeProjectId, tasks: state.tasks, events: state.events }),
    },
  ),
);
