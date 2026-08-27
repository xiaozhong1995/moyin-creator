import { nanoid } from 'nanoid';
import { canonicalHash } from './hash';
import { createArtifactMeta } from './metadata';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { callStructured } from './structured-call';
import { PromptBundleSetSchema, assertNonEmptyPlanningItems, type PromptBundleSet, type ShotPlan } from './contracts';
import type { PlanningSceneInput } from './types';

const MAX_SHOTS_PER_PROMPT_REQUEST = 2;
const VIDEO_PROMPT_QUALITY_INSTRUCTIONS = `
每个视频提示词都必须是单一连续镜头内的同一动作，不能新增剧情、切镜或未提供的场景事实。图片转视频时，重点描述镜头移动、主体动画和环境/道具变化，不要重复堆砌首帧已有的静态外观。
videoPromptZh 和 videoPrompt 必须直接写出完整时间线。时长 8 秒及以上的镜头必须用至少 3 个连续时间段覆盖从 0 秒到结束秒数，分别表现起始、发展和落点；例如 12 秒可写 0-4s、4-8s、8-12s。较短镜头也必须从 0 秒覆盖到结束。
每个镜头至少描述人物表演、道具或环境变化、镜头或焦点变化三类中的两类真实动态；promptSections.characterPerformance、objectChanges、camera、audio 都不能留空。不存在人物或可辨识声音时，要明确写“无人”或“无可辨识声音”，不要留空。音频需要与画面节奏匹配。
promptQuality 只能如实汇总上面的内容，不能替代实际提示词。`;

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
      systemPrompt: `${skill.content}\n${VIDEO_PROMPT_QUALITY_INSTRUCTIONS}\n本次只处理当前批次的镜头；每批最多 2 个镜头。Return an ArtifactEnvelope with data matching prompt-bundle.`,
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
