// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Resilient detailed storyboard generation — 有弹性的详细分镜生成管线。
 *
 * 结构（design 2026-08-14-resilient-detailed-storyboard-design.md §6）：
 * 1. 每集先生成紧凑蓝图（StoryboardPlan），确定镜头边界与叙事意图；
 * 2. 按模型输出上限推导的批次大小，连续分批展开计划镜头，携带紧凑连续性状态；
 * 3. 遇到空正文的 finish_reason:length（AIOutputTruncatedError）时走恢复阶梯：
 *    关推理 → 拆批 → 单镜头紧凑重试；不盲目重发相同请求；
 * 4. 全部展开后做一次连续性审查，只重展开被点名的问题镜头；
 * 5. 审查失败只降级为 review_warning，不丢弃已通过校验的分镜。
 */

import { getModelLimits } from "@/lib/ai/model-registry";
import { cleanJsonString, safeParseJson } from "@/lib/utils/json-cleaner";
import type { ScriptData, ScriptScene, Shot } from "@/types/script";
import {
  StoryboardGenerationError,
  isAIOutputTruncatedError,
  type ContinuityIssue,
  type ContinuityState,
  type ExpandedStoryboardShot,
  type PlannedShot,
  type StoryboardGenerationProgress,
  type StoryboardGenerationStage,
  type StoryboardPlan,
} from "./storyboard-contracts";
import {
  buildCompactShotExpansionPrompt,
  buildContinuityReviewPrompt,
  buildShotExpansionPrompt,
  buildStoryboardPlanPrompt,
  getStoryboardBatchSize,
  type ShotExpansionPromptInput,
} from "./storyboard-prompts";
import { validateAIGeneratedShots } from "./shot-generation-validator";
import { callChatAPI } from "./script-parser";

// ==================== 请求抽象 ====================

export interface StoryboardRequestOptions {
  temperature?: number;
  maxTokens?: number;
  disableThinking?: boolean;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
  requestLabel?: string;
}

/** 可注入的请求函数：生产环境包装 callChatAPI，测试环境使用假实现。 */
export type StoryboardRequestFn = (
  system: string,
  user: string,
  options: StoryboardRequestOptions,
) => Promise<string>;

export interface DetailedStoryboardOptions {
  apiKey: string;
  provider: string;
  baseUrl: string;
  model: string;
  language?: string;
  targetDuration?: string;
  styleId?: string;
  characterDescriptions?: Record<string, string>;
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** 依赖注入：默认包装 callChatAPI。 */
  request?: StoryboardRequestFn;
}

export interface DetailedStoryboardCallbacks {
  /** 每批通过校验的详细镜头按故事顺序流式回调。 */
  onShotsGenerated?: (shots: Shot[]) => void;
  /** 阶段化进度事件。 */
  onProgress?: (progress: StoryboardGenerationProgress) => void;
}

function defaultStoryboardRequest(options: DetailedStoryboardOptions): StoryboardRequestFn {
  return (system, user, requestOptions) =>
    callChatAPI(system, user, {
      apiKey: options.apiKey,
      provider: options.provider,
      baseUrl: options.baseUrl,
      model: options.model,
      language: options.language,
      temperature: requestOptions.temperature ?? options.temperature ?? 0.7,
      maxTokens: requestOptions.maxTokens,
      disableThinking: requestOptions.disableThinking,
      reasoningEffort: requestOptions.reasoningEffort,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      requestLabel: requestOptions.requestLabel,
    });
}

// ==================== 内部上下文 ====================

interface EpisodeAnchor {
  id: string;
  index: number;
  title?: string;
  description?: string;
  sceneIds: string[];
}

interface ExpansionContext {
  scriptData: ScriptData;
  episode: EpisodeAnchor;
  episodeScenes: ScriptScene[];
  plan: StoryboardPlan;
  options: DetailedStoryboardOptions;
  request: StoryboardRequestFn;
  language: string;
  callbacks: DetailedStoryboardCallbacks;
  outputMaxTokens: number;
  progress: (stage: StoryboardGenerationStage, plannedShotIds: string[], message: string) => void;
}

// ==================== 入口 ====================

/**
 * 生成完整的详细分镜列表（跨集）。
 *
 * 按 scriptData.episodes 逐集执行「蓝图 → 分批展开 → 连续性审查」；
 * 没有显式分集时把全部场景当作单集处理。返回按故事顺序排列的 Shot[]。
 */
export async function generateDetailedStoryboard(
  scriptData: ScriptData,
  options: DetailedStoryboardOptions,
  callbacks: DetailedStoryboardCallbacks = {},
): Promise<Shot[]> {
  if (!scriptData.scenes || scriptData.scenes.length === 0) return [];

  const episodes: EpisodeAnchor[] = scriptData.episodes && scriptData.episodes.length > 0
    ? scriptData.episodes.map((episode) => ({
        id: episode.id,
        index: episode.index,
        title: episode.title,
        description: episode.description,
        sceneIds: episode.sceneIds || [],
      }))
    : [{
        id: 'ep_1',
        index: 1,
        title: scriptData.title || '第1集',
        description: scriptData.logline,
        sceneIds: scriptData.scenes.map((scene) => scene.id),
      }];

  const request = options.request ?? defaultStoryboardRequest(options);
  const allShots: Shot[] = [];

  for (const episode of episodes) {
    const episodeScenes = scriptData.scenes.filter((scene) => episode.sceneIds.includes(scene.id));
    if (episodeScenes.length === 0) continue;
    const episodeShots = await generateEpisodeStoryboard(scriptData, episode, episodeScenes, options, callbacks, request);
    allShots.push(...episodeShots);
  }

  return allShots;
}

async function generateEpisodeStoryboard(
  scriptData: ScriptData,
  episode: EpisodeAnchor,
  episodeScenes: ScriptScene[],
  options: DetailedStoryboardOptions,
  callbacks: DetailedStoryboardCallbacks,
  request: StoryboardRequestFn,
): Promise<Shot[]> {
  const language = options.language || scriptData.language || '中文';
  const outputMaxTokens = getModelLimits(options.model).maxOutput;

  const progress = (stage: StoryboardGenerationStage, plannedShotIds: string[], message: string): void => {
    callbacks.onProgress?.({ stage, plannedShotIds, message });
    if (stage === 'expand' || stage === 'repair') {
      console.log(`[storyboard-${stage}] ${message}`);
    }
  };

  let plan: StoryboardPlan;
  try {
    progress('plan', [], `第 ${episode.index} 集：生成分镜规划蓝图...`);
    const planPrompt = buildStoryboardPlanPrompt({
      scriptData,
      episode,
      episodeScenes,
      language,
      targetDuration: options.targetDuration,
      styleId: options.styleId,
    });
    const planText = await request(planPrompt.system, planPrompt.user, {
      temperature: 0.3,
      maxTokens: Math.min(4096, outputMaxTokens),
      disableThinking: true,
      requestLabel: 'storyboard-plan',
    });
    plan = parseStoryboardPlan(planText, episode.id, episodeScenes.map((scene) => scene.id));
    progress('plan', [], `第 ${episode.index} 集：规划完成，共 ${plan.plannedShots.length} 个计划镜头`);
  } catch (error) {
    throw wrapGenerationError('plan', episode.id, [], error, `第 ${episode.index} 集分镜规划失败`);
  }

  const ctx: ExpansionContext = {
    scriptData,
    episode,
    episodeScenes,
    plan,
    options,
    request,
    language,
    callbacks,
    outputMaxTokens,
    progress,
  };

  const batchSize = getStoryboardBatchSize(outputMaxTokens);
  let state = cloneContinuityState(plan.initialState);
  let expanded: ExpandedStoryboardShot[] = [];

  try {
    for (let index = 0; index < plan.plannedShots.length; index += batchSize) {
      const batch = plan.plannedShots.slice(index, index + batchSize);
      const nextShot = plan.plannedShots[index + batchSize] ?? null;
      const range = `${index + 1}-${Math.min(index + batch.length, plan.plannedShots.length)}`;
      progress('expand', batch.map((shot) => shot.id), `第 ${episode.index} 集：展开镜头 ${range}/${plan.plannedShots.length}...`);

      const { items: batchExpanded, usedMinimal } = await expandBatchWithRecovery(ctx, batch, state, nextShot, {
        reasoningDisabled: false,
        compact: false,
        minimal: false,
      });

      // 边界校验：整批必须通过 4-15 秒详细校验后才流式交付。
      // 用过最小字段兜底的批次放宽两版视频提示词校验（最小模式本就不要求该字段）。
      const validation = validateAIGeneratedShots(
        batchExpanded.map((item) => item.shot),
        usedMinimal
          ? { requireVisualDescription: true }
          : { requireVisualDescription: true, requireVideoPromptVersions: true },
      );
      if (!validation.valid) {
        throw new Error(`镜头 ${range} 展开未通过校验：${validation.errors.join('；')}`);
      }

      for (const item of batchExpanded) {
        state = applyShotEndState(state, item);
        expanded.push(item);
      }
      callbacks.onShotsGenerated?.(batchExpanded.map((item) => item.shot));
    }
  } catch (error) {
    const failedIds = expanded.length > 0
      ? plan.plannedShots.slice(expanded.length).map((shot) => shot.id)
      : plan.plannedShots.map((shot) => shot.id);
    throw wrapGenerationError('expand', episode.id, failedIds, error, `第 ${episode.index} 集分镜展开失败`);
  }

  // === 连续性审查 + 定向修复 ===
  try {
    const issues = await runContinuityReview(ctx, expanded);
    if (issues.length > 0) {
      const targetIds = [...new Set(issues.flatMap((issue) => issue.shotIds))];
      progress('repair', targetIds, `第 ${episode.index} 集：连续性审查发现 ${issues.length} 个问题，修复 ${targetIds.length} 个镜头...`);
      expanded = await repairIssues(ctx, expanded, issues, state);
      progress('repair', targetIds, `第 ${episode.index} 集：修复完成`);
    } else {
      progress('review', [], `第 ${episode.index} 集：连续性审查通过`);
    }
  } catch (error) {
    if (error instanceof StoryboardGenerationError) throw error;
    progress('review_warning', [], `第 ${episode.index} 集：连续性审查失败（不影响已生成分镜）：${error instanceof Error ? error.message : String(error)}`);
  }

  return expanded.map((item) => item.shot);
}

function wrapGenerationError(
  stage: string,
  episodeId: string,
  plannedShotIds: string[],
  error: unknown,
  prefix: string,
): Error {
  if (error instanceof StoryboardGenerationError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new StoryboardGenerationError(stage, episodeId, plannedShotIds, `${prefix}：${detail}`);
}

// ==================== 蓝图解析 ====================

function normalizeInitialState(
  raw: unknown,
  sceneIds: string[],
): ContinuityState {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<ContinuityState>;
  return {
    sceneId: String(source.sceneId || sceneIds[0] || ''),
    activeCharacters: Array.isArray(source.activeCharacters) ? source.activeCharacters.map((character) => ({ ...character })) : [],
    props: Array.isArray(source.props) ? source.props.map((prop) => ({ ...prop })) : [],
    environment: source.environment && typeof source.environment === 'object' ? { ...source.environment } : {},
    unresolvedInformation: Array.isArray(source.unresolvedInformation) ? source.unresolvedInformation.map(String) : [],
    completedBeatIds: Array.isArray(source.completedBeatIds) ? source.completedBeatIds.map(String) : [],
    previousShot: null,
  };
}

export function parseStoryboardPlan(response: string, episodeId: string, sceneIds: string[]): StoryboardPlan {
  const parsed = safeParseJson<Partial<StoryboardPlan>>(cleanJsonString(response), {});
  const plannedShots = Array.isArray(parsed.plannedShots) ? parsed.plannedShots : [];
  if (plannedShots.length === 0) {
    throw new Error('分镜规划返回了空的 plannedShots');
  }
  const ids = new Set<string>();
  for (const shot of plannedShots) {
    if (!shot.id || ids.has(shot.id)) {
      throw new Error(`分镜规划包含缺失或重复的 planned shot id：${shot.id || '(空)'}`);
    }
    ids.add(shot.id);
  }
  const beats = Array.isArray(parsed.beats) ? parsed.beats : [];
  const unknownBeatIds = plannedShots
    .filter((shot) => shot.beatId && !beats.some((beat) => beat.id === shot.beatId))
    .map((shot) => shot.id);
  if (unknownBeatIds.length > 0) {
    throw new Error(`分镜规划引用了未知 beatId：${unknownBeatIds.join(', ')}`);
  }
  const unknownSceneIds = plannedShots
    .filter((shot) => shot.sceneId && !sceneIds.includes(shot.sceneId))
    .map((shot) => shot.id);
  if (unknownSceneIds.length > 0) {
    throw new Error(`分镜规划引用了未知 sceneId：${unknownSceneIds.join(', ')}`);
  }
  return {
    episodeId: String(parsed.episodeId || episodeId),
    episodeIntent: String(parsed.episodeIntent || ''),
    initialState: normalizeInitialState(parsed.initialState, sceneIds),
    beats,
    plannedShots,
  };
}

// ==================== 展开（分批 + 恢复阶梯） ====================

interface RecoveryMode {
  reasoningDisabled: boolean;
  compact: boolean;
  minimal: boolean;
}

function cloneContinuityState(state: ContinuityState): ContinuityState {
  return {
    ...state,
    activeCharacters: state.activeCharacters.map((character) => ({ ...character })),
    props: state.props.map((prop) => ({ ...prop })),
    environment: { ...state.environment },
    unresolvedInformation: [...state.unresolvedInformation],
    completedBeatIds: [...state.completedBeatIds],
    previousShot: state.previousShot ? { ...state.previousShot } : null,
  };
}

/**
 * 展开一批计划镜头；遇到空正文截断时按设计 §6.3 恢复（新增最小字段兜底）：
 * 1) 同一批关闭推理重试一次；
 * 2) 仍为空且批内多于一个镜头时，拆成两半各自递归（从正常模式重新开始）；
 * 3) 单镜头仍为空时，用紧凑提示（字段上限 -25%）重试一次；
 * 4) 紧凑仍为空时，用最小字段提示（只输出必要字段，约 1/3 输出量）重试一次；
 * 5) 最终仍失败则抛出原始截断错误（保留失败计划 ID）。
 */
interface ExpansionBatchResult {
  items: ExpandedStoryboardShot[];
  /** 该批是否经过最小字段兜底（若是，主循环需放宽详细字段校验）。 */
  usedMinimal: boolean;
}

async function expandBatchWithRecovery(
  ctx: ExpansionContext,
  batch: PlannedShot[],
  state: ContinuityState,
  nextShot: PlannedShot | null,
  mode: RecoveryMode,
): Promise<ExpansionBatchResult> {
  try {
    const items = await requestExpansionOnce(ctx, batch, state, nextShot, mode);
    const promptDetailStatus = mode.minimal ? 'degraded' : 'complete';
    return {
      items: items.map((item) => ({
        ...item,
        shot: { ...item.shot, promptDetailStatus },
      })),
      usedMinimal: mode.minimal,
    };
  } catch (error) {
    if (isAIOutputTruncatedError(error) && !error.hasVisibleContent) {
      const ids = batch.map((shot) => shot.id);
      if (!mode.reasoningDisabled) {
        ctx.progress('expand', ids, '输出被截断（空正文），关闭推理重试...');
        return expandBatchWithRecovery(ctx, batch, state, nextShot, { reasoningDisabled: true, compact: false, minimal: false });
      }
      if (batch.length > 1) {
        const mid = Math.ceil(batch.length / 2);
        ctx.progress('expand', ids, `输出仍被截断，将批次拆为 ${mid}/${batch.length - mid} 重试...`);
        const left = await expandBatchWithRecovery(ctx, batch.slice(0, mid), state, nextShot, { reasoningDisabled: false, compact: false, minimal: false });
        const right = await expandBatchWithRecovery(ctx, batch.slice(mid), state, nextShot, { reasoningDisabled: false, compact: false, minimal: false });
        return { items: [...left.items, ...right.items], usedMinimal: left.usedMinimal || right.usedMinimal };
      }
      if (!mode.compact) {
        ctx.progress('expand', ids, '单镜头仍被截断，使用紧凑提示重试...');
        return expandBatchWithRecovery(ctx, batch, state, nextShot, { reasoningDisabled: true, compact: true, minimal: false });
      }
      if (!mode.minimal) {
        ctx.progress('expand', ids, '紧凑仍被截断，使用最小字段提示重试...');
        return expandBatchWithRecovery(ctx, batch, state, nextShot, { reasoningDisabled: true, compact: true, minimal: true });
      }
      // 单镜头 + 关推理 + 紧凑 + 最小字段全部失败：保留原始截断错误。
      ctx.progress('expand', ids, '单镜头恢复重试全部失败，标记该镜头失败');
    }
    throw error;
  }
}

async function requestExpansionOnce(
  ctx: ExpansionContext,
  batch: PlannedShot[],
  state: ContinuityState,
  nextShot: PlannedShot | null,
  mode: RecoveryMode,
): Promise<ExpandedStoryboardShot[]> {
  const promptInput: ShotExpansionPromptInput = {
    plan: ctx.plan,
    plannedShots: batch,
    state,
    nextShot,
    language: ctx.language,
    compact: mode.compact,
    minimal: mode.minimal,
  };

  const modeTag = `${mode.compact ? ' compact' : ''}${mode.minimal ? ' minimal' : ''}${mode.reasoningDisabled ? ' no-reasoning' : ''}`;
  const requestLabel = `storyboard-expand ${batch.map((shot) => shot.id).join(',')}${modeTag}`;

  let lastErrors: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt = mode.compact
      ? buildCompactShotExpansionPrompt(promptInput)
      : buildShotExpansionPrompt(promptInput);
    const user = attempt === 0
      ? prompt.user
      : `${prompt.user}\n\n上一次输出未通过分镜验收：\n- ${lastErrors.join('\n- ')}\n请修正后重新输出全部镜头。`;
    const response = await ctx.request(prompt.system, user, {
      temperature: 0.3,
      // 输出预算按批次大小封顶（每镜头约 1600 token + 1200 固定开销，上限 8000），
      // 避免单次请求向模型声明上万 max_tokens 造成用量膨胀。
      maxTokens: Math.min(ctx.outputMaxTokens, batch.length * 1600 + 1200),
      disableThinking: mode.reasoningDisabled,
      requestLabel: attempt === 0 ? requestLabel : `${requestLabel} attempt-${attempt + 1}`,
    });
    const items = parseExpansionResponse(response, batch, ctx);
    // 最小字段模式放宽验收：只要结构可用即可（visualDescription/duration/characters/actionSummary）。
    const validation = validateAIGeneratedShots(
      items.map((item) => item.shot),
      mode.minimal
        ? { requireVisualDescription: true }
        : { requireVisualDescription: true, requireVideoPromptVersions: true },
    );
    if (validation.valid) return items;
    lastErrors = validation.errors;
    console.warn(`[storyboard-expand] 展开未通过校验（${attempt + 1}/2）:`, lastErrors);
  }
  throw new Error(`分镜展开未通过 4-15 秒详细校验：${lastErrors.join('；')}`);
}

/** 解析展开响应：JSON 对象以 planned shot id 为 key；严格校验缺失/多余/重复。 */
export function parseExpansionResponse(
  response: string,
  batch: PlannedShot[],
  ctx: Pick<ExpansionContext, 'scriptData' | 'episode'>,
): ExpandedStoryboardShot[] {
  const parsed = safeParseJson<Record<string, unknown>>(cleanJsonString(response), {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('分镜展开响应不是 JSON 对象');
  }
  const requestedIds = batch.map((shot) => shot.id);
  const returnedIds = Object.keys(parsed);
  const missing = requestedIds.filter((id) => !(id in parsed));
  const extra = returnedIds.filter((id) => !requestedIds.includes(id));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `分镜展开响应包含缺失/多余的 planned shot id：缺失=[${missing.join(',')}] 多余=[${extra.join(',')}]`,
    );
  }
  return requestedIds.map((id) => {
    const record = parsed[id];
    if (!record || typeof record !== 'object') {
      throw new Error(`分镜展开响应中 ${id} 不是对象`);
    }
    const planned = batch.find((shot) => shot.id === id);
    if (!planned) throw new Error(`找不到计划镜头 ${id}`);
    const raw = record as Record<string, unknown>;
    return {
      plannedShotId: id,
      shot: mapRecordToShot(raw, planned, ctx),
      endState: raw.endState && typeof raw.endState === 'object'
        ? (raw.endState as ExpandedStoryboardShot['endState'])
        : undefined,
    };
  });
}

function mapRecordToShot(
  record: Record<string, unknown>,
  planned: PlannedShot,
  ctx: Pick<ExpansionContext, 'scriptData' | 'episode'>,
): Shot {
  const characterNames = Array.isArray(record.characters)
    ? record.characters.map(String)
    : Array.isArray(record.characterNames)
      ? record.characterNames.map(String)
      : [];
  const characterIds = characterNames
    .map((name) => ctx.scriptData.characters.find((character) => character.name === name || character.id === name)?.id)
    .filter((id): id is string => Boolean(id));
  const visualPrompt = typeof record.visualPrompt === 'string' ? record.visualPrompt : '';
  const keyframes: NonNullable<Shot['keyframes']> = visualPrompt
    ? [{ id: `kf-${planned.id}-start`, type: 'start' as const, visualPrompt, status: 'pending' as const }]
    : [];
  const numericDuration = Number(record.duration);
  const duration = Number.isInteger(numericDuration) ? numericDuration : planned.targetDuration;
  return {
    id: `plan-shot-${planned.sequence}`,
    index: planned.sequence,
    episodeId: ctx.episode.id,
    sceneRefId: planned.sceneId,
    actionSummary: String(record.actionSummary || planned.purpose || ''),
    visualDescription: record.visualDescription ? String(record.visualDescription) : '',
    cameraMovement: record.cameraMovement ? String(record.cameraMovement) : undefined,
    shotSize: String(record.shotSize || planned.shotSize || 'MS'),
    duration,
    visualPrompt,
    videoPrompt: record.videoPrompt ? String(record.videoPrompt) : undefined,
    videoPromptZh: record.videoPromptZh ? String(record.videoPromptZh) : undefined,
    videoPromptSimple: record.videoPromptSimple ? String(record.videoPromptSimple) : undefined,
    videoPromptSimpleZh: record.videoPromptSimpleZh ? String(record.videoPromptSimpleZh) : undefined,
    dialogue: record.dialogue ? String(record.dialogue) : undefined,
    ambientSound: record.ambientSound ? String(record.ambientSound) : undefined,
    soundEffect: record.soundEffect ? String(record.soundEffect) : undefined,
    characterNames,
    characterIds,
    characterVariations: {},
    continuityGroupId: typeof record.continuityGroupId === 'string'
      ? record.continuityGroupId
      : planned.continuityGroupId,
    cutReason: typeof record.cutReason === 'string' ? record.cutReason : planned.cutReason,
    sourceShotIds: [planned.id],
    keyframes,
    imageStatus: 'idle' as const,
    imageProgress: 0,
    videoStatus: 'idle' as const,
    videoProgress: 0,
  };
}

// ==================== 状态推进 ====================

/**
 * 确定性推进连续性状态：合并模型返回的 endState（仅生成期使用，不写入 Shot），
 * 并更新 previousShot / completedBeatIds。endState 缺失时回退为最小推导
 * （场景不变、只推进上一镜头与已完成节拍），保证旧模型仍可用。
 */
export function applyShotEndState(
  state: ContinuityState,
  expanded: ExpandedStoryboardShot,
  planned?: PlannedShot,
): ContinuityState {
  const next = cloneContinuityState(state);
  if (planned) {
    next.sceneId = planned.sceneId;
    if (!next.completedBeatIds.includes(planned.beatId)) {
      next.completedBeatIds.push(planned.beatId);
    }
  }
  next.previousShot = {
    id: expanded.plannedShotId,
    endingAction: expanded.shot.actionSummary || undefined,
    camera: expanded.shot.cameraMovement,
  };
  const endState = expanded.endState;
  if (endState) {
    if (endState.sceneId) next.sceneId = endState.sceneId;
    if (Array.isArray(endState.activeCharacters)) {
      next.activeCharacters = endState.activeCharacters.map((character) => ({ ...character }));
    }
    if (Array.isArray(endState.props)) {
      next.props = endState.props.map((prop) => ({ ...prop }));
    }
    if (endState.environment && typeof endState.environment === 'object') {
      next.environment = { ...next.environment, ...endState.environment };
    }
    if (Array.isArray(endState.unresolvedInformation)) {
      next.unresolvedInformation = endState.unresolvedInformation.map(String);
    }
    if (Array.isArray(endState.completedBeatIds)) {
      next.completedBeatIds = [...new Set([...next.completedBeatIds, ...endState.completedBeatIds.map(String)])];
    }
  }
  return next;
}

// ==================== 连续性审查 + 定向修复 ====================

const CONTINUITY_ISSUE_TYPES = new Set([
  'action_jump',
  'character_position_conflict',
  'prop_state_conflict',
  'time_or_lighting_conflict',
  'premature_or_missing_information',
  'emotional_discontinuity',
  'scene_transition_gap',
]);

async function runContinuityReview(
  ctx: ExpansionContext,
  expanded: ExpandedStoryboardShot[],
): Promise<ContinuityIssue[]> {
  const { system, user } = buildContinuityReviewPrompt(
    ctx.plan,
    expanded.map((item) => ({
      plannedShotId: item.plannedShotId,
      actionSummary: item.shot.actionSummary,
      visualDescription: item.shot.visualDescription || '',
    })),
    ctx.language,
  );
  const response = await ctx.request(system, user, {
    temperature: 0.2,
    maxTokens: Math.min(4096, ctx.outputMaxTokens),
    disableThinking: true,
    requestLabel: 'storyboard-review',
  });
  const parsed = safeParseJson<{ issues?: ContinuityIssue[] }>(cleanJsonString(response), {});
  const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];
  const knownIds = new Set(ctx.plan.plannedShots.map((shot) => shot.id));
  return rawIssues.filter((issue) => {
    if (!issue || typeof issue !== 'object') return false;
    if (!CONTINUITY_ISSUE_TYPES.has(issue.type)) return false;
    if (!Array.isArray(issue.shotIds) || issue.shotIds.length === 0) return false;
    if (!issue.shotIds.every((id) => knownIds.has(String(id)))) return false;
    if (typeof issue.correction !== 'string' || !issue.correction.trim()) return false;
    return true;
  });
}

/** 单次修复：只重展开被点名的计划镜头，按故事顺序，随后重跑整集结构校验。 */
async function repairIssues(
  ctx: ExpansionContext,
  expanded: ExpandedStoryboardShot[],
  issues: ContinuityIssue[],
  state: ContinuityState,
): Promise<ExpandedStoryboardShot[]> {
  const targetIds = [...new Set(issues.flatMap((issue) => issue.shotIds))];
  const plannedById = new Map(ctx.plan.plannedShots.map((shot) => [shot.id, shot]));
  const result = [...expanded];

  for (const id of targetIds) {
    const planned = plannedById.get(id);
    if (!planned) continue;
    const index = result.findIndex((item) => item.plannedShotId === id);
    if (index < 0) continue;

    const correction = issues
      .filter((issue) => issue.shotIds.includes(id))
      .map((issue) => issue.correction)
      .filter(Boolean)
      .join('；');
    const neighbors = [result[index - 1], result[index + 1]]
      .filter((item): item is ExpandedStoryboardShot => Boolean(item))
      .map((item) => ({ plannedShotId: item.plannedShotId, actionSummary: item.shot.actionSummary }));

    const prompt = buildShotExpansionPrompt({
      plan: ctx.plan,
      plannedShots: [planned],
      state,
      nextShot: null,
      language: ctx.language,
      correction,
      neighbors,
    });

    const response = await ctx.request(prompt.system, prompt.user, {
      temperature: 0.2,
      maxTokens: ctx.outputMaxTokens,
      disableThinking: true,
      requestLabel: `storyboard-repair ${id}`,
    });
    const items = parseExpansionResponse(response, [planned], ctx);
    const validation = validateAIGeneratedShots(
      items.map((item) => item.shot),
      { requireVisualDescription: true, requireVideoPromptVersions: true },
    );
    if (!validation.valid) {
      throw new Error(`修复镜头 ${id} 未通过校验：${validation.errors.join('；')}`);
    }
    result[index] = items[0];
  }

  const finalValidation = validateAIGeneratedShots(
    result.map((item) => item.shot),
    { requireVisualDescription: true, requireVideoPromptVersions: true },
  );
  if (!finalValidation.valid) {
    throw new Error(`修复后整集分镜未通过校验：${finalValidation.errors.join('；')}`);
  }
  return result;
}
