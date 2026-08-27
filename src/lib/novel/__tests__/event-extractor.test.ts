import { describe, expect, it } from 'vitest';
import { assignStableEventIds, validateEventSources } from '@/lib/novel/event-extractor';
import { mergeChapterEvents } from '@/lib/novel/event-merger';

const event: any = {
  id: 'event_1', chapterId: 'chapter_1', order: 1, title: '发现', participants: [],
  locations: [], time: '', conflict: '', action: '发现信', result: '', foreshadowing: [],
  importance: 'medium', confidence: 0.9, unsupportedClaims: [], status: 'candidate', editedBy: 'ai', revision: 1,
  sourceRefs: [{ chapterId: 'chapter_1', startOffset: 0, endOffset: 3, quote: '甲发现' }],
};

describe('event source validation', () => {
  it('rejects events whose quotes cannot be located in the source chunk', () => {
    const issues = validateEventSources([event], {
      id: 'chunk_1', chapterId: 'chapter_1', order: 1, startOffset: 0, endOffset: 5,
      text: '甲发现信件', contextBefore: '', contextAfter: '',
    });
    expect(issues).toEqual([]);
    expect(validateEventSources([{ ...event, sourceRefs: [{ ...event.sourceRefs[0], quote: '不存在' }] }], {
      id: 'chunk_1', chapterId: 'chapter_1', order: 1, startOffset: 0, endOffset: 5,
      text: '甲发现信件', contextBefore: '', contextAfter: '',
    })).toContain('SOURCE_QUOTE_MISMATCH:event_1');
  });

  it('replaces model supplied event ids with stable source-derived ids', async () => {
    const [first] = await assignStableEventIds([event], 'chapter_1');
    const [second] = await assignStableEventIds([{ ...event, id: 'model_changed' }], 'chapter_1');
    expect(first.id).toMatch(/^event_chapter_1_/);
    expect(first.id).toBe(second.id);
  });
});

describe('event merger', () => {
  it('merges overlapping events when their actions and participants are substantially alike', () => {
    const [merged] = mergeChapterEvents([
      { ...event, id: 'event_a', action: '林舟发现了信件', participants: [{ name: '林舟' }], sourceRefs: [{ chapterId: 'chapter_1', startOffset: 0, endOffset: 4, quote: '甲发现信' }] },
      { ...event, id: 'event_b', action: '林舟发现信件', participants: [{ name: '林舟' }], sourceRefs: [{ chapterId: 'chapter_1', startOffset: 2, endOffset: 6, quote: '信件落地' }] },
    ]);
    expect(merged.sourceRefs).toHaveLength(2);
    expect(merged.possibleDuplicate).toBeUndefined();
  });

  it('keeps conflicting overlapping events and marks them for user review', () => {
    const events = mergeChapterEvents([
      { ...event, id: 'event_a', action: '林舟捡起信件', participants: [{ name: '林舟' }], sourceRefs: [{ chapterId: 'chapter_1', startOffset: 0, endOffset: 4, quote: '甲发现信' }] },
      { ...event, id: 'event_b', action: '苏梅撕毁信件', participants: [{ name: '苏梅' }], sourceRefs: [{ chapterId: 'chapter_1', startOffset: 2, endOffset: 6, quote: '信件落地' }] },
    ]);
    expect(events).toHaveLength(2);
    expect(events[1].possibleDuplicate?.eventId).toBe('event_a');
  });
});
