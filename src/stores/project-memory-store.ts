import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { nanoid } from 'nanoid';
import { createProjectScopedStorage } from '@/lib/project-storage';
import { canonicalHash } from '@/lib/story-planning/hash';
import { createMemoryStorage } from '@/lib/memory/memory-storage';
import type { MemoryConflict, MemoryEvent, MemoryRecord, MemoryStatus } from '@/types/project-memory';

const memoryStorage = createMemoryStorage({
  primary: createProjectScopedStorage('project-memory'),
  backup: createProjectScopedStorage('project-memory-last-valid'),
  warning: createProjectScopedStorage('project-memory-recovery'),
});

export function getProjectMemoryRecoveryWarning() {
  return memoryStorage.getRecoveryWarning();
}

function sameScope(left: MemoryRecord['scope'], right: MemoryRecord['scope']): boolean {
  return left.projectId === right.projectId && left.episodeIndex === right.episodeIndex && left.sceneId === right.sceneId && left.characterId === right.characterId;
}

function decisionPolarity(content: string): boolean | undefined {
  if (/(不能|禁止|不得|不可)/.test(content)) return false;
  if (/(必须|可以|允许|应当)/.test(content)) return true;
  return undefined;
}

function conflictingDecision(left: MemoryRecord, right: MemoryRecord): boolean {
  if (left.category !== 'decision' || right.category !== 'decision' || !sameScope(left.scope, right.scope)) return false;
  const leftPolarity = decisionPolarity(left.content);
  const rightPolarity = decisionPolarity(right.content);
  const normalize = (content: string) => content.replace(/(不能|禁止|不得|不可|必须|可以|允许|应当)/g, '');
  return leftPolarity !== undefined && rightPolarity !== undefined && leftPolarity !== rightPolarity && normalize(left.content) === normalize(right.content);
}

interface MemoryState {
  activeProjectId: string | null;
  records: Record<string, MemoryRecord>;
  conflicts: Record<string, MemoryConflict>;
  events: MemoryEvent[];
  add: (record: Omit<MemoryRecord, 'id' | 'createdAt' | 'updatedAt' | 'revision' | 'contentHash'>) => Promise<string>;
  update: (id: string, patch: Partial<Pick<MemoryRecord, 'content' | 'priority' | 'status' | 'validFrom' | 'validTo'>>) => void;
  setStatus: (id: string, status: MemoryStatus) => void;
  addConflict: (memoryIds: string[], reason: string) => string;
  resolveConflict: (id: string, resolutionId: string) => void;
  revert: (id: string) => boolean;
  listConfirmed: (projectId: string) => MemoryRecord[];
}

export const useProjectMemoryStore = create<MemoryState>()(
  persist(
    (set, get) => ({
      activeProjectId: null,
      records: {},
      conflicts: {},
      events: [],
      add: async (input) => {
        const contentHash = await canonicalHash({ category: input.category, content: input.content, scope: input.scope });
        const existing = Object.values(get().records).find(record => record.projectId === input.projectId && record.contentHash === contentHash && record.status !== 'archived');
        if (existing) return existing.id;
        const now = Date.now();
        const id = nanoid();
        const conflictId = nanoid();
        const record = { ...input, id, contentHash, createdAt: now, updatedAt: now, revision: 1 };
        const event: MemoryEvent = { id: nanoid(), memoryId: id, type: 'created', at: now, after: record };
        set(state => {
          const duplicate = input.status === 'confirmed'
            ? Object.values(state.records).find(existing => existing.status === 'confirmed' && conflictingDecision(existing, record))
            : undefined;
          const conflicts = duplicate
            ? { ...state.conflicts, [conflictId]: { id: conflictId, memoryIds: [duplicate.id, id], reason: '同一作用域存在相反的确认决策', status: 'open' as const } }
            : state.conflicts;
          return { records: { ...state.records, [id]: record }, conflicts, events: [...state.events, event].slice(-500) };
        });
        return id;
      },
      update: (id, patch) => set(state => {
        const record = state.records[id];
        if (!record) return state;
        const after = { ...record, ...patch, updatedAt: Date.now(), revision: record.revision + 1 };
        const event: MemoryEvent = { id: nanoid(), memoryId: id, type: 'updated', at: after.updatedAt, before: record, after };
        return { records: { ...state.records, [id]: after }, events: [...state.events, event].slice(-500) };
      }),
      setStatus: (id, status) => get().update(id, { status }),
      addConflict: (memoryIds, reason) => {
        const id = nanoid();
        set(state => ({ conflicts: { ...state.conflicts, [id]: { id, memoryIds, reason, status: 'open' } } }));
        return id;
      },
      resolveConflict: (id, resolutionId) => set(state => {
        const conflict = state.conflicts[id];
        if (!conflict) return state;
        return { conflicts: { ...state.conflicts, [id]: { ...conflict, status: 'resolved', resolutionId } } };
      }),
      revert: id => {
        const event = [...get().events].reverse().find(item => item.memoryId === id && item.before);
        if (!event?.before) return false;
        const now = Date.now();
        const after = { ...event.before, updatedAt: now, revision: event.before.revision + 1 };
        const reverted: MemoryEvent = { id: nanoid(), memoryId: id, type: 'reverted', at: now, before: get().records[id], after };
        set(state => ({ records: { ...state.records, [id]: after }, events: [...state.events, reverted].slice(-500) }));
        return true;
      },
      listConfirmed: (projectId) => Object.values(get().records).filter(record => record.projectId === projectId && record.status === 'confirmed'),
    }),
    {
      name: 'moyin-project-memory',
      storage: createJSONStorage(() => memoryStorage),
      partialize: state => ({ activeProjectId: state.activeProjectId, records: state.records, conflicts: state.conflicts, events: state.events }),
    },
  ),
);
