import type { ChapterCandidate } from './chapter-splitter';

function manualCandidate(base: ChapterCandidate, rawText: string, startOffset: number, endOffset: number, title: string): ChapterCandidate {
  return {
    title,
    rawText,
    startOffset,
    endOffset,
    splitRule: 'manual',
    warnings: [],
  };
}

/** Splits at a UTF-16 offset relative to the stored chapter body. */
export function splitChapterCandidate(chapter: ChapterCandidate, offset: number): [ChapterCandidate, ChapterCandidate] {
  if (!Number.isInteger(offset) || offset <= 0 || offset >= chapter.rawText.length) {
    throw new Error('章节切分点必须位于正文中');
  }
  const firstRaw = chapter.rawText.slice(0, offset).trimEnd();
  const remainder = chapter.rawText.slice(offset);
  const prefixLength = remainder.length - remainder.trimStart().length;
  const secondRaw = remainder.trimStart();
  if (!firstRaw || !secondRaw) throw new Error('章节切分点必须位于正文中');
  const firstEnd = chapter.startOffset + firstRaw.length;
  const secondStart = chapter.startOffset + offset + prefixLength;
  return [
    manualCandidate(chapter, firstRaw, chapter.startOffset, firstEnd, `${chapter.title}（上）`),
    manualCandidate(chapter, secondRaw, secondStart, chapter.endOffset, `${chapter.title}（下）`),
  ];
}

export function mergeChapterCandidates(chapters: [ChapterCandidate, ChapterCandidate]): ChapterCandidate {
  const [first, second] = chapters;
  if (first.endOffset > second.startOffset) throw new Error('只能合并顺序相邻且不重叠的章节');
  return manualCandidate(
    first,
    first.rawText + second.rawText,
    first.startOffset,
    second.endOffset,
    `${first.title} + ${second.title}`,
  );
}
