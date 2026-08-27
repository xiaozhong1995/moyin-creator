import { useProjectMemoryStore } from '@/stores/project-memory-store';
import type { MemoryCategory, MemoryScope } from '@/types/project-memory';

export async function writeConfirmedMemory(input: {
  projectId: string;
  category: MemoryCategory;
  content: string;
  scope?: Partial<MemoryScope>;
  sourceRef: { type: string; id: string; field?: string };
  priority?: number;
}): Promise<string> {
  return useProjectMemoryStore.getState().add({
    projectId: input.projectId, category: input.category, content: input.content,
    scope: { projectId: input.projectId, ...input.scope }, sourceRef: input.sourceRef,
    confidence: 1, priority: input.priority ?? 5, status: 'confirmed',
  });
}

export async function proposeMemoryCandidate(input: {
  projectId: string;
  category: MemoryCategory;
  content: string;
  scope?: Partial<MemoryScope>;
  sourceRef: { type: string; id: string; field?: string };
  priority?: number;
}): Promise<string> {
  return useProjectMemoryStore.getState().add({
    projectId: input.projectId, category: input.category, content: input.content,
    scope: { projectId: input.projectId, ...input.scope }, sourceRef: input.sourceRef,
    confidence: 0.5, priority: input.priority ?? 5, status: 'candidate',
  });
}
