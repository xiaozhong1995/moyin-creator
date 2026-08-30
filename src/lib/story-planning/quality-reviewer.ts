import type { PromptBundleSet, QualityReview, ShotPlan } from './contracts';
import { buildDefaultTimelineRanges } from './timeline';

const TIME_RANGE_PATTERNS = [
  /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:-|–|—|至|到|to)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)$/i,
  /^从\s*(\d+(?:\.\d+)?)\s*秒\s*(?:到|至)\s*(\d+(?:\.\d+)?)\s*秒$/,
  /^from\s*(\d+(?:\.\d+)?)\s*s\s*to\s*(\d+(?:\.\d+)?)\s*s$/i,
];
const INLINE_TIME_RANGE_PATTERNS = [
  /\d+(?:\.\d+)?\s*(?:s|秒)?\s*(?:-|–|—|至|到|to)\s*\d+(?:\.\d+)?\s*(?:s|秒)/gi,
];

interface TimelineRange {
  start: number;
  end: number;
}

function parseTimelineRange(range: string): TimelineRange | undefined {
  const match = TIME_RANGE_PATTERNS
    .map(pattern => range.trim().match(pattern))
    .find((candidate): candidate is RegExpMatchArray => Boolean(candidate));
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined;
}

function parseInlineTimelineRanges(prompt: string): TimelineRange[] {
  return INLINE_TIME_RANGE_PATTERNS
    .flatMap(pattern => [...prompt.matchAll(pattern)].map(match => ({
      index: match.index ?? Number.MAX_SAFE_INTEGER,
      range: parseTimelineRange(match[0]),
    })))
    .filter((match): match is { index: number; range: TimelineRange } => Boolean(match.range))
    .sort((left, right) => left.index - right.index)
    .map(match => match.range);
}

function coversWholeShot(ranges: TimelineRange[], duration: number): boolean {
  return ranges.length > 0
    && Math.abs(ranges[0].start) < 0.1
    && Math.abs(ranges.at(-1)!.end - duration) < 0.1
    && ranges.every((range, rangeIndex) => (
      rangeIndex === 0 || Math.abs(range.start - ranges[rangeIndex - 1].end) < 0.1
    ));
}

export function reviewScenePlan(shots: ShotPlan, prompts: PromptBundleSet): QualityReview {
  const issues: QualityReview['issues'] = [];
  const orders = shots.shots.map(shot => shot.order);
  const expected = shots.shots.map((_, index) => index + 1);
  if (JSON.stringify(orders) !== JSON.stringify(expected)) {
    issues.push({ code: 'SHOT_ORDER_GAP', severity: 'error', message: '镜头 order 不连续' });
  }
  const calculatedDuration = shots.shots.reduce((total, shot) => total + shot.duration, 0);
  if (Math.abs(calculatedDuration - shots.totalDuration) > 0.1) {
    issues.push({ code: 'TOTAL_DURATION_MISMATCH', severity: 'error', message: '镜头时长之和与 ShotPlan.totalDuration 不一致' });
  }
  const promptMap = new Map(prompts.bundles.map(bundle => [bundle.plannedShotId, bundle]));
  for (const [index, shot] of shots.shots.entries()) {
    const expectedPreviousId = index === 0 ? undefined : shots.shots[index - 1].id;
    if (shot.continuity.previousShotId !== expectedPreviousId) {
      issues.push({ code: 'CONTINUITY_REFERENCE_INVALID', severity: 'error', plannedShotId: shot.id, field: 'continuity.previousShotId', message: '镜头连续性只能引用前一镜' });
    }
    const prompt = promptMap.get(shot.id);
    if (!prompt) {
      issues.push({ code: 'PROMPT_MISSING', severity: 'error', plannedShotId: shot.id, message: '缺少 PromptBundle' });
      continue;
    }
    if (shot.needsEndFrame && (!prompt.endFramePrompt || !prompt.endFramePromptZh)) {
      issues.push({ code: 'END_FRAME_PROMPT_MISSING', severity: 'error', plannedShotId: shot.id, message: '需要尾帧但缺少尾帧提示词' });
    }
    const timeline = prompt.promptSections.actionTimeline;
    const ranges = timeline.map(item => parseTimelineRange(item.range));
    if (ranges.some(range => !range)) {
      issues.push({
        code: 'VIDEO_PROMPT_TIMELINE_INVALID', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections.actionTimeline',
        message: '动作时间线必须使用如 0-4s 或 4-8 秒的连续时间范围',
      });
    } else if (ranges.length > 0) {
      if (!coversWholeShot(ranges as TimelineRange[], shot.duration)) {
        issues.push({
          code: 'VIDEO_PROMPT_TIMELINE_INCOMPLETE', severity: 'error', plannedShotId: shot.id,
          field: 'promptSections.actionTimeline',
          message: '动作时间线必须从 0 秒连续覆盖到镜头结束，不能跳段或重叠',
        });
      } else if (shot.duration > 12 && ranges.length < buildDefaultTimelineRanges(shot.duration).length) {
        issues.push({
          code: 'VIDEO_PROMPT_TIMELINE_TOO_COARSE', severity: 'error', plannedShotId: shot.id,
          field: 'promptSections.actionTimeline',
          message: '超过 8 秒的镜头必须按动作阶段拆分为多个连续时间段',
        });
      }
    }
    const renderedTimelines = [
      { field: 'videoPromptZh', label: '中文', ranges: parseInlineTimelineRanges(prompt.videoPromptZh) },
      { field: 'videoPrompt', label: '英文', ranges: parseInlineTimelineRanges(prompt.videoPrompt) },
    ];
    for (const renderedTimeline of renderedTimelines) {
      if (renderedTimeline.ranges.length === 0) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_INVALID', severity: 'error', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词必须直接写出动作时间线`,
        });
      } else if (!coversWholeShot(renderedTimeline.ranges, shot.duration)) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE', severity: 'error', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词的时间线必须从 0 秒连续覆盖到镜头结束，不能跳段或重叠`,
        });
      } else if (shot.duration > 12 && renderedTimeline.ranges.length < buildDefaultTimelineRanges(shot.duration).length) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_TOO_COARSE', severity: 'error', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词超过 8 秒时必须按动作阶段拆分`,
        });
      }
    }
    if (shot.duration < 3 && (shot.dialogue || '').length > 18) {
      issues.push({ code: 'DURATION_TOO_SHORT', severity: 'warning', plannedShotId: shot.id, field: 'duration', message: '对白长度与镜头时长可能不匹配' });
    }
  }
  const score = Math.max(0, 100 - issues.filter(issue => issue.severity === 'error').length * 15 - issues.filter(issue => issue.severity === 'warning').length * 5);
  return { passed: !issues.some(issue => issue.severity === 'error'), score, issues, autoFixes: [] };
}
