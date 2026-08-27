import type { PromptBundleSet, QualityReview, ShotPlan } from './contracts';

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
    if (prompt.promptQuality.dynamicVerbCount < 1 || prompt.promptSections.actionTimeline.length === 0) {
      issues.push({ code: 'VIDEO_PROMPT_STATIC', severity: 'error', plannedShotId: shot.id, message: '视频提示词缺少动作时间线或动态动词' });
    }
    if (shot.duration < 3 && (shot.dialogue || '').length > 18) {
      issues.push({ code: 'DURATION_TOO_SHORT', severity: 'warning', plannedShotId: shot.id, field: 'duration', message: '对白长度与镜头时长可能不匹配' });
    }
  }
  const score = Math.max(0, 100 - issues.filter(issue => issue.severity === 'error').length * 15 - issues.filter(issue => issue.severity === 'warning').length * 5);
  return { passed: !issues.some(issue => issue.severity === 'error'), score, issues, autoFixes: [] };
}
