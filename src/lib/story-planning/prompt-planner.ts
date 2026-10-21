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

/**
 * 首帧（imagePrompt）侧的硬性要求。
 * 同样的内容写在 image_prompt_writing 技能与 prompt-bundle 字段契约里：技能负责"怎么写"，
 * 这里在每次调用时再钉一遍"必须写全"，避免长上下文里被稀释成一句氛围描述。
 */
const IMAGE_PROMPT_QUALITY_INSTRUCTIONS = `
imagePromptZh 与 imagePrompt 是静态首帧的成片指令（交给文生图/图生图模型），不是视频提示词。每一条都必须写全七类要素：① 景别与机位（与同镜 shotSize/cameraAngle/cameraPosition 一致）② 主体定格（可见外观锚定 + 该瞬间姿态与表情）③ 光线（方向 + 硬柔质感 + 光源 + 明暗对比）④ 构图与景深（前中后景层次、主体位置、虚实与焦点）⑤ 环境与道具（材质、年代痕迹、关键道具位置）⑥ 色彩与影调（主色调、冷暖、色相倾向）⑦ 风格锚定（写清具有什么视觉特征）。
首帧只写一个瞬间，不得写动作过程。中文与英文必须在七类要素上同等完整。禁止用"电影感""大片感""高清""8K""专业摄影""杰作""best quality"等空泛词替代具体画面描述。`;
const VIDEO_PROMPT_QUALITY_INSTRUCTIONS = `
每个视频提示词都必须是单一连续镜头内的同一动作，不能新增剧情、切镜或未提供的场景事实。图片转视频时，重点描述镜头移动、主体动画和环境/道具变化，不要重复堆砌首帧已有的静态外观。
videoPromptZh 和 videoPrompt 必须直接写出从 0 秒连续覆盖到镜头结束的时间线。由你根据动作复杂度决定使用一个持续时间段还是多个自然演进阶段；长镜头绝不能为了凑段数机械均分。多个阶段必须是同一动作的自然发展，不能跳切、换地点或新增剧情。
超过 12 秒的镜头必须按动作阶段拆分为至少 ${formatTimelineRange(buildDefaultTimelineRanges(15)[0])} 等多个连续时间段；15 秒镜头使用四段节奏（0-3s、3-8s、8-13s、13-15s）或等价的连续阶段。每个阶段都要写清动作变化，不能只返回一个覆盖全程的总段。
直接交付的 videoPromptZh 和 videoPrompt 都必须清楚写入与镜头相称的可见动态（人物、道具/环境、镜头/焦点按创作需要选择）和声音设计；不存在人物或可辨识声音时，要明确写“无人”或“无可辨识声音”。promptSections 仅用于说明，不能替代成片提示词。音频需要与画面节奏匹配。
promptQuality 只能如实汇总上面的内容，不能替代实际提示词。`;

/**
 * 尾帧（endFramePrompt）侧的硬性要求。
 * 历史缺陷：整条链路只有首帧有写作规则与质检维度，尾帧既没规则也没检查，
 * 于是尾帧常常退化成"首帧的同义改写"或"过程里的任意截帧"——
 * 而下游视频模型的首尾帧模式正是把这张图当作尾帧输入。
 */
const END_FRAME_QUALITY_INSTRUCTIONS = `
endFramePromptZh 与 endFramePrompt 是静态尾帧的成片指令（交给文生图/图生图模型），不是视频提示词。
只在该镜头 needsEndFrame 为 true 时输出这两个字段；needsEndFrame 为 false 时必须省略，不要顺手写一条。
写尾帧时必须满足：① 与同镜 endState 一致 —— endState 描述的就是尾帧该呈现的那一刻；② 与首帧同等标准写全七类要素（景别与机位、主体定格、光线、构图与景深、环境与道具、色彩与影调、风格锚定），中英双语同等完整；③ 与首帧保持连续性：同一角色的可见外观、同一场景的空间结构与道具、光线方向与色温都不得漂移；④ 只写动作结束那一刻的定格，不得出现“逐渐/然后/走向”这类过程性措辞。
尾帧不得写成首帧的同义改写，也不得描述本镜之后才发生的动作。`;

/** 需要走修复通道的首帧问题码（与 quality-reviewer 中的定义保持一致） */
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

/**
 * 需要走修复通道的尾帧问题码。
 * 不含 END_FRAME_STATE_MISMATCH 与 END_FRAME_PROMPT_UNEXPECTED：
 * 前者是自由文本上的保守启发式（误判不值得多花一次模型调用），
 * 后者只需要"省略字段"，不需要重写。
 */
const END_FRAME_REPAIR_ISSUE_CODES = new Set([
  'END_FRAME_PROMPT_MISSING',
  'END_FRAME_PROMPT_TOO_SHORT',
  'END_FRAME_PROMPT_VAGUE',
  'END_FRAME_LACKS_ELEMENTS',
  'END_FRAME_NOT_STATIC',
]);

/**
 * 修复指令按本批真正命中的问题类型拼装：
 * 只报时间线问题时不要顺带重写首帧，反之亦然 —— 避免把已合格的内容改坏。
 */
function buildRepairFocus(payload: { timelineIssues?: unknown[]; imagePromptIssues?: unknown[]; endFrameIssues?: unknown[] }): string {
  const hasTimeline = (payload.timelineIssues?.length ?? 0) > 0;
  const hasImage = (payload.imagePromptIssues?.length ?? 0) > 0;
  const hasEndFrame = (payload.endFrameIssues?.length ?? 0) > 0;
  const parts: string[] = [];
  if (hasTimeline) {
    parts.push(
      'timelineRequirements 是逐镜不可变约束：每个镜头的 promptSections.actionTimeline、videoPromptZh 和 videoPrompt 都必须从 requiredStart 连续覆盖到 requiredEnd，最后一个时间段必须精确结束于 requiredEnd。超过 12 秒的镜头必须按 recommendedRanges 或等价的连续动作阶段拆分，不能只保留一个总段。使用 requiredFormat 的简明格式（需要多段时确保相邻段首尾相接），并修正 timelineIssues 指出的缺陷。',
    );
  }
  if (hasImage) {
    parts.push(
      'imagePromptIssues 指出的 imagePromptZh/imagePrompt 缺陷必须重写：补全七类要素（景别与机位、主体定格、光线、构图与景深、环境与道具、色彩与影调、风格锚定），删掉"电影感/高清/专业摄影"等空泛词与动作推进措辞，并保证中英双语同等完整。首帧只描述一个瞬间。',
    );
  }
  if (hasEndFrame) {
    parts.push(
      'endFrameIssues 指出的 endFramePromptZh/endFramePrompt 缺陷必须重写：尾帧写的是同镜 endState 那一刻的定格（不是首帧的同义改写，也不是过程里的任意截帧），同样要写全七类要素、中英双语同等完整，并与首帧保持同一角色外观、同一场景道具、同一光线方向与色温；不得出现动作推进措辞。若某镜 needsEndFrame 为 false，则删除它的尾帧字段，不要补写。',
    );
  }
  return parts.join('');
}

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
  const [skill, imageSkill] = await Promise.all([
    getPlanningSkill('video_prompt_writing', input.projectId),
    getPlanningSkill('image_prompt_writing', input.projectId),
  ]);
  const skillContent = `${skill.content}\n${imageSkill.content}`;
  const skillRefs = [
    { id: skill.id, version: skill.version, contentHash: skill.contentHash },
    { id: imageSkill.id, version: imageSkill.version, contentHash: imageSkill.contentHash },
  ];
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
    skillRefs,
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
      systemPrompt: `${skillContent}\n${IMAGE_PROMPT_QUALITY_INSTRUCTIONS}\n${VIDEO_PROMPT_QUALITY_INSTRUCTIONS}\n${END_FRAME_QUALITY_INSTRUCTIONS}\n本次只处理当前批次的镜头；每批最多 2 个镜头。Return an ArtifactEnvelope with data matching prompt-bundle.`,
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
  const isTimelineIssue = (code: string) => TIMELINE_REPAIR_ISSUE_CODES.has(code);
  const isImageIssue = (code: string) => IMAGE_PROMPT_REPAIR_ISSUE_CODES.has(code);
  const isEndFrameIssue = (code: string) => END_FRAME_REPAIR_ISSUE_CODES.has(code);
  // 按**问题码**触发而不是按严重度：这些规则已降级为 warning（自由文本上的正则不该阻断），
  // 但仍需要走修复通道把提示词补全，否则降级就等于放弃改进。
  const affectedIssues = review.issues.filter(issue =>
    (isTimelineIssue(issue.code) || isImageIssue(issue.code) || isEndFrameIssue(issue.code))
    && typeof issue.plannedShotId === 'string');
  const affectedShotIds = [...new Set(affectedIssues.map(issue => issue.plannedShotId!))];
  if (affectedShotIds.length === 0) return undefined;

  const affectedShots = shots.data.shots.filter(shot => affectedShotIds.includes(shot.id));
  if (affectedShots.length !== affectedShotIds.length) return undefined;

  const [skill, imageSkill] = await Promise.all([
    getPlanningSkill('video_prompt_writing', input.projectId),
    getPlanningSkill('image_prompt_writing', input.projectId),
  ]);
  const skillContent = `${skill.content}\n${imageSkill.content}`;
  const skillRefs = [
    { id: skill.id, version: skill.version, contentHash: skill.contentHash },
    { id: imageSkill.id, version: imageSkill.version, contentHash: imageSkill.contentHash },
  ];
  const payload = {
    scene: input.scene,
    rawContent: input.rawScene.content,
    shots: { ...shots.data, shots: affectedShots },
    currentPromptBundles: prompts.data.bundles.filter(bundle => affectedShotIds.includes(bundle.plannedShotId)),
    timelineIssues: review.issues.filter(issue => affectedShotIds.includes(issue.plannedShotId || '') && isTimelineIssue(issue.code)),
    imagePromptIssues: review.issues.filter(issue => affectedShotIds.includes(issue.plannedShotId || '') && isImageIssue(issue.code)),
    endFrameIssues: review.issues.filter(issue => affectedShotIds.includes(issue.plannedShotId || '') && isEndFrameIssue(issue.code)),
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
    const result = await callStructured<PromptBundleSet>({
      systemPrompt: `${skillContent}\n${IMAGE_PROMPT_QUALITY_INSTRUCTIONS}\n${VIDEO_PROMPT_QUALITY_INSTRUCTIONS}\n${END_FRAME_QUALITY_INSTRUCTIONS}\n${buildRepairFocus(batchPayload)}\n当前候选提示词未通过质量检查。仅为本批指定镜头重写完整 PromptBundle。不要更改未请求镜头，也不要省略任何 PromptBundle 字段。Return an ArtifactEnvelope with data matching prompt-bundle.`,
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
