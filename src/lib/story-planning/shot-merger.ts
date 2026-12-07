import { nanoid } from 'nanoid';
import { z } from 'zod';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { callStructured } from './structured-call';
import type { SceneUnderstanding, ShotPlan, StoryBeatPlan } from './contracts';
import type { PlanningSceneInput } from './types';

/**
 * 镜头自审合并（决策归模型）：
 * 镜头规划是按节拍批次独立生成的，批次之间互不可见，容易拼出「傅觉民静立 × N」这类
 * 信息重复的相邻镜头。这里在提示词扩写**之前**让模型以剪辑导演身份审查整场镜头序列，
 * 输出合并动作；代码只负责校验与执行（删除、吸收、重排、修连续性），不做任何相似度判断。
 */

export const ShotMergeActionSchema = z.object({
  keepShotId: z.string().min(1),
  dropShotIds: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1),
  /** 保留镜吸收冗余内容后的动作描述（可选：不提供则保留原动作） */
  updatedAction: z.string().optional(),
  /** 保留镜吸收冗余内容后的尾状态（可选） */
  updatedEndState: z.string().optional(),
});

export const ShotMergePlanSchema = z.object({
  mergeActions: z.array(ShotMergeActionSchema),
});

export type ShotMergeAction = z.infer<typeof ShotMergeActionSchema>;

type PlannedShot = ShotPlan['shots'][number];

export interface ShotMergeAudit {
  /** 被合并删除的镜头 id（合并前 id） */
  droppedIds: string[];
  /** 保留镜被吸收更新的字段记录 */
  keptUpdates: Array<{ id: string; field: 'action' | 'endState' }>;
}

export function validateShotMergePlan(
  shots: PlannedShot[],
  actions: ShotMergeAction[],
): { valid: true } | { valid: false; reason: string } {
  const ids = new Set(shots.map(shot => shot.id));
  const processed: string[] = [];
  for (const action of actions) {
    if (!ids.has(action.keepShotId)) {
      return { valid: false, reason: `保留镜 ${action.keepShotId} 不在本场镜头中` };
    }
    for (const dropId of action.dropShotIds) {
      if (!ids.has(dropId)) {
        return { valid: false, reason: `删除镜 ${dropId} 不在本场镜头中` };
      }
      if (dropId === action.keepShotId) {
        return { valid: false, reason: `删除镜 ${dropId} 不能同时是保留镜` };
      }
      if (processed.includes(dropId)) {
        return { valid: false, reason: `镜头 ${dropId} 被多个合并动作重复处理` };
      }
      processed.push(dropId);
    }
    if (processed.includes(action.keepShotId)) {
      return { valid: false, reason: `保留镜 ${action.keepShotId} 同时被另一组动作删除` };
    }
  }
  if (processed.length >= shots.length) {
    return { valid: false, reason: '合并动作会把整场镜头删光' };
  }
  return { valid: true };
}

/**
 * 纯函数：执行合并。返回重排后的镜头表与审计记录。
 * 镜头 id 重编为 ${sceneId}-shot-${order}（合并发生在提示词生成之前，无在途引用，可安全重排）。
 */
export function applyShotMerge(
  sceneId: string,
  shots: PlannedShot[],
  actions: ShotMergeAction[],
): { shots: PlannedShot[]; audit: ShotMergeAudit } {
  const dropped = new Set<string>();
  const keptUpdates: ShotMergeAudit['keptUpdates'] = [];
  const keptById = new Map(shots.map(shot => [shot.id, shot]));

  for (const action of actions) {
    for (const dropId of action.dropShotIds) dropped.add(dropId);
    const keepTarget = keptById.get(action.keepShotId);
    if (keepTarget && (action.updatedAction || action.updatedEndState)) {
      if (action.updatedAction) {
        keptById.set(action.keepShotId, { ...keepTarget, action: action.updatedAction });
        keptUpdates.push({ id: action.keepShotId, field: 'action' });
      }
      if (action.updatedEndState) {
        const current = keptById.get(action.keepShotId)!;
        keptById.set(action.keepShotId, { ...current, endState: action.updatedEndState });
        keptUpdates.push({ id: action.keepShotId, field: 'endState' });
      }
    }
  }

  const kept = shots
    .filter(shot => !dropped.has(shot.id))
    .map(shot => keptById.get(shot.id) ?? shot);

  const renumbered = kept.map((shot, index) => {
    const newId = `${sceneId}-shot-${index + 1}`;
    return {
      ...shot,
      id: newId,
      order: index + 1,
      continuity: {
        ...shot.continuity,
        previousShotId: index === 0 ? undefined : `${sceneId}-shot-${index}`,
      },
    };
  });

  return {
    shots: renumbered,
    audit: { droppedIds: [...dropped], keptUpdates },
  };
}

const SHOT_MERGE_SYSTEM_PROMPT = `你是剪辑导演，审查**整场**镜头序列并消除信息冗余。

背景：这些镜头是按节拍批次独立规划后拼接的，批次之间互不可见，因此容易出现相邻镜头只是重复表现同一动作、同一反应或同一氛围。你的任务是让每个镜头都提供新的剧情信息、动作阶段、视角或情绪变化，并遵守节拍规划时自定的预算（payload.shotBudget 的 shotCountTarget / maxShotDuration / mergePolicy）。

规则：
- 只合并**相邻且信息冗余**的镜头：同一连续讲述中的解释、手势、听者反应应并为一镜；重复静态凝视、重复环境氛围、只换景别不换内容，都是合并对象。
- 保留镜可吸收被删镜的独有内容（通过 updatedAction / updatedEndState 给出更新后的描述）。
- 每个有独立对白、关键反应、新事实、冲突升级或明显视角/情绪变化的镜头**必须保留**，不得合并。
- 不要跨场景合并；不要删光整场；不需要合并时返回空 mergeActions。
- 每一项合并都必须写清 reason，说明两个镜头为什么冗余、保留镜为什么能覆盖删除镜的内容。`;

export async function mergeSceneShots(input: {
  projectId: string;
  sceneId: string;
  scene: PlanningSceneInput['scene'];
  rawContent: string;
  understanding: SceneUnderstanding;
  beats: StoryBeatPlan;
  characters: Array<{ id: string; name: string }>;
  memory: string;
  shots: ShotPlan['shots'];
  shotBudget: { targetTotal: number; maxShotDuration: number; mergePolicy?: string | null };
  runId: string;
  taskId: string;
  parentArtifactIds: string[];
  signal?: AbortSignal;
}): Promise<{ data: ShotPlan; audit: ShotMergeAudit; rawResponse: string; mergeActions: ShotMergeAction[] }> {
  const payload = {
    scene: input.scene,
    rawContent: input.rawContent,
    understanding: input.understanding,
    beats: input.beats,
    characters: input.characters,
    memory: input.memory,
    shots: input.shots.map(shot => ({
      id: shot.id,
      order: shot.order,
      beatId: shot.beatId,
      narrativeFunction: shot.narrativeFunction,
      shotPurpose: shot.shotPurpose,
      action: shot.action,
      visualDescription: shot.visualDescription,
      shotSize: shot.shotSize,
      cameraMovement: shot.cameraMovement,
      duration: shot.duration,
      dialogue: shot.dialogue ?? null,
      startState: shot.startState,
      endState: shot.endState,
    })),
    shotBudget: input.shotBudget,
  };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'shot-merge-plan',
    runId: input.runId,
    taskId: input.taskId,
    projectId: input.projectId,
    episodeIndex: input.scene.episodeIndex,
    sceneId: input.sceneId,
    sourceHash,
    parentArtifactIds: input.parentArtifactIds,
    skillRefs: [],
  });
  const result = await callStructured<{ mergeActions: ShotMergeAction[] }>({
    systemPrompt: `${SHOT_MERGE_SYSTEM_PROMPT}\nReturn an ArtifactEnvelope with data matching shot-merge-plan.`,
    userPrompt: JSON.stringify({ meta, payload }),
    schema: ShotMergePlanSchema,
    metadata: meta,
    options: { maxTokens: 6000 },
    signal: input.signal,
  });
  const validation = validateShotMergePlan(input.shots, result.data.mergeActions);
  if (!validation.valid) {
    // 模型给出的合并动作不合法：丢弃合并结果，保留原镜头表（不因一次不合法输出而废掉整场规划）
    return {
      data: {
        totalDuration: input.shots.reduce((total, shot) => total + shot.duration, 0),
        shots: input.shots,
      },
      audit: { droppedIds: [], keptUpdates: [] },
      rawResponse: `${result.rawResponse}\n[merge rejected] ${validation.reason}`,
      mergeActions: [],
    };
  }
  const merged = applyShotMerge(input.sceneId, input.shots, result.data.mergeActions);
  return {
    data: {
      totalDuration: merged.shots.reduce((total, shot) => total + shot.duration, 0),
      shots: merged.shots,
    },
    audit: merged.audit,
    rawResponse: result.rawResponse,
    mergeActions: result.data.mergeActions,
  };
}
