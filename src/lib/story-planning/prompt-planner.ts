import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { PromptBundleSetSchema, type PromptBundleSet, type ShotPlan } from './contracts';
import type { PlanningSceneInput } from './types';

const MAX_SHOTS_PER_PROMPT_REQUEST = 2;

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

export async function planScenePrompts(
  input: PlanningSceneInput,
  shots: { meta: { artifactId: string }; data: ShotPlan },
  runId: string,
  taskId: string,
  signal?: AbortSignal,
) {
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
      systemPrompt: skill.content + '\n本次只处理当前批次的镜头；每批最多 2 个镜头。Return an ArtifactEnvelope with data matching prompt-bundle.',
      userPrompt: JSON.stringify({ meta: batchMeta, payload: batchPayload }),
      schema: PromptBundleSetSchema,
      metadata: batchMeta,
      options: { maxTokens: 10000 },
      signal,
    });
    const expectedIds = new Set(batchShots.map(shot => shot.id));
    const actualIds = new Set(result.data.bundles.map(bundle => bundle.plannedShotId));
    if (result.data.bundles.some(bundle => !expectedIds.has(bundle.plannedShotId))) {
      throw new Error(`PROMPT_BUNDLE_SHOT_MISMATCH: 第${batchIndex + 1}批包含未请求的镜头`);
    }
    if (batchShots.some(shot => !actualIds.has(shot.id))) {
      throw new Error(`PROMPT_BUNDLE_SHOT_MISSING: 第${batchIndex + 1}批缺少镜头提示词`);
    }
    bundles.push(...result.data.bundles);
    rawResponses.push(result.rawResponse);
  }

  return { meta, data: { bundles }, rawResponse: rawResponses.join('\n\n') };
}
