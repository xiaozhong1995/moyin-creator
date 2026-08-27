import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { nanoid } from 'nanoid';
import { createProjectScopedStorage } from '@/lib/project-storage';
import type { NovelChapter, NovelSource } from '@/types/novel';

interface NovelState {
  activeProjectId: string | null;
  sources: Record<string, NovelSource>;
  chapters: Record<string, NovelChapter>;
  addSource: (source: Omit<NovelSource, 'id' | 'importedAt' | 'version' | 'chapterIds'>) => string;
  updateSource: (id: string, patch: Partial<NovelSource>) => void;
  addChapter: (chapter: Omit<NovelChapter, 'id' | 'updatedAt'>) => string;
  updateChapter: (id: string, patch: Partial<NovelChapter>) => void;
  replaceSourceChapters: (sourceId: string, chapters: Array<Omit<NovelChapter, 'id' | 'updatedAt'>>) => string[];
  listProjectChapters: (projectId: string, sourceId?: string) => NovelChapter[];
  archiveSource: (id: string) => void;
}

export const useNovelStore = create<NovelState>()(
  persist(
    (set, get) => ({
      activeProjectId: null,
      sources: {},
      chapters: {},
      addSource: input => {
        const existing = Object.values(get().sources).find(source => source.projectId === input.projectId && source.sourceHash === input.sourceHash);
        if (existing) return existing.id;
        const id = `novel_${input.sourceHash.slice(0, 8)}`;
        set(state => ({
          sources: { ...state.sources, [id]: { ...input, id, importedAt: Date.now(), version: 1, chapterIds: [] } },
        }));
        return id;
      },
      updateSource: (id, patch) => set(state => {
        const source = state.sources[id];
        if (!source) return state;
        return { sources: { ...state.sources, [id]: { ...source, ...patch, version: source.version + 1 } } };
      }),
      addChapter: input => {
        const id = 'chapter_' + nanoid();
        set(state => ({
          chapters: { ...state.chapters, [id]: { ...input, id, updatedAt: Date.now() } },
          sources: input.sourceId && state.sources[input.sourceId]
            ? { ...state.sources, [input.sourceId]: { ...state.sources[input.sourceId], chapterIds: [...state.sources[input.sourceId].chapterIds, id] } }
            : state.sources,
        }));
        return id;
      },
      updateChapter: (id, patch) => set(state => {
        const chapter = state.chapters[id];
        if (!chapter) return state;
        return { chapters: { ...state.chapters, [id]: { ...chapter, ...patch, updatedAt: Date.now() } } };
      }),
      replaceSourceChapters: (sourceId, inputs) => {
        const source = get().sources[sourceId];
        if (!source) throw new Error('小说来源不存在');
        const now = Date.now();
        const ids = inputs.map(() => 'chapter_' + nanoid());
        set(state => {
          const chapters = { ...state.chapters };
          for (const oldId of state.sources[sourceId].chapterIds) {
            const old = chapters[oldId];
            if (old) chapters[oldId] = { ...old, status: 'archived', updatedAt: now };
          }
          inputs.forEach((input, index) => {
            chapters[ids[index]] = { ...input, id: ids[index], updatedAt: now };
          });
          return {
            chapters,
            sources: {
              ...state.sources,
              [sourceId]: { ...state.sources[sourceId], chapterIds: ids, version: state.sources[sourceId].version + 1 },
            },
          };
        });
        return ids;
      },
      listProjectChapters: (projectId, sourceId) => Object.values(get().chapters)
        .filter(chapter => chapter.projectId === projectId && (!sourceId || chapter.sourceId === sourceId))
        .sort((a, b) => a.order - b.order),
      archiveSource: id => {
        get().updateSource(id, { status: 'archived' });
        set(state => {
          const chapters = { ...state.chapters };
          for (const chapter of Object.values(chapters)) {
            if (chapter.sourceId === id) chapters[chapter.id] = { ...chapter, status: 'archived', updatedAt: Date.now() };
          }
          return { chapters };
        });
      },
    }),
    {
      name: 'moyin-novel-store',
      storage: createJSONStorage(() => createProjectScopedStorage('novel')),
      partialize: state => ({ activeProjectId: state.activeProjectId, sources: state.sources, chapters: state.chapters }),
    },
  ),
);
