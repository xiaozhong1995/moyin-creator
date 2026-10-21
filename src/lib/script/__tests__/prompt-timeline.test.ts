import { describe, expect, it } from 'vitest';
import { formatPromptTimeline, parsePromptTimeline } from '@/lib/script/prompt-timeline';

describe('prompt timeline text helpers', () => {
  it('round-trips the timeline through the edit-state string', () => {
    const timeline = [
      { range: '0-4s', action: '镜头缓慢推进' },
      { range: '4-8s', action: '人物拖着行李箱前行' },
    ];
    expect(parsePromptTimeline(formatPromptTimeline(timeline))).toEqual(timeline);
  });

  it('accepts Chinese separators and skips blank lines', () => {
    expect(parsePromptTimeline('0-4s：推近\n\n4-8s｜转身')).toEqual([
      { range: '0-4s', action: '推近' },
      { range: '4-8s', action: '转身' },
    ]);
  });

  it('keeps a line without a separator instead of dropping user input', () => {
    expect(parsePromptTimeline('整段都是动作描述')).toEqual([{ range: '', action: '整段都是动作描述' }]);
  });

  it('returns an empty list for empty input', () => {
    expect(parsePromptTimeline('   ')).toEqual([]);
    expect(parsePromptTimeline(undefined)).toEqual([]);
    expect(formatPromptTimeline([])).toBe('');
  });

  it('formats a range-less phase without a dangling separator', () => {
    expect(formatPromptTimeline([{ range: '', action: '整段动作' }])).toBe('整段动作');
    // 且能被解析回同一条
    expect(parsePromptTimeline(formatPromptTimeline([{ range: '', action: '整段动作' }]))).toEqual([
      { range: '', action: '整段动作' },
    ]);
  });
});
