export interface EventChunk {
  id: string;
  chapterId: string;
  order: number;
  startOffset: number;
  endOffset: number;
  text: string;
  contextBefore: string;
  contextAfter: string;
}

export function chunkChapter(chapterId: string, text: string, targetLength = 6000, contextLength = 500): EventChunk[] {
  const chunks: EventChunk[] = [];
  let start = 0;
  let order = 1;
  while (start < text.length) {
    const desiredEnd = Math.min(text.length, start + targetLength);
    const splitAt = desiredEnd === text.length ? text.length : Math.max(text.lastIndexOf('\n', desiredEnd), text.lastIndexOf('。', desiredEnd));
    const end = splitAt > start + Math.floor(targetLength * 0.5) ? splitAt + 1 : desiredEnd;
    chunks.push({
      id: 'chunk_' + chapterId + '_' + order,
      chapterId,
      order,
      startOffset: start,
      endOffset: end,
      text: text.slice(start, end),
      contextBefore: text.slice(Math.max(0, start - contextLength), start),
      contextAfter: text.slice(end, Math.min(text.length, end + contextLength)),
    });
    start = end;
    order++;
  }
  return chunks;
}
