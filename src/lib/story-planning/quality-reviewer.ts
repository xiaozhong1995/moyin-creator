import type { PromptBundleSet, QualityReview, ShotPlan } from './contracts';

const LONG_SHOT_DURATION_SECONDS = 8;
const TIME_RANGE_PATTERN = /^(\d+(?:\.\d+)?)\s*(?:-|–|—|至|到|to)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)$/i;
const INLINE_TIME_RANGE_PATTERN = /\d+(?:\.\d+)?\s*(?:-|–|—|至|到|to)\s*\d+(?:\.\d+)?\s*(?:s|秒)/gi;

interface TimelineRange {
  start: number;
  end: number;
}

function requiredTimelineSegments(duration: number): number {
  return duration >= LONG_SHOT_DURATION_SECONDS ? 3 : 1;
}

function parseTimelineRange(range: string): TimelineRange | undefined {
  const match = range.trim().match(TIME_RANGE_PATTERN);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined;
}

function timeRangeCount(prompt: string): number {
  return [...prompt.matchAll(INLINE_TIME_RANGE_PATTERN)].length;
}

function hasText(value: string): boolean {
  return value.trim().length > 0;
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
    const minimumSegments = requiredTimelineSegments(shot.duration);
    const timeline = prompt.promptSections.actionTimeline;
    if (timeline.length < minimumSegments) {
      issues.push({
        code: 'VIDEO_PROMPT_TIMELINE_TOO_COARSE', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections.actionTimeline',
        message: `${shot.duration} 秒镜头至少需要 ${minimumSegments} 个连续时间段，表现同一动作的起始、发展与落点`,
      });
    }
    const ranges = timeline.map(item => parseTimelineRange(item.range));
    if (ranges.some(range => !range)) {
      issues.push({
        code: 'VIDEO_PROMPT_TIMELINE_INVALID', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections.actionTimeline',
        message: '动作时间线必须使用如 0-4s 或 4-8 秒的连续时间范围',
      });
    } else if (ranges.length > 0) {
      const validRanges = ranges as TimelineRange[];
      const coversWholeShot = Math.abs(validRanges[0].start) < 0.1
        && Math.abs(validRanges.at(-1)!.end - shot.duration) < 0.1
        && validRanges.every((range, rangeIndex) => (
          rangeIndex === 0 || Math.abs(range.start - validRanges[rangeIndex - 1].end) < 0.1
        ));
      if (!coversWholeShot) {
        issues.push({
          code: 'VIDEO_PROMPT_TIMELINE_INCOMPLETE', severity: 'error', plannedShotId: shot.id,
          field: 'promptSections.actionTimeline',
          message: '动作时间线必须从 0 秒连续覆盖到镜头结束，不能跳段或重叠',
        });
      }
    }
    if (timeRangeCount(prompt.videoPromptZh) < minimumSegments || timeRangeCount(prompt.videoPrompt) < minimumSegments) {
      issues.push({
        code: 'VIDEO_PROMPT_TIMELINE_NOT_RENDERED', severity: 'error', plannedShotId: shot.id,
        field: 'videoPromptZh',
        message: '中英文视频提示词都必须直接呈现完整的分段时间线',
      });
    }
    const visualMotionTracks = [
      prompt.promptSections.characterPerformance,
      prompt.promptSections.objectChanges,
      prompt.promptSections.camera,
    ].filter(hasText).length;
    if (visualMotionTracks < 2) {
      issues.push({
        code: 'VIDEO_PROMPT_MOTION_INSUFFICIENT', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections',
        message: '视频提示词至少要描述人物、道具或环境、镜头三类中的两类真实动态变化',
      });
    }
    if (!hasText(prompt.promptSections.audio)) {
      issues.push({
        code: 'VIDEO_PROMPT_AUDIO_MISSING', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections.audio',
        message: '视频提示词必须明确声音设计；无声音时也要写明无可辨识声音',
      });
    }
    if (shot.duration < 3 && (shot.dialogue || '').length > 18) {
      issues.push({ code: 'DURATION_TOO_SHORT', severity: 'warning', plannedShotId: shot.id, field: 'duration', message: '对白长度与镜头时长可能不匹配' });
    }
  }
  const score = Math.max(0, 100 - issues.filter(issue => issue.severity === 'error').length * 15 - issues.filter(issue => issue.severity === 'warning').length * 5);
  return { passed: !issues.some(issue => issue.severity === 'error'), score, issues, autoFixes: [] };
}
