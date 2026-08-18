// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Storyboard generation contracts — 分镜生成管线的生成专用类型。
 *
 * 这些类型只服务于「先规划、再分批展开、再连续性审查」的新管线，
 * 不写入持久化的 `Shot`。`Shot` 仍是 UI 与渲染消费的公开结果类型。
 */

import type { Shot } from "@/types/script";

/** 规划阶段的一个分镜记录（蓝图中的计划镜头，尚无详细画面文字）。 */
export interface PlannedShot {
  id: string;
  sequence: number;
  sceneId: string;
  beatId: string;
  purpose: string;
  requiredInformation: string[];
  startState: string;
  expectedEndState: string;
  targetDuration: number;
  shotSize: 'WS' | 'MS' | 'CU' | 'ECU';
  continuityGroupId?: string;
  cutReason?: string;
}

/** 有序剧情节拍，映射到一组计划镜头。 */
export interface StoryBeat {
  id: string;
  sequence: number;
  sceneId: string;
  purpose: string;
  plannedShotIds: string[];
}

export interface ContinuityStateCharacter {
  name: string;
  position?: string;
  poseOrAction?: string;
  emotion?: string;
  costumeOrCondition?: string;
}

export interface ContinuityStateProp {
  name: string;
  holderOrLocation?: string;
  state?: string;
}

export interface ContinuityStateEnvironment {
  time?: string;
  weather?: string;
  lighting?: string;
  locationState?: string;
}

/** 紧凑的连续性状态：只携带后续镜头需要的信息，不携带全部历史。 */
export interface ContinuityState {
  sceneId: string;
  activeCharacters: ContinuityStateCharacter[];
  props: ContinuityStateProp[];
  environment: ContinuityStateEnvironment;
  unresolvedInformation: string[];
  completedBeatIds: string[];
  previousShot: { id: string; endingAction?: string; camera?: string } | null;
}

/** 单集分镜蓝图：叙事意图 + 有序节拍 + 有序计划镜头 + 开场世界状态。 */
export interface StoryboardPlan {
  episodeId: string;
  episodeIntent: string;
  initialState: ContinuityState;
  beats: StoryBeat[];
  plannedShots: PlannedShot[];
}

/** 展开后的分镜：计划镜头 ID + 详细 Shot + 可选结束状态（仅生成期使用）。 */
export interface ExpandedStoryboardShot {
  plannedShotId: string;
  shot: Shot;
  endState?: Partial<ContinuityState>;
}

export type ContinuityIssueType =
  | 'action_jump'
  | 'character_position_conflict'
  | 'prop_state_conflict'
  | 'time_or_lighting_conflict'
  | 'premature_or_missing_information'
  | 'emotional_discontinuity'
  | 'scene_transition_gap';

/** 连续性审查发现的问题：影响镜头 + 一条具体修正要求。 */
export interface ContinuityIssue {
  type: ContinuityIssueType;
  shotIds: string[];
  correction: string;
}

export type StoryboardGenerationStage =
  | 'plan'
  | 'expand'
  | 'review'
  | 'repair'
  | 'review_warning';

/** 管线进度事件，供 UI 展示阶段化状态。 */
export interface StoryboardGenerationProgress {
  stage: StoryboardGenerationStage;
  plannedShotIds: string[];
  message: string;
}

export const AI_OUTPUT_TRUNCATED_CODE = 'AI_OUTPUT_TRUNCATED' as const;

export interface AIOutputTruncatedErrorDetails {
  message: string;
  stage: string;
  requestedMaxTokens: number;
  effectiveMaxTokens: number;
  model: string;
  hasVisibleContent: boolean;
}

/**
 * 类型化的「AI 输出被截断」错误。
 *
 * `callChatAPI` 在 `finish_reason === 'length'` 且正文为空时抛出此错误，
 * 携带 `requestedMaxTokens` / `effectiveMaxTokens` / `model` / `hasVisibleContent`
 * 等不可变诊断信息，供分镜展开管线识别并走「关推理 → 拆批 → 紧凑重试」恢复阶梯。
 * 普通聊天调用保持原有行为；此错误是附加的错误元数据，不改变成功路径。
 */
export class AIOutputTruncatedError extends Error {
  readonly code: typeof AI_OUTPUT_TRUNCATED_CODE = AI_OUTPUT_TRUNCATED_CODE;
  readonly stage: string;
  readonly requestedMaxTokens: number;
  readonly effectiveMaxTokens: number;
  readonly model: string;
  readonly hasVisibleContent: boolean;

  constructor(details: AIOutputTruncatedErrorDetails) {
    super(details.message);
    this.name = 'AIOutputTruncatedError';
    this.stage = details.stage;
    this.requestedMaxTokens = details.requestedMaxTokens;
    this.effectiveMaxTokens = details.effectiveMaxTokens;
    this.model = details.model;
    this.hasVisibleContent = details.hasVisibleContent;
  }
}

/** 判断错误是否为「输出被截断」，供恢复逻辑使用。 */
export function isAIOutputTruncatedError(error: unknown): error is AIOutputTruncatedError {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === AI_OUTPUT_TRUNCATED_CODE
  );
}

/** 分镜生成聚合错误：携带阶段、集 ID 与失败的计划镜头 ID。 */
export class StoryboardGenerationError extends Error {
  readonly stage: string;
  readonly episodeId: string;
  readonly plannedShotIds: string[];

  constructor(stage: string, episodeId: string, plannedShotIds: string[], message: string) {
    super(message);
    this.name = 'StoryboardGenerationError';
    this.stage = stage;
    this.episodeId = episodeId;
    this.plannedShotIds = plannedShotIds;
  }
}
