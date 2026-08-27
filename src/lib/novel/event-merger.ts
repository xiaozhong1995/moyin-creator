import type { ChapterEvent } from '@/types/novel-events';

function characterSimilarity(left: string, right: string): number {
  const a = new Set(left.replace(/\s+/g, ''));
  const b = new Set(right.replace(/\s+/g, ''));
  const union = new Set([...a, ...b]);
  if (!union.size) return 1;
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return common / union.size;
}

function participantSimilarity(left: ChapterEvent, right: ChapterEvent): number {
  const a = new Set(left.participants.map(item => item.name.trim()).filter(Boolean));
  const b = new Set(right.participants.map(item => item.name.trim()).filter(Boolean));
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return common / Math.max(a.size, b.size);
}

export function mergeChapterEvents(events: ChapterEvent[]): ChapterEvent[] {
  const sorted = [...events].sort((a, b) => (a.sourceRefs[0]?.startOffset || 0) - (b.sourceRefs[0]?.startOffset || 0));
  const merged: ChapterEvent[] = [];
  for (const event of sorted) {
    const previous = merged[merged.length - 1];
    const overlaps = previous && event.sourceRefs.some(current => previous.sourceRefs.some(prev => current.startOffset < prev.endOffset && prev.startOffset < current.endOffset));
    const sameAction = previous && characterSimilarity(previous.action, event.action) >= 0.6;
    const sameParticipants = previous && participantSimilarity(previous, event) >= 0.5;
    if (overlaps && sameAction && sameParticipants) {
      previous.sourceRefs = [...previous.sourceRefs, ...event.sourceRefs];
      previous.result = previous.result || event.result;
      previous.foreshadowing = [...new Set([...previous.foreshadowing, ...event.foreshadowing])];
    } else {
      merged.push({
        ...event,
        sourceRefs: [...event.sourceRefs],
        ...(overlaps && previous ? { possibleDuplicate: { eventId: previous.id, reason: '来源文本重叠，但动作或参与者不够相似' } } : {}),
      });
    }
  }
  return merged.map((event, index) => ({ ...event, order: index + 1 }));
}
