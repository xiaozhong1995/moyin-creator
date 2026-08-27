export type NovelSourceStatus = 'importing' | 'ready' | 'failed' | 'archived';
export type ChapterStatus = 'draft' | 'splitting' | 'needsReview' | 'ready' | 'extracting' | 'partial' | 'failed' | 'archived';

export interface NovelSource {
  id: string;
  projectId: string;
  name: string;
  fileName?: string;
  sourceHash: string;
  textLength: number;
  importedAt: number;
  status: NovelSourceStatus;
  chapterIds: string[];
  version: number;
  rawText: string;
  error?: string;
}

export interface NovelChapter {
  id: string;
  projectId: string;
  sourceId: string;
  order: number;
  title: string;
  rawText: string;
  sourceHash: string;
  textLength: number;
  startOffset: number;
  endOffset: number;
  status: ChapterStatus;
  splitRule: 'heading' | 'length-fallback' | 'manual';
  warnings: string[];
  updatedAt: number;
}
