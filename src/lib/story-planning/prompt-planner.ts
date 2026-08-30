import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import {
  PromptBundleSetSchema,
  assertNonEmptyPlanningItems,
  type ArtifactMeta,
  type PromptBundleSet,
  type QualityReview,
  type ShotPlan,
} from './contracts';
import type { PlanningSceneInput } from './types';
import { buildDefaultTimelineRanges, formatTimelineRange } from './timeline';

const MAX_SHOTS_PER_PROMPT_REQUEST = 2;
const VIDEO_PROMPT_QUALITY_INSTRUCTIONS = `
每个视频提示词都必须是单一连续镜头内的同一动作，不能新增剧情、切镜或未提供的场景事实。图片转视频时，重点描述镜头移动、主体动画和环境/道具变化，不要重复堆砌首帧已有的静态外观。
videoPromptZh 和 videoPrompt 必须直接写出从 0 秒连续覆盖到镜头结束的时间线。由你根据动作复杂度决定使用一个持续时间段还是多个自然演进阶段；长镜头绝不能为了凑段数机械均分。多个阶段必须是同一动作的自然发展，不能跳切、换地点或新增剧情。
超过 12 秒的镜头必须按动作阶段拆分为至少 ${formatTimelineRange(buildDefaultTimelineRanges(15)[0])} 等多个连续时间段；15 秒镜头使用四段节奏（0-3s、3-8s、8-13s、13-15s）或等价的连续阶段。每个阶段都要写清动作变化，不能只返回一个覆盖全程的总段。
直接交付的 videoPromptZh 和 videoPrompt 都必须清楚写入与镜头相称的可见动态（人物、道具/环境、镜头/焦点按创作需要选择）和声音设计；不存在人物或可辨识声音时，要明确写“无人”或“无可辨识声音”。promptSections 仅用于说明，不能替代成片提示词。音频需要与画面节奏匹配。
promptQuality 只能如实汇总上面的内容，不能替代实际提示词。`;

const TIMELINE_REPAIR_ISSUE_CODES = new Set([
  'VIDEO_PROMPT_TIMELINE_INVALID',
  'VIDEO_PROMPT_TIMELINE_INCOMPLETE',
  'VIDEO_PROMPT_TIMELINE_TOO_COARSE',
  'VIDEO_PROMPT_RENDERED_TIMELINE_INVALID',
  'VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE',
  'VIDEO_PROMPT_RENDERED_TIMELINE_TOO_COARSE',
]);

export interface PromptPlanningResult {
  meta: ArtifactMeta;
  data: PromptBundleSet;
  rawResponse: string;
}

export function splitShotsForPromptPlanning<T>(shots: T[], maxShots = MAX_SHOTS_PER_PROMPT_REQUEST): T[][] {
  if (!Number.isInteger(maxShots) || maxShots < 1) {
    throw new Error('maxShots must be a positive integer');
  }
  const batches: T[][] = [];
  for (let index = 0; index < shots.length; index += maxShots) {
    batches.push(shots.slice(index, index + maxShots));
  }
  return batches;
}

export function assertPromptBundleCoverage(
  expectedIds: readonly string[],
  bundles: PromptBundleSet['bundles'],
  batchIndex: number,
): void {
  const expected = new Set(expectedIds);
  const counts = new Map<string, number>();
  for (const bundle of bundles) {
    counts.set(bundle.plannedShotId, (counts.get(bundle.plannedShotId) || 0) + 1);
  }
  const duplicateIds = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);
  if (duplicateIds.length > 0) {
    throw new Error(`PROMPT_BUNDLE_SHOT_DUPLICATE: 第${batchIndex}批镜头提示词重复（${duplicateIds.join(', ')}）`);
  }
  const unknownIds = [...counts.keys()].filter(id => !expected.has(id));
  if (unknownIds.length > 0) {
    throw new Error(`PROMPT_BUNDLE_SHOT_MISMATCH: 第${batchIndex}批包含未请求的镜头（${unknownIds.join(', ')}）`);
  }
  const missingIds = expectedIds.filter(id => !counts.has(id));
  if (missingIds.length > 0) {
    throw new Error(`PROMPT_BUNDLE_SHOT_MISSING: 第${batchIndex}批缺少镜头提示词（${missingIds.join(', ')}）`);
  }
}

export async function planScenePrompts(
  input: PlanningSceneInput,
  shots: { meta: { artifactId: string }; data: ShotPlan },
  runId: string,
  taskId: string,
  signal?: AbortSignal,
) {
  assertNonEmptyPlanningItems(shots.data.shots, 'SHOT_PLAN_EMPTY');
  const skill = await getPlanningSkill('video_prompt_writing', input.projectId);
  const payload = { scene: input.scene, rawContent: input.rawScene.content, shots: shots.data, promptLanguage: 'zh+en', memory: input.memory.text };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'prompt-bundle',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash,
    parentArtifactIds: [shots.meta.artifactId],
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });
  const batches = splitShotsForPromptPlanning(shots.data.shots);
  const promptBatches = batches.length > 0 ? batches : [[]];
  const bundles: PromptBundleSet['bundles'] = [];
  const rawResponses: string[] = [];

  for (let batchIndex = 0; batchIndex < promptBatches.length; batchIndex += 1) {
    if (signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
    const batchShots = promptBatches[batchIndex];
    const batchPayload = {
      ...payload,
      shots: { ...shots.data, shots: batchShots },
      batch: { index: batchIndex + 1, total: promptBatches.length },
    };
    const batchMeta = createArtifactMeta({
      ...meta,
      artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
      sourceHash: await canonicalHash(batchPayload),
    });
    const result = await callStructured<PromptBundleSet>({
      systemPrompt: `${skill.content}\n${VIDEO_PROMPT_QUALITY_INSTRUCTIONS}\n本次只处理当前批次的镜头；每批最多 2 个镜头。Return an ArtifactEnvelope with data matching prompt-bundle.`,
      userPrompt: JSON.stringify({ meta: batchMeta, payload: batchPayload }),
      schema: PromptBundleSetSchema,
      metadata: batchMeta,
      options: { maxTokens: 10000 },
      signal,
    });
    assertNonEmptyPlanningItems(result.data.bundles, `PROMPT_BUNDLE_EMPTY: 第${batchIndex + 1}批`);
    assertPromptBundleCoverage(batchShots.map(shot => shot.id), result.data.bundles, batchIndex + 1);
    bundles.push(...result.data.bundles);
    rawResponses.push(result.rawResponse);
  }

  return { meta, data: { bundles }, rawResponse: rawResponses.join('\n\n') };
}

export async function repairScenePromptTimelines(
  input: PlanningSceneInput,
  shots: { meta: { artifactId: string }; data: ShotPlan },
  prompts: { meta: { artifactId: string }; data: PromptBundleSet },
  review: QualityReview,
  runId: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<PromptPlanningResult | undefined> {
  const affectedShotIds = [...new Set(review.issues
    .filter(issue => issue.severity === 'error'
      && TIMELINE_REPAIR_ISSUE_CODES.has(issue.code)
      && typeof issue.plannedShotId === 'string')
    .map(issue => issue.plannedShotId!))];
  if (affectedShotIds.length === 0) return undefined;

  const affectedShots = shots.data.shots.filter(shot => affectedShotIds.includes(shot.id));
  if (affectedShots.length !== affectedShotIds.length) return undefined;

  const skill = await getPlanningSkill('video_prompt_writing', input.projectId);
  const payload = {
    scene: input.scene,
    rawContent: input.rawScene.content,
    shots: { ...shots.data, shots: affectedShots },
    currentPromptBundles: prompts.data.bundles.filter(bundle => affectedShotIds.includes(bundle.plannedShotId)),
    timelineIssues: review.issues.filter(issue => affectedShotIds.includes(issue.plannedShotId || '')),
    timelineRequirements: affectedShots.map(shot => ({
      plannedShotId: shot.id,
      requiredStart: 0,
      requiredEnd: shot.duration,
      requiredFormat: `0s-${shot.duration}s`,
      recommendedRanges: buildDefaultTimelineRanges(shot.duration).map(formatTimelineRange),
    })),
    memory: input.memory.text,
  };
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'prompt-bundle',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash: await canonicalHash(payload),
    parentArtifactIds: [shots.meta.artifactId, prompts.meta.artifactId],
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });
  const replacements: PromptBundleSet['bundles'] = [];
  const rawResponses: string[] = [];
  const batches = splitShotsForPromptPlanning(affectedShots);

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    if (signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
    const batchShots = batches[batchIndex];
    const batchPayload = {
      ...payload,
      shots: { ...shots.data, shots: batchShots },
      currentPromptBundles: payload.currentPromptBundles.filter(bundle => batchShots.some(shot => shot.id === bundle.plannedShotId)),
      timelineIssues: payload.timelineIssues.filter(issue => batchShots.some(shot => shot.id === issue.plannedShotId)),
      timelineRequirements: payload.timelineRequirements.filter(requirement => batchShots.some(shot => shot.id === requirement.plannedShotId)),
      batch: { index: batchIndex + 1, total: batches.length },
    };
    const batchMeta = createArtifactMeta({
      ...meta,
      artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
      sourceHash: await canonicalHash(batchPayload),
    });
    const result = await callStructured<PromptBundleSet>({
      systemPrompt: `${skill.content}\n${VIDEO_PROMPT_QUALITY_INSTRUCTIONS}\n当前候选 videoPromptZh/videoPrompt 未通过时间线质量检查。仅为本批指定镜头重写完整 PromptBundle；timelineRequirements 是逐镜不可变约束：每个镜头的 promptSections.actionTimeline、videoPromptZh 和 videoPrompt 都必须从 requiredStart 连续覆盖到 requiredEnd，最后一个时间段必须精确结束于 requiredEnd。超过 12 秒的镜头必须按 recommendedRanges 或等价的连续动作阶段拆分，不能只保留一个总段。使用 requiredFormat 的简明格式（需要多段时确保相邻段首尾相接），并修正 timelineIssues 指出的缺陷。不要更改未请求镜头，也不要省略任何 PromptBundle 字段。Return an ArtifactEnvelope with data matching prompt-bundle.`,
      userPrompt: JSON.stringify({ meta: batchMeta, payload: batchPayload }),
      schema: PromptBundleSetSchema,
      metadata: batchMeta,
      options: { maxTokens: 10000 },
      signal,
    });
    assertPromptBundleCoverage(batchShots.map(shot => shot.id), result.data.bundles, batchIndex + 1);
    replacements.push(...result.data.bundles);
    rawResponses.push(result.rawResponse);
  }

  const replacementByShotId = new Map(replacements.map(bundle => [bundle.plannedShotId, bundle]));
  return {
    meta,
    data: {
      bundles: prompts.data.bundles.map(bundle => replacementByShotId.get(bundle.plannedShotId) || bundle),
    },
    rawResponse: rawResponses.join('\n\n'),
  };
}
