import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { ShotPlanBatchSchema, assertNonEmptyPlanningItems, type SceneUnderstanding, type StoryBeatPlan, type ShotPlan } from './contracts';
import type { PlanningSceneInput } from './types';

const MAX_BEATS_PER_SHOT_REQUEST = 3;
const DEFAULT_SCENE_SHOT_BUDGET = 8;
const DEFAULT_MAX_SHOT_DURATION = 15; // schema 硬上限的兜底值；正常由模型在 sceneBudget 自定

/**
 * 解析本场镜头预算：优先用模型在节拍规划时自定的 shotCountTarget，
 * 模型没输出时才退回兜底公式（仅防御，不参与正常路径）。
 */
export function resolveSceneShotBudget(beatPlan: { sceneBudget?: { shotCountTarget?: number } | null; beats?: unknown[] }): number {
  const modelTarget = beatPlan.sceneBudget?.shotCountTarget;
  if (typeof modelTarget === 'number' && Number.isInteger(modelTarget) && modelTarget > 0) {
    return modelTarget;
  }
  const beatCount = Array.isArray(beatPlan.beats) ? beatPlan.beats.length : 0;
  return Math.min(DEFAULT_SCENE_SHOT_BUDGET, Math.max(4, beatCount + 2));
}

/** 单镜时长上限：模型自定的 maxShotDuration，缺失时退回兜底值（不阻断）。 */
export function resolveMaxShotDuration(beatPlan: { sceneBudget?: { maxShotDuration?: number } | null }): number {
  const modelMax = beatPlan.sceneBudget?.maxShotDuration;
  if (typeof modelMax === 'number' && Number.isFinite(modelMax) && modelMax > 0 && modelMax <= DEFAULT_MAX_SHOT_DURATION) {
    return modelMax;
  }
  return DEFAULT_MAX_SHOT_DURATION;
}

export function splitStoryBeatsForShotPlanning<T>(beats: T[], maxBeats = MAX_BEATS_PER_SHOT_REQUEST): T[][] {
  if (!Number.isInteger(maxBeats) || maxBeats < 1) {
    throw new Error('maxBeats must be a positive integer');
  }
  const batches: T[][] = [];
  for (let index = 0; index < beats.length; index += maxBeats) {
    batches.push(beats.slice(index, index + maxBeats));
  }
  return batches;
}

function compactScene(input: PlanningSceneInput['scene']): Record<string, unknown> {
  const scene = input as unknown as Record<string, unknown>;
  return {
    id: scene.id,
    episodeIndex: scene.episodeIndex,
    name: scene.name,
    location: scene.location,
    time: scene.time,
    atmosphere: scene.atmosphere,
    semanticTags: scene.semanticTags,
    visualPrompt: scene.visualPrompt,
    architectureStyle: scene.architectureStyle,
    lightingDesign: scene.lightingDesign,
    colorPalette: scene.colorPalette,
    keyProps: scene.keyProps,
    spatialLayout: scene.spatialLayout,
    eraDetails: scene.eraDetails,
  };
}

function cleanCharacterName(name: string): string {
  return name.replace(/[*#_]/g, '').trim();
}

function getRelevantCharacters(input: PlanningSceneInput): PlanningSceneInput['characters'] {
  const source = `${input.rawScene.sceneHeader}\n${input.rawScene.content}`;
  const sceneCharacterRefs = input.rawScene.characters || [];
  return input.characters.filter(character => {
    const name = cleanCharacterName(character.name);
    if (!name) return false;
    return source.includes(name) || sceneCharacterRefs.some(reference => {
      const cleanReference = cleanCharacterName(reference);
      return cleanReference === name || cleanReference.includes(name) || name.includes(cleanReference);
    });
  });
}

export async function planSceneShots(
  input: PlanningSceneInput,
  understanding: { meta: { artifactId: string }; data: SceneUnderstanding },
  beats: { meta: { artifactId: string }; data: StoryBeatPlan },
  runId: string,
  taskId: string,
  signal?: AbortSignal,
) {
  assertNonEmptyPlanningItems(beats.data.beats, 'STORY_BEAT_PLAN_EMPTY');
  const skill = await getPlanningSkill('shot_planning', input.projectId);
  const scene = compactScene(input.scene);
  const characters = getRelevantCharacters(input);
  const payload = { scene, rawContent: input.rawScene.content, understanding: understanding.data, beats: beats.data, characters, memory: input.memory.text };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'shot-plan',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash,
    parentArtifactIds: [understanding.meta.artifactId, beats.meta.artifactId],
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });

  const batches = splitStoryBeatsForShotPlanning(beats.data.beats);
  // 预算来源：模型在节拍规划时自定的 sceneBudget（决策归模型），公式仅兜底。
  const shotBudget = resolveSceneShotBudget(beats.data);
  const maxShotDuration = resolveMaxShotDuration(beats.data);
  const mergePolicy = beats.data.sceneBudget?.mergePolicy;
  const plannedShots: ShotPlan['shots'] = [];
  const rawResponses: string[] = [];

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    if (signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
    const batchPayload = {
      ...payload,
      beats: { ...beats.data, beats: batches[batchIndex] },
      previousShots: plannedShots.slice(-2).map(shot => ({
        id: shot.id,
        action: shot.action,
        shotPurpose: shot.shotPurpose,
        endState: shot.endState,
        continuity: shot.continuity,
      })),
      batch: { index: batchIndex + 1, total: batches.length },
      shotBudget: {
        targetTotal: shotBudget,
        alreadyPlanned: plannedShots.length,
        remaining: Math.max(0, shotBudget - plannedShots.length),
        maxShotDuration,
        mergePolicy: mergePolicy ?? null,
      },
    };
    const batchMeta = createArtifactMeta({
      ...meta,
      artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
      sourceHash: await canonicalHash(batchPayload),
    });
    const result = await callStructured<ShotPlan>({
      systemPrompt: `${skill.content}\n本次只处理当前节拍批次；批次只是处理上限，不是镜头预算。整场镜头预算为你在节拍规划中自定的 payload.shotBudget.targetTotal 镜（当前已规划 payload.shotBudget.alreadyPlanned 镜，剩余 payload.shotBudget.remaining 镜）。单个镜头时长不超过你自定的 payload.shotBudget.maxShotDuration 秒（你的 mergePolicy：${mergePolicy ?? '未声明'}）。连续动作如果超过单镜上限，必须按动作阶段拆分成多个镜头，每段都有独立的 action、startState、endState，并通过 previousShotId 串联。每镜必须带来新的剧情信息、动作阶段、视角信息或情绪转折；同一连续讲述中的手势和反应优先放在同一镜头，不要逐句拆分。相邻镜头若只是景别变化、重复氛围或重复静态凝视，应合并。预算未用满也不要补造镜头。\nReturn an ArtifactEnvelope with data matching shot-plan.`,
      userPrompt: JSON.stringify({ meta: batchMeta, payload: batchPayload }),
      schema: ShotPlanBatchSchema,
      metadata: batchMeta,
      options: { maxTokens: 10000 },
      signal,
    });
    // 预算已被前序批次用尽时，模型合法地不产出镜头（当前节拍并入已规划镜头）：
    // 空批不是错误，跳过即可；剩余预算 >0 却返回空才是不合格产出。
    if (result.data.shots.length === 0) {
      if (shotBudget - plannedShots.length <= 0) {
        rawResponses.push(result.rawResponse);
        break;
      }
      throw new Error(`SHOT_PLAN_EMPTY: 第${batchIndex + 1}批（预算未用尽但未产出镜头）`);
    }
    rawResponses.push(result.rawResponse);

    const previousShotId = plannedShots.at(-1)?.id;
    plannedShots.push(...result.data.shots.map((shot, index) => {
      const order = plannedShots.length + index + 1;
      return {
        ...shot,
        id: `${input.scene.id}-shot-${order}`,
        order,
        continuity: {
          ...shot.continuity,
          previousShotId: index > 0
            ? `${input.scene.id}-shot-${order - 1}`
            : previousShotId,
        },
      };
    }));
  }

  return {
    meta,
    data: {
      totalDuration: plannedShots.reduce((total, shot) => total + shot.duration, 0),
      shots: plannedShots,
    },
    rawResponse: rawResponses.join('\n\n'),
  };
}
