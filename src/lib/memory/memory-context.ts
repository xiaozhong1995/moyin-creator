import { useProjectMemoryStore } from '@/stores/project-memory-store';
import type { MemoryCategory, MemoryContext } from '@/types/project-memory';

interface MemoryContextInput {
  projectId: string;
  taskType: 'scene' | 'beat' | 'shot' | 'prompt' | 'event';
  episodeIndex?: number;
  sceneId?: string;
  characterIds?: string[];
  tokenBudget: number;
}

function matchesScope(record: { scope: { episodeIndex?: number; sceneId?: string; characterId?: string } }, input: MemoryContextInput): boolean {
  if (record.scope.episodeIndex !== undefined && record.scope.episodeIndex !== input.episodeIndex) return false;
  if (record.scope.sceneId && record.scope.sceneId !== input.sceneId) return false;
  if (record.scope.characterId && !input.characterIds?.includes(record.scope.characterId)) return false;
  return true;
}

function categoryPriority(taskType: MemoryContextInput['taskType'], category: MemoryCategory): number {
  const preferred: Record<MemoryContextInput['taskType'], MemoryCategory[]> = {
    scene: ['world', 'scene', 'continuity'],
    beat: ['world', 'event', 'decision'],
    shot: ['visual', 'character', 'scene', 'continuity'],
    prompt: ['visual', 'character', 'continuity'],
    event: ['world', 'event', 'character'],
  };
  const index = preferred[taskType].indexOf(category);
  return index < 0 ? 0 : preferred[taskType].length - index;
}

export function getMemoryContext(input: MemoryContextInput): MemoryContext {
  const records = useProjectMemoryStore.getState().listConfirmed(input.projectId)
    .filter(record => matchesScope(record, input))
    .sort((a, b) => categoryPriority(input.taskType, b.category) - categoryPriority(input.taskType, a.category) || b.priority - a.priority || b.updatedAt - a.updatedAt);
  const selected: typeof records = [];
  const truncatedIds: string[] = [];
  let chars = 0;
  const charBudget = Math.max(100, input.tokenBudget * 4);
  for (const record of records) {
    const line = '- [' + record.category + '] ' + record.content;
    if (chars + line.length > charBudget) truncatedIds.push(record.id);
    else {
      selected.push(record);
      chars += line.length;
    }
  }
  return {
    records: selected,
    injectedIds: selected.map(record => record.id),
    truncatedIds,
    text: selected.map(record => '- [' + record.category + '] ' + record.content).join('\n'),
  };
}
