import type { NovelChapter } from '@/types/novel';

export interface ChapterCandidate {
  title: string;
  rawText: string;
  startOffset: number;
  endOffset: number;
  splitRule: NovelChapter['splitRule'];
  warnings: string[];
}

const headingPattern = /^\s*((?:第\s*[0-9零一二三四五六七八九十百千万]+\s*[章节回部篇].*)|(?:Chapter\s+\d+.*))\s*$/i;

function paragraphBoundary(text: string, desired: number): number {
  const candidates = [text.indexOf('\n\n', desired), text.indexOf('\n', desired)].filter(value => value >= 0);
  return candidates.length ? Math.min(...candidates) : text.length;
}

export function splitNovelChapters(text: string, options: { fallbackLength?: number } = {}): ChapterCandidate[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const headings: Array<{ title: string; offset: number }> = [];
  let offset = 0;
  for (const line of lines) {
    const match = line.match(headingPattern);
    if (match) headings.push({ title: match[1].trim(), offset });
    offset += line.length + 1;
  }
  if (headings.length > 0) {
    return headings.map((heading, index) => {
      const start = heading.offset;
      const end = index + 1 < headings.length ? headings[index + 1].offset : normalized.length;
      const rawText = normalized.slice(start, end).trim();
      return { title: heading.title, rawText, startOffset: start, endOffset: end, splitRule: 'heading', warnings: [] };
    });
  }
  const length = options.fallbackLength || 12000;
  const result: ChapterCandidate[] = [];
  let start = 0;
  let order = 1;
  while (start < normalized.length) {
    const target = Math.min(start + length, normalized.length);
    const end = target < normalized.length ? paragraphBoundary(normalized, target) : normalized.length;
    result.push({
      title: '未命名章节 ' + order,
      rawText: normalized.slice(start, end).trim(),
      startOffset: start,
      endOffset: end,
      splitRule: 'length-fallback',
      warnings: ['未识别章节标题，请确认切分结果'],
    });
    order++;
    start = end;
  }
  return result;
}
