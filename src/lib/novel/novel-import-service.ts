import { canonicalHash } from '@/lib/story-planning/hash';
import { useNovelStore } from '@/stores/novel-store';
import { splitNovelChapters } from './chapter-splitter';
import type { ChapterCandidate } from './chapter-splitter';

export const MAX_NOVEL_FILE_BYTES = 20 * 1024 * 1024;
const supportedExtensions = /\.(txt|md|markdown)$/i;

export function validateNovelFile(file: Pick<File, 'name' | 'size'>): void {
  if (!supportedExtensions.test(file.name)) throw new Error('仅支持 .txt、.md 或 .markdown 小说文件');
  if (file.size > MAX_NOVEL_FILE_BYTES) throw new Error('小说文件不能超过 20 MB');
}

export async function importNovelFile(projectId: string, file: File) {
  validateNovelFile(file);
  return importNovelText({ projectId, name: file.name.replace(supportedExtensions, '') || '小说原文', fileName: file.name, text: await file.text() });
}

export async function importNovelText(input: { projectId: string; name: string; text: string; fileName?: string }) {
  const normalized = input.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const sourceHash = await canonicalHash(normalized);
  const sourceId = useNovelStore.getState().addSource({
    projectId: input.projectId,
    name: input.name,
    fileName: input.fileName,
    sourceHash,
    textLength: normalized.length,
    status: 'ready',
    rawText: normalized,
  });
  const candidates = splitNovelChapters(normalized);
  const source = useNovelStore.getState().sources[sourceId];
  if (source && source.chapterIds.length === 0) {
    for (const [index, candidate] of candidates.entries()) {
      useNovelStore.getState().addChapter({
        projectId: input.projectId,
        sourceId,
        order: index + 1,
        title: candidate.title,
        rawText: candidate.rawText,
        sourceHash: await canonicalHash(candidate.rawText),
        textLength: candidate.rawText.length,
        startOffset: candidate.startOffset,
        endOffset: candidate.endOffset,
        status: candidate.warnings.length ? 'needsReview' : 'ready',
        splitRule: candidate.splitRule,
        warnings: candidate.warnings,
      });
    }
  }
  return { sourceId, chapterIds: useNovelStore.getState().sources[sourceId]?.chapterIds || [] };
}

export async function replaceNovelChapters(sourceId: string, candidates: ChapterCandidate[]): Promise<string[]> {
  const store = useNovelStore.getState();
  const source = store.sources[sourceId];
  if (!source) throw new Error('小说来源不存在');
  const chapters = await Promise.all(candidates.map(async (candidate, index) => ({
    projectId: source.projectId,
    sourceId,
    order: index + 1,
    title: candidate.title,
    rawText: candidate.rawText,
    sourceHash: await canonicalHash(candidate.rawText),
    textLength: candidate.rawText.length,
    startOffset: candidate.startOffset,
    endOffset: candidate.endOffset,
    status: candidate.warnings.length ? 'needsReview' as const : 'ready' as const,
    splitRule: candidate.splitRule,
    warnings: candidate.warnings,
  })));
  return store.replaceSourceChapters(sourceId, chapters);
}
