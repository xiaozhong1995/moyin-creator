import { describe, expect, it } from 'vitest';
import { splitNovelChapters } from '@/lib/novel/chapter-splitter';
import { chunkChapter } from '@/lib/novel/event-chunker';
import { MAX_NOVEL_FILE_BYTES, validateNovelFile } from '@/lib/novel/novel-import-service';

describe('novel processing', () => {
  it('splits explicit Chinese chapter headings without losing order', () => {
    const chapters = splitNovelChapters('第一章 初见\n甲走进门。\n\n第二章 冲突\n乙拔刀。');
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toContain('第一章');
    expect(chapters[1].rawText).toContain('乙拔刀');
  });

  it('marks length fallback for text without headings', () => {
    const chapters = splitNovelChapters('甲。'.repeat(20), { fallbackLength: 10 });
    expect(chapters[0].splitRule).toBe('length-fallback');
    expect(chapters[0].warnings).toHaveLength(1);
  });

  it('chunks a chapter with source offsets and context windows', () => {
    const chunks = chunkChapter('chapter_1', '甲。'.repeat(7000), 1000, 10);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].startOffset).toBe(0);
    expect(chunks[1].contextBefore.length).toBeGreaterThan(0);
  });

  it('accepts supported novel files and rejects unsupported or oversized files', () => {
    expect(() => validateNovelFile({ name: 'story.md', size: MAX_NOVEL_FILE_BYTES })).not.toThrow();
    expect(() => validateNovelFile({ name: 'story.pdf', size: 1 })).toThrow('仅支持');
    expect(() => validateNovelFile({ name: 'story.txt', size: MAX_NOVEL_FILE_BYTES + 1 })).toThrow('20 MB');
  });
});
