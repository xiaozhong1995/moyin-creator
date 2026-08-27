import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createProjectScopedStorage } from '@/lib/project-storage';
import type { ChapterEvent, EventExtractionRun } from '@/types/novel-events';

interface NovelEventState {
  events: Record<string, ChapterEvent>;
  runs: Record<string, EventExtractionRun>;
  upsertEvents: (events: ChapterEvent[]) => void;
  updateEvent: (id: string, patch: Partial<ChapterEvent>) => string | undefined;
  mergeEvents: (primaryId: string, duplicateId: string) => string | undefined;
  splitEvent: (id: string) => string[];
  setRun: (run: EventExtractionRun) => void;
  getConfirmed: (chapterId: string) => ChapterEvent[];
  getConfirmedProject: () => ChapterEvent[];
}

export const useNovelEventStore = create<NovelEventState>()(
  persist(
    (set, get) => ({
      events: {},
      runs: {},
      upsertEvents: events => set(state => ({
        events: { ...state.events, ...Object.fromEntries(events.map(event => [event.id, event])) },
      })),
      updateEvent: (id, patch) => {
        const event = get().events[id];
        if (!event) return undefined;
        const revision = event.revision + 1;
        const nextId = `${event.id}_r${revision}`;
        set(state => ({
          events: {
            ...state.events,
            [id]: { ...event, status: 'superseded' },
            [nextId]: { ...event, ...patch, id: nextId, revision, editedBy: 'user' },
          },
        }));
        return nextId;
      },
      mergeEvents: (primaryId, duplicateId) => {
        const primary = get().events[primaryId];
        const duplicate = get().events[duplicateId];
        if (!primary || !duplicate || primary.chapterId !== duplicate.chapterId) return undefined;
        const revision = Math.max(primary.revision, duplicate.revision) + 1;
        const id = `${primary.id}_merged_r${revision}`;
        set(state => ({
          events: {
            ...state.events,
            [primaryId]: { ...primary, status: 'superseded' },
            [duplicateId]: { ...duplicate, status: 'superseded' },
            [id]: {
              ...primary, id, revision, editedBy: 'user', status: 'candidate', possibleDuplicate: undefined,
              sourceRefs: [...primary.sourceRefs, ...duplicate.sourceRefs].sort((a, b) => a.startOffset - b.startOffset),
              participants: [...primary.participants, ...duplicate.participants].filter((item, index, values) => values.findIndex(value => value.name === item.name) === index),
              foreshadowing: [...new Set([...primary.foreshadowing, ...duplicate.foreshadowing])],
              unsupportedClaims: [...new Set([...primary.unsupportedClaims, ...duplicate.unsupportedClaims])],
            },
          },
        }));
        return id;
      },
      splitEvent: id => {
        const event = get().events[id];
        if (!event || event.sourceRefs.length < 2) return [];
        const revision = event.revision + 1;
        const ids = event.sourceRefs.map((source, index) => `${event.id}_split${index + 1}_r${revision}`);
        set(state => ({
          events: {
            ...state.events,
            [id]: { ...event, status: 'superseded' },
            ...Object.fromEntries(event.sourceRefs.map((source, index) => [ids[index], {
              ...event, id: ids[index], title: `${event.title}（${index + 1}）`, sourceRefs: [source], order: event.order + index,
              revision, editedBy: 'user' as const, possibleDuplicate: undefined,
            }])),
          },
        }));
        return ids;
      },
      setRun: run => set(state => ({ runs: { ...state.runs, [run.runId]: run } })),
      getConfirmed: chapterId => Object.values(get().events).filter(event => event.chapterId === chapterId && event.status === 'confirmed').sort((a, b) => a.order - b.order),
      getConfirmedProject: () => Object.values(get().events).filter(event => event.status === 'confirmed').sort((a, b) => a.order - b.order),
    }),
    {
      name: 'moyin-novel-events',
      storage: createJSONStorage(() => createProjectScopedStorage('novel-events')),
      partialize: state => ({ events: state.events, runs: state.runs }),
    },
  ),
);
