import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { PromptLanguage } from '@/types/script';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import {
  PromptBundleSchema,
  PromptBundleSetSchema,
  assertNonEmptyPlanningItems,
  type ArtifactMeta,
  type PlannedShot,
  type PromptBundle,
  type PromptBundleSet,
  type QualityReview,
  type ShotPlan,
} from './contracts';
import type { PlanningSceneInput } from './types';
import { buildDefaultTimelineRanges, formatTimelineRange } from './timeline';
import { runWithConcurrency } from './profile';

const DEFAULT_MAX_SHOTS_PER_PROMPT_REQUEST = 5;

const IMAGE_PROMPT_REPAIR_ISSUE_CODES = new Set([
  'IMAGE_PROMPT_TOO_SHORT',
  'IMAGE_PROMPT_VAGUE',
  'IMAGE_PROMPT_LACKS_ELEMENTS',
  'IMAGE_PROMPT_NOT_STATIC',
]);

const TIMELINE_REPAIR_ISSUE_CODES = new Set([
  'VIDEO_PROMPT_TIMELINE_INVALID',
  'VIDEO_PROMPT_TIMELINE_INCOMPLETE',
  'VIDEO_PROMPT_TIMELINE_TOO_COARSE',
  'VIDEO_PROMPT_RENDERED_TIMELINE_INVALID',
  'VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE',
  'VIDEO_PROMPT_RENDERED_TIMELINE_TOO_COARSE',
]);

const END_FRAME_REPAIR_ISSUE_CODES = new Set([
  'END_FRAME_PROMPT_MISSING',
  'END_FRAME_PROMPT_TOO_SHORT',
  'END_FRAME_PROMPT_VAGUE',
  'END_FRAME_LACKS_ELEMENTS',
  'END_FRAME_NOT_STATIC',
]);

/**
 * 宽松版 PromptBundle schema：单语模式下允许省略非目标语言字段，随后由本地规范化补齐，
 * 避免模型多写 50% 无用双语 token，同时保持下游 PromptBundleSet 契约 100% 兼容。
 */
const FlexiblePromptBundleSchema = PromptBundleSchema.extend({
  imagePromptZh: z.string().optional(),
  imagePrompt: z.string().optional(),
  videoPromptZh: z.string().optional(),
  videoPrompt: z.string().optional(),
});

const FlexiblePromptBundleSetSchema = z.object({
  bundles: z.array(FlexiblePromptBundleSchema).min(1),
});

function normalizeLanguageBundles(
  rawBundles: z.infer<typeof FlexiblePromptBundleSchema>[],
  promptLanguage: PromptLanguage,
): PromptBundle[] {
  return rawBundles.map(bundle => {
    const zhImg = (bundle.imagePromptZh || '').trim();
    const enImg = (bundle.imagePrompt || '').trim();
    const zhVid = (bundle.videoPromptZh || '').trim();
    const enVid = (bundle.videoPrompt || '').trim();
    const zhEnd = (bundle.endFramePromptZh || '').trim();
    const enEnd = (bundle.endFramePrompt || '').trim();

    const imagePromptZh = zhImg || enImg || '（未生成中文首帧提示词）';
    const imagePrompt = enImg || zhImg || '(image prompt omitted in zh-only mode)';
    const videoPromptZh = zhVid || enVid || '（未生成中文视频提示词）';
    const videoPrompt = enVid || zhVid || '(video prompt omitted in zh-only mode)';

    const hasEnd = Boolean(zhEnd || enEnd);
    const endFramePromptZh = hasEnd ? (zhEnd || enEnd) : undefined;
    const endFramePrompt = hasEnd ? (enEnd || zhEnd) : undefined;

    if (promptLanguage === 'zh' && !zhImg) {
      return { ...bundle, imagePromptZh, imagePrompt: enImg || imagePromptZh, videoPromptZh, videoPrompt: enVid || videoPromptZh, endFramePromptZh, endFramePrompt };
    }
    return {
      ...bundle,
      imagePromptZh,
      imagePrompt,
      videoPromptZh,
      videoPrompt,
      ...(endFramePromptZh ? { endFramePromptZh } : {}),
      ...(endFramePrompt ? { endFramePrompt } : {}),
    };
  });
}

function buildLanguageContractInstruction(promptLanguage: PromptLanguage): string {
  if (promptLanguage === 'zh') {
    return [
      '本次输出语言模式为【仅中文 (zh)】：只需详写 imagePromptZh、videoPromptZh（以及 needsEndFrame=true 时的 endFramePromptZh），可以省略英文 imagePrompt / videoPrompt / endFramePrompt 字段以大幅提速。',
      '返回纯 JSON 对象：{"bundles":[{"plannedShotId":"string","imagePromptZh":"string","videoPromptZh":"string","endFramePromptZh":"string(仅needsEndFrame=true时输出)","promptSections":{"actionTimeline":[{"range":"0s-Xs","action":"string"}],"characterPerformance":"string","objectChanges":"string","camera":"string","audio":"string"},"promptQuality":{"dynamicVerbCount":number,"hasCameraMotion":boolean,"hasStateTransition":boolean,"hasAudio":boolean}}]}',
    ].join('\n');
  }
  if (promptLanguage === 'en') {
    return [
      '本次输出语言模式为【仅英文 (en)】：只需详写 imagePrompt、videoPrompt（以及 needsEndFrame=true 时的 endFramePrompt），可以省略中文 *Zh 字段以大幅提速。',
      '返回纯 JSON 对象：{"bundles":[{"plannedShotId":"string","imagePrompt":"string","videoPrompt":"string","endFramePrompt":"string(仅needsEndFrame=true时输出)","promptSections":{"actionTimeline":[{"range":"0s-Xs","action":"string"}],"characterPerformance":"string","objectChanges":"string","camera":"string","audio":"string"},"promptQuality":{"dynamicVerbCount":number,"hasCameraMotion":boolean,"hasStateTransition":boolean,"hasAudio":boolean}}]}',
    ].join('\n');
  }
  return [
    '本次输出语言模式为【中英双语 (zh+en)】：中英字段须同等完整。',
    '返回纯 JSON 对象：{"bundles":[{"plannedShotId":"string","imagePromptZh":"string","imagePrompt":"string","videoPromptZh":"string","videoPrompt":"string","endFramePromptZh":"string(仅needsEndFrame=true时输出)","endFramePrompt":"string(仅needsEndFrame=true时输出)","promptSections":{"actionTimeline":[{"range":"0s-Xs","action":"string"}],"characterPerformance":"string","objectChanges":"string","camera":"string","audio":"string"},"promptQuality":{"dynamicVerbCount":number,"hasCameraMotion":boolean,"hasStateTransition":boolean,"hasAudio":boolean}}]}',
  ].join('\n');
}

function buildRepairFocus(payload: { timelineIssues?: unknown[]; imagePromptIssues?: unknown[]; endFrameIssues?: unknown[] }): string {
  const hasTimeline = (payload.timelineIssues?.length ?? 0) > 0;
  const hasImage = (payload.imagePromptIssues?.length ?? 0) > 0;
  const hasEndFrame = (payload.endFrameIssues?.length ?? 0) > 0;
  const parts: string[] = [];
  if (hasTimeline) {
    parts.push('按 timelineRequirements 修正动作时间线，确保从 requiredStart 连续覆盖到 requiredEnd。');
  }
  if (hasImage) {
    parts.push('按 imagePromptIssues 补全首帧提示词，遵循已加载的 image_prompt_writing 技能规范。');
  }
  if (hasEndFrame) {
    parts.push('按 endFrameIssues 补全或修正尾帧提示词（needsEndFrame 为 false 时删除尾帧字段）。');
  }
  return parts.join('\n');
}

export interface PromptPlanningOptions {
  batchSize?: number;
  concurrency?: number;
  promptLanguage?: PromptLanguage;
  directorNote?: string;
  directMode?: boolean;
}

export interface PromptRepairOptions {
  repairOnlyErrors?: boolean;
  batchSize?: number;
  concurrency?: number;
  promptLanguage?: PromptLanguage;
  directorNote?: string;
  directMode?: boolean;
}

export interface PromptPlanningResult {
  meta: ArtifactMeta;
  data: PromptBundleSet;
  rawResponse: string;
}

export function splitShotsForPromptPlanning<T>(shots: T[], maxShots = DEFAULT_MAX_SHOTS_PER_PROMPT_REQUEST): T[][] {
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

function compactSceneForPrompt(scene: PlanningSceneInput['scene']): Record<string, unknown> {
  return {
    id: scene.id,
    name: scene.name,
    location: scene.location,
    time: scene.time,
    atmosphere: scene.atmosphere,
    architectureStyle: scene.architectureStyle,
    lightingDesign: scene.lightingDesign,
    colorPalette: scene.colorPalette,
    keyProps: scene.keyProps,
    spatialLayout: scene.spatialLayout,
    eraDetails: scene.eraDetails,
  };
}

export async function planScenePrompts(
  input: PlanningSceneInput,
  shots: { meta: { artifactId: string }; data: ShotPlan },
  runId: string,
  taskId: string,
  signal?: AbortSignal,
  options?: PromptPlanningOptions,
): Promise<PromptPlanningResult> {
  assertNonEmptyPlanningItems(shots.data.shots, 'SHOT_PLAN_EMPTY');
  const promptLanguage: PromptLanguage = options?.promptLanguage || 'zh+en';
  const batchSize = options?.batchSize ?? (promptLanguage === 'zh+en' ? 4 : 6);
  const concurrency = options?.concurrency ?? 3;
  const directMode = options?.directMode !== false;

  const [skill, imageSkill] = await Promise.all([
    getPlanningSkill('video_prompt_writing', input.projectId),
    getPlanningSkill('image_prompt_writing', input.projectId),
  ]);
  const skillContent = `${imageSkill.content}\n\n${skill.content}`;
  const skillRefs = [
    { id: skill.id, version: skill.version, contentHash: skill.contentHash },
    { id: imageSkill.id, version: imageSkill.version, contentHash: imageSkill.contentHash },
  ];

  const compactScene = compactSceneForPrompt(input.scene);
  const payload = {
    scene: compactScene,
    rawContent: input.rawScene.content,
    shots: shots.data,
    promptLanguage,
    memory: input.memory.text,
  };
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
    skillRefs,
  });

  const promptBatches = splitShotsForPromptPlanning(shots.data.shots, batchSize);
  const languageInstruction = buildLanguageContractInstruction(promptLanguage);
  const directorSection = options?.directorNote
    ? `\n=== 本次导演特别指令（最高优先级）===\n${options.directorNote}\n`
    : '';

  // Run prompt batches for the same scene concurrently while preserving shot order!
  const batchResults = await runWithConcurrency(
    promptBatches,
    concurrency,
    async (batchShots, batchIndex) => {
      const batchPayload = {
        scene: compactScene,
        rawContent: input.rawScene.content,
        shots: batchShots,
        promptLanguage,
        memory: input.memory.text,
        batch: { index: batchIndex + 1, total: promptBatches.length },
      };
      const batchMeta = createArtifactMeta({
        ...meta,
        artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
        sourceHash: await canonicalHash(batchPayload),
      });

      const result = await callStructured({
        systemPrompt: [
          skillContent,
          directorSection,
          `单镜超过 12 秒时请按动作阶段拆为连续时间段（如 ${formatTimelineRange(buildDefaultTimelineRanges(15)[0])} 等）。`,
          languageInstruction,
          `本次处理第 ${batchIndex + 1}/${promptBatches.length} 批，共 ${batchShots.length} 个镜头，必须为每个镜头输出对应 plannedShotId 的 PromptBundle。`,
          directMode ? '不要包裹 meta/status/data，直接返回 {"bundles":[...]} JSON 对象。' : 'Return an ArtifactEnvelope with data matching prompt-bundle.',
        ].filter(Boolean).join('\n\n'),
        userPrompt: directMode
          ? JSON.stringify(batchPayload)
          : JSON.stringify({ meta: batchMeta, payload: batchPayload }),
        schema: directMode ? FlexiblePromptBundleSetSchema : PromptBundleSetSchema,
        metadata: batchMeta,
        envelopeMode: directMode ? 'direct' : 'envelope',
        options: { maxTokens: 10000 },
        signal,
      });

      const normalized = normalizeLanguageBundles(result.data.bundles, promptLanguage);
      assertNonEmptyPlanningItems(normalized, `PROMPT_BUNDLE_EMPTY: 第${batchIndex + 1}批`);
      assertPromptBundleCoverage(batchShots.map(shot => shot.id), normalized, batchIndex + 1);
      return { bundles: normalized, rawResponse: result.rawResponse };
    },
    signal,
  );

  const bundles = batchResults.flatMap(item => item.bundles);
  const rawResponses = batchResults.map(item => item.rawResponse);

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
  options?: PromptRepairOptions,
): Promise<PromptPlanningResult | undefined> {
  const isTimelineIssue = (code: string) => TIMELINE_REPAIR_ISSUE_CODES.has(code);
  const isImageIssue = (code: string) => IMAGE_PROMPT_REPAIR_ISSUE_CODES.has(code);
  const isEndFrameIssue = (code: string) => END_FRAME_REPAIR_ISSUE_CODES.has(code);
  const repairOnlyErrors = options?.repairOnlyErrors ?? false;
  const promptLanguage: PromptLanguage = options?.promptLanguage || 'zh+en';
  const batchSize = options?.batchSize ?? 4;
  const concurrency = options?.concurrency ?? 3;
  const directMode = options?.directMode !== false;

  const affectedIssues = review.issues.filter(issue =>
    (isTimelineIssue(issue.code) || isImageIssue(issue.code) || isEndFrameIssue(issue.code))
    && (!repairOnlyErrors || issue.severity === 'error')
    && typeof issue.plannedShotId === 'string');
  const affectedShotIds = [...new Set(affectedIssues.map(issue => issue.plannedShotId!))];
  if (affectedShotIds.length === 0) return undefined;

  const affectedShots = shots.data.shots.filter(shot => affectedShotIds.includes(shot.id));
  if (affectedShots.length !== affectedShotIds.length) return undefined;

  const [skill, imageSkill] = await Promise.all([
    getPlanningSkill('video_prompt_writing', input.projectId),
    getPlanningSkill('image_prompt_writing', input.projectId),
  ]);
  const skillContent = `${imageSkill.content}\n\n${skill.content}`;
  const skillRefs = [
    { id: skill.id, version: skill.version, contentHash: skill.contentHash },
    { id: imageSkill.id, version: imageSkill.version, contentHash: imageSkill.contentHash },
  ];
  const compactScene = compactSceneForPrompt(input.scene);
  const payload = {
    scene: compactScene,
    rawContent: input.rawScene.content,
    shots: { ...shots.data, shots: affectedShots },
    currentPromptBundles: prompts.data.bundles.filter(bundle => affectedShotIds.includes(bundle.plannedShotId)),
    timelineIssues: affectedIssues.filter(issue => isTimelineIssue(issue.code)),
    imagePromptIssues: affectedIssues.filter(issue => isImageIssue(issue.code)),
    endFrameIssues: affectedIssues.filter(issue => isEndFrameIssue(issue.code)),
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
    skillRefs,
  });

  const batches = splitShotsForPromptPlanning(affectedShots, batchSize);
  const languageInstruction = buildLanguageContractInstruction(promptLanguage);

  const batchResults = await runWithConcurrency(
    batches,
    concurrency,
    async (batchShots, batchIndex) => {
      const batchPayload = {
        scene: compactScene,
        shots: batchShots,
        currentPromptBundles: payload.currentPromptBundles.filter(bundle => batchShots.some(shot => shot.id === bundle.plannedShotId)),
        timelineIssues: payload.timelineIssues.filter(issue => batchShots.some(shot => shot.id === issue.plannedShotId)),
        imagePromptIssues: payload.imagePromptIssues.filter(issue => batchShots.some(shot => shot.id === issue.plannedShotId)),
        endFrameIssues: payload.endFrameIssues.filter(issue => batchShots.some(shot => shot.id === issue.plannedShotId)),
        timelineRequirements: payload.timelineRequirements.filter(requirement => batchShots.some(shot => shot.id === requirement.plannedShotId)),
        batch: { index: batchIndex + 1, total: batches.length },
      };
      const batchMeta = createArtifactMeta({
        ...meta,
        artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
        sourceHash: await canonicalHash(batchPayload),
      });
      const result = await callStructured({
        systemPrompt: [
          skillContent,
          buildRepairFocus(batchPayload),
          languageInstruction,
          '当前候选提示词未通过质量检查。仅为本批指定镜头重写完整 PromptBundle，不要更改未请求镜头。',
          directMode ? '直接返回 {"bundles":[...]} 纯 JSON 对象。' : 'Return an ArtifactEnvelope with data matching prompt-bundle.',
        ].filter(Boolean).join('\n\n'),
        userPrompt: directMode
          ? JSON.stringify(batchPayload)
          : JSON.stringify({ meta: batchMeta, payload: batchPayload }),
        schema: directMode ? FlexiblePromptBundleSetSchema : PromptBundleSetSchema,
        metadata: batchMeta,
        envelopeMode: directMode ? 'direct' : 'envelope',
        options: { maxTokens: 10000 },
        signal,
      });
      const normalized = normalizeLanguageBundles(result.data.bundles, promptLanguage);
      assertPromptBundleCoverage(batchShots.map(shot => shot.id), normalized, batchIndex + 1);
      return { bundles: normalized, rawResponse: result.rawResponse };
    },
    signal,
  );

  const replacements = batchResults.flatMap(item => item.bundles);
  const rawResponses = batchResults.map(item => item.rawResponse);
  const replacementByShotId = new Map(replacements.map(bundle => [bundle.plannedShotId, bundle]));
  return {
    meta,
    data: {
      bundles: prompts.data.bundles.map(bundle => replacementByShotId.get(bundle.plannedShotId) || bundle),
    },
    rawResponse: rawResponses.join('\n\n'),
  };
}

/**
 * Targeted single-shot prompt rewrite with user director instruction (takes ~5-10 seconds).
 */
export async function rewriteSingleShotPrompt(input: {
  context: PlanningSceneInput;
  shot: PlannedShot;
  currentBundle?: PromptBundle;
  instruction: string;
  promptLanguage?: PromptLanguage;
  runId: string;
  taskId: string;
  signal?: AbortSignal;
}): Promise<{ bundle: PromptBundle; rawResponse: string }> {
  const promptLanguage: PromptLanguage = input.promptLanguage || 'zh+en';
  const [skill, imageSkill] = await Promise.all([
    getPlanningSkill('video_prompt_writing', input.context.projectId),
    getPlanningSkill('image_prompt_writing', input.context.projectId),
  ]);

  const payload = {
    scene: compactSceneForPrompt(input.context.scene),
    shot: input.shot,
    currentBundle: input.currentBundle || null,
    userInstruction: input.instruction,
    timelineRequirement: {
      requiredStart: 0,
      requiredEnd: input.shot.duration,
      recommendedRanges: buildDefaultTimelineRanges(input.shot.duration).map(formatTimelineRange),
    },
  };
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'prompt-bundle',
    runId: input.runId,
    taskId: input.taskId,
    projectId: input.context.projectId,
    episodeIndex: input.context.episodeIndex,
    sceneId: input.context.scene.id,
    sourceHash: await canonicalHash(payload),
    parentArtifactIds: [],
    skillRefs: [
      { id: skill.id, version: skill.version, contentHash: skill.contentHash },
      { id: imageSkill.id, version: imageSkill.version, contentHash: imageSkill.contentHash },
    ],
  });

  const result = await callStructured({
    systemPrompt: [
      `${imageSkill.content}\n\n${skill.content}`,
      `=== 用户局部修改意见（必须严格执行）===\n${input.instruction}`,
      buildLanguageContractInstruction(promptLanguage),
      `只输出这 1 个镜头（plannedShotId 必须为 "${input.shot.id}"）的完整 PromptBundle。直接返回 {"bundles":[...]} 纯 JSON 对象。`,
    ].join('\n\n'),
    userPrompt: JSON.stringify(payload),
    schema: FlexiblePromptBundleSetSchema,
    metadata: meta,
    envelopeMode: 'direct',
    options: { maxTokens: 6000 },
    signal: input.signal,
  });

  const normalized = normalizeLanguageBundles(result.data.bundles, promptLanguage);
  assertPromptBundleCoverage([input.shot.id], normalized, 1);
  return { bundle: normalized[0], rawResponse: result.rawResponse };
}
