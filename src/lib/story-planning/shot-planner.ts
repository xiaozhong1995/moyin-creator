import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { ShotPlanSchema, assertNonEmptyPlanningItems, type SceneUnderstanding, type StoryBeatPlan, type ShotPlan } from './contracts';
import type { PlanningSceneInput } from './types';

const MAX_BEATS_PER_SHOT_REQUEST = 3;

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
  const plannedShots: ShotPlan['shots'] = [];
  const rawResponses: string[] = [];

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    if (signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
    const batchPayload = {
      ...payload,
      beats: { ...beats.data, beats: batches[batchIndex] },
      previousShots: plannedShots.slice(-2).map(shot => ({
        id: shot.id,
        endState: shot.endState,
        continuity: shot.continuity,
      })),
      batch: { index: batchIndex + 1, total: batches.length },
    };
    const batchMeta = createArtifactMeta({
      ...meta,
      artifactId: `${meta.artifactId}_b${batchIndex + 1}`,
      sourceHash: await canonicalHash(batchPayload),
    });
    const result = await callStructured<ShotPlan>({
      systemPrompt: `${skill.content}\n本次只处理当前节拍批次，最多生成 3 个镜头；单个镜头严格不超过 15 秒。连续动作如果超过 15 秒，必须按动作阶段拆分成多个镜头，每段都有独立的 action、startState、endState，并通过 previousShotId 串联；不要把每句对白机械拆成镜头。整场最终目标为 6-8 个镜头。\nReturn an ArtifactEnvelope with data matching shot-plan.`,
      userPrompt: JSON.stringify({ meta: batchMeta, payload: batchPayload }),
      schema: ShotPlanSchema,
      metadata: batchMeta,
      options: { maxTokens: 10000 },
      signal,
    });
    assertNonEmptyPlanningItems(result.data.shots, `SHOT_PLAN_EMPTY: 第${batchIndex + 1}批`);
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
