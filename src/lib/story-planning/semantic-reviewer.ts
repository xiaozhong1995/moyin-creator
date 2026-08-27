import { z } from 'zod';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { type ArtifactMeta, type PromptBundleSet, type QualityReview, type ShotPlan } from './contracts';
import { callStructured } from './structured-call';

const DELIVERED_PROMPT_REVIEW_INSTRUCTIONS = `
逐镜审核实际交付给视频模型的 videoPromptZh 和 videoPrompt；它们是唯一成片输入。
审核每个镜头是否保持同一连续时刻和同一动作，不新增剧情或跳切；时间线的段数由创作需要决定，持续动作可只用一个完整时间段，不能强制均分。检查实际提示词是否清楚写出与镜头时长相称的动作发展、可见的主体/环境/镜头动态和与画面同步的声音。允许无人物、静态环境或无可辨识声音，但必须在实际提示词中清楚说明且符合镜头计划。
只有能指出具体 videoPromptZh 或 videoPrompt 缺陷时才能报告 error；以 VIDEO_PROMPT_DELIVERED_ 开头命名提示词问题，写入 plannedShotId 和对应 field。issues 为空时必须返回 passed:true；有 error 时必须返回 passed:false。autoFixes 必须为空数组。不要改写候选提示词，不要基于输入之外的事实推断缺陷。`;

function createDeliveredPromptPayload(shots: ShotPlan, prompts: PromptBundleSet) {
  return {
    shots: shots.shots.map(shot => ({
      id: shot.id,
      duration: shot.duration,
      sourceText: shot.sourceText,
      action: shot.action,
      visualDescription: shot.visualDescription,
      cameraMovement: shot.cameraMovement,
      startState: shot.startState,
      endState: shot.endState,
      dialogue: shot.dialogue,
      ambientSound: shot.ambientSound,
      soundEffect: shot.soundEffect,
    })),
    prompts: prompts.bundles.map(prompt => ({
      plannedShotId: prompt.plannedShotId,
      videoPromptZh: prompt.videoPromptZh,
      videoPrompt: prompt.videoPrompt,
    })),
  };
}

function createSemanticPromptReviewSchema(shots: ShotPlan) {
  const knownShotIds = new Set(shots.shots.map(shot => shot.id));
  return z.object({
    passed: z.boolean(),
    score: z.number().min(0).max(100),
    issues: z.array(z.object({
      code: z.string().regex(/^VIDEO_PROMPT_DELIVERED_/),
      severity: z.enum(['info', 'warning', 'error']),
      plannedShotId: z.string().refine(id => knownShotIds.has(id), '未知的 plannedShotId'),
      field: z.enum(['videoPrompt', 'videoPromptZh']),
      message: z.string(),
    })),
    autoFixes: z.array(z.never()).max(0),
  }).refine(
    review => review.passed === !review.issues.some(issue => issue.severity === 'error'),
    'passed 必须与 error 审核项一致',
  );
}

export async function reviewPromptSemantics(input: {
  projectId: string;
  shots: ShotPlan;
  prompts: PromptBundleSet;
  metadata: ArtifactMeta;
  signal?: AbortSignal;
}): Promise<QualityReview> {
  const skill = await getPlanningSkill('quality_review', input.projectId);
  const semanticSystemPrompt = `${skill.content}\n${DELIVERED_PROMPT_REVIEW_INSTRUCTIONS}\nReturn an ArtifactEnvelope with data matching quality-review.`;
  const reviewInput = JSON.stringify({
    meta: input.metadata,
    payload: createDeliveredPromptPayload(input.shots, input.prompts),
  });
  const result = await callStructured({
    systemPrompt: semanticSystemPrompt,
    userPrompt: reviewInput,
    repairContext: reviewInput,
    repairSystemPrompt: semanticSystemPrompt,
    schema: createSemanticPromptReviewSchema(input.shots),
    metadata: input.metadata,
    options: { maxTokens: 5000 },
    signal: input.signal,
  });
  return result.data;
}

export function mergeQualityReviews(...reviews: QualityReview[]): QualityReview {
  const issues = reviews.flatMap(review => review.issues);
  return {
    passed: !issues.some(issue => issue.severity === 'error'),
    score: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review.score, 0) / reviews.length) : 0,
    issues,
    autoFixes: reviews.flatMap(review => review.autoFixes),
  };
}
