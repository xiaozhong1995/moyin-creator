import { describe, expect, it } from 'vitest';
import { mergeChapterCandidates, splitChapterCandidate } from '@/lib/novel/chapter-editor';

describe('chapter editor', () => {
  const chapter = {
    title: '第1章', rawText: '第一段内容。\n\n第二段内容。', startOffset: 10, endOffset: 25,
    splitRule: 'heading' as const, warnings: [],
  };

  it('splits a chapter at a source-relative UTF-16 offset and marks both pieces manual', () => {
    const parts = splitChapterCandidate(chapter, 6);
    expect(parts.map(part => part.rawText)).toEqual(['第一段内容。', '第二段内容。']);
    expect(parts.map(part => part.startOffset)).toEqual([10, 18]);
    expect(parts.every(part => part.splitRule === 'manual')).toBe(true);
  });

  it('rejects a split outside the chapter source range', () => {
    expect(() => splitChapterCandidate(chapter, 0)).toThrow('章节切分点必须位于正文中');
  });

  it('merges adjacent chapters without inventing source text', () => {
    const merged = mergeChapterCandidates([
      { ...chapter, rawText: '甲。', startOffset: 0, endOffset: 2 },
      { ...chapter, title: '第2章', rawText: '乙。', startOffset: 2, endOffset: 4 },
    ]);
    expect(merged).toMatchObject({ title: '第1章 + 第2章', rawText: '甲。乙。', startOffset: 0, endOffset: 4, splitRule: 'manual' });
  });
});
