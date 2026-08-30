import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { StoryBeatPlanSchema, assertNonEmptyPlanningItems, type SceneUnderstanding, type StoryBeatPlan } from './contracts';
import type { PlanningSceneInput } from './types';

export async function planSceneBeats(input: PlanningSceneInput, understanding: { meta: any; data: SceneUnderstanding }, runId: string, taskId: string, signal?: AbortSignal) {
  const skill = await getPlanningSkill('scene_beat_planning', input.projectId);
  const payload = { scene: input.scene, rawContent: input.rawScene.content, understanding: understanding.data, memory: input.memory.text };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'story-beat-plan',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash,
    parentArtifactIds: [understanding.meta.artifactId],
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });
  const result = await callStructured<StoryBeatPlan>({
    systemPrompt: skill.content + '\nReturn an ArtifactEnvelope with data matching story-beat-plan.',
    userPrompt: JSON.stringify({ meta, payload }),
    schema: StoryBeatPlanSchema,
    metadata: meta,
    signal,
  });
  assertNonEmptyPlanningItems(result.data.beats, 'STORY_BEAT_PLAN_EMPTY');
  return { meta: result.artifact.meta, data: result.data, rawResponse: result.rawResponse };
}
