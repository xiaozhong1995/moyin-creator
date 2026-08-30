import { describe, expect, it } from 'vitest';
import { buildDefaultTimelineRanges } from '@/lib/story-planning/timeline';

describe('buildDefaultTimelineRanges', () => {
  it('splits a 15-second shot into four continuous action phases', () => {
    expect(buildDefaultTimelineRanges(15)).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 8 },
      { start: 8, end: 13 },
      { start: 13, end: 15 },
    ]);
  });
});
