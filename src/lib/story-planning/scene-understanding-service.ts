import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { SceneUnderstandingSchema, type SceneUnderstanding } from './contracts';
import type { PlanningSceneInput } from './types';

export async function understandScene(input: PlanningSceneInput, runId: string, taskId: string, signal?: AbortSignal) {
  const skill = await getPlanningSkill('scene_understanding', input.projectId);
  const payload = {
    scene: input.scene,
    rawContent: input.rawScene.content,
    dialogues: input.rawScene.dialogues,
    actions: input.rawScene.actions,
    episode: { index: input.episodeIndex, title: input.episodeTitle, synopsis: input.episodeSynopsis, keyEvents: input.keyEvents },
    background: input.projectBackground,
    characters: input.characters,
    memory: input.memory.text,
  };
  const sourceHash = await canonicalHash(payload);
  const meta = createArtifactMeta({
    artifactId: 'art_' + nanoid(),
    artifactType: 'scene-understanding',
    runId,
    taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.scene.id,
    sourceHash,
    skillRefs: [{ id: skill.id, version: skill.version, contentHash: skill.contentHash }],
  });
  const result = await callStructured<SceneUnderstanding>({
    systemPrompt: skill.content + '\nReturn an ArtifactEnvelope with data matching scene-understanding.',
    userPrompt: JSON.stringify({ meta, payload }),
    schema: SceneUnderstandingSchema,
    metadata: meta,
    signal,
  });
  return { meta: result.artifact.meta, data: result.data, rawResponse: result.rawResponse };
}
