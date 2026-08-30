export interface TimelineRange {
  start: number;
  end: number;
}

/**
 * Returns the default action-phase boundaries used when a long shot needs
 * explicit timing guidance. The ranges are continuous and cover the shot.
 */
export function buildDefaultTimelineRanges(duration: number): TimelineRange[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  if (duration <= 8) return [{ start: 0, end: duration }];
  if (duration <= 12) return [{ start: 0, end: 4 }, { start: 4, end: duration }];
  if (duration <= 14) return [{ start: 0, end: 4 }, { start: 4, end: 8 }, { start: 8, end: duration }];
  return [{ start: 0, end: 3 }, { start: 3, end: 8 }, { start: 8, end: 13 }, { start: 13, end: duration }];
}

export function formatTimelineRange(range: TimelineRange): string {
  return `${range.start}s-${range.end}s`;
}
