import { canonicalHash } from '@/lib/story-planning/hash';
import { useTaskCenterStore } from '@/stores/task-center-store';
import type { GenerationTask, TaskKind } from '@/types/task-center';

export async function enqueuePersistentTask(input: Omit<GenerationTask, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'retryCount' | 'artifactIds'>): Promise<string> {
  const inputHash = input.inputHash || await canonicalHash(input.scope);
  const existing = useTaskCenterStore.getState().findByIdempotency(input.projectId, input.kind, inputHash, input.scope);
  if (existing) return existing.id;
  return useTaskCenterStore.getState().enqueue({ ...input, inputHash });
}

export function classifyTaskError(error: unknown): GenerationTask['error'] {
  const message = error instanceof Error ? error.message : String(error);
  const retryable = /429|timeout|network|fetch|temporarily|ECONNRESET/i.test(message);
  return { code: retryable ? 'RETRYABLE_AI_ERROR' : 'TASK_FAILED', message, retryable };
}

export function isTaskTerminal(status: GenerationTask['status']): boolean {
  return ['completed', 'failed', 'cancelled'].includes(status);
}

export type { TaskKind };
