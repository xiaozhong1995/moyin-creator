import type { ScriptData, ScriptScene } from '@/types/script';

/**
 * Infer an episode from stable scene metadata. New imports also persist episodeIndex,
 * while older projects can be repaired from names such as "2-5 灵堂".
 */
export function inferSceneEpisodeIndex(scene: ScriptScene): number | undefined {
  if (typeof (scene as ScriptScene & { episodeIndex?: number }).episodeIndex === 'number') {
    return (scene as ScriptScene & { episodeIndex: number }).episodeIndex;
  }

  const candidates = [scene.name, scene.sourceHeader];
  for (const value of candidates) {
    const match = value?.match(/^\s*(\d+)\s*-\s*\d+\b/);
    if (match) return Number(match[1]);
  }
  return undefined;
}

interface SceneIdNormalizationResult {
  data: ScriptData;
  /** 原 scene id → 归一化后的 scene id（仅包含真正发生改名的项） */
  remap: Map<string, string>;
  changed: boolean;
}

function normalizeSceneIds(scriptData: ScriptData): SceneIdNormalizationResult {
  const usedIds = new Set<string>();
  const firstIdByOriginalId = new Map<string, string>();
  let scenesChanged = false;

  const scenes = scriptData.scenes.map((scene, index) => {
    const originalId = scene.id || `scene_${index + 1}`;
    let nextId = originalId;
    let suffix = 2;
    while (usedIds.has(nextId)) {
      nextId = `${originalId}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(nextId);
    if (!firstIdByOriginalId.has(originalId)) firstIdByOriginalId.set(originalId, nextId);
    if (nextId === scene.id) return scene;
    scenesChanged = true;
    return { ...scene, id: nextId };
  });

  const storyParagraphs = scriptData.storyParagraphs.map(paragraph => {
    const nextSceneRefId = firstIdByOriginalId.get(paragraph.sceneRefId) || paragraph.sceneRefId;
    return nextSceneRefId === paragraph.sceneRefId
      ? paragraph
      : { ...paragraph, sceneRefId: nextSceneRefId };
  });

  const remap = new Map<string, string>();
  for (const [originalId, firstId] of firstIdByOriginalId) {
    if (originalId !== firstId) remap.set(originalId, firstId);
  }

  if (!scenesChanged && storyParagraphs.every((paragraph, index) => paragraph === scriptData.storyParagraphs[index])) {
    return { data: scriptData, remap, changed: false };
  }
  return { data: { ...scriptData, scenes, storyParagraphs }, remap, changed: true };
}

/**
 * Rebuild episode.sceneIds and normalize scene record ids. Explicit stable episode
 * metadata wins over stale memberships left by older imports or migrations.
 */
/**
 * 同 repairEpisodeSceneAssignments，但额外返回 scene id 的改名映射。
 *
 * scene id 归一化（重复 id 改名）只重写了 storyParagraphs.sceneRefId，
 * **没有**重写 shots[].sceneRefId —— 于是分镜会静默挂到一个"同名但不同"的场景上，
 * 场景删除时的清理判断也会错删/漏删。调用方需要拿到这张表去同步 shots。
 */
export function repairEpisodeSceneAssignmentsWithRemap(
  scriptData: ScriptData,
): { data: ScriptData; sceneIdRemap: Map<string, string> } {
  const episodes = scriptData.episodes || [];
  const normalized = normalizeSceneIds(scriptData);
  const normalizedData = normalized.data;
  if (episodes.length === 0 || normalizedData.scenes.length === 0) {
    return { data: normalizedData, sceneIdRemap: normalized.remap };
  }

  const episodeByIndex = new Map(episodes.map(episode => [episode.index, episode]));
  const originalOwner = new Map<string, number>();
  for (const episode of episodes) {
    for (const sceneId of episode.sceneIds || []) {
      if (!originalOwner.has(sceneId)) originalOwner.set(sceneId, episode.index);
    }
  }

  const assignments = new Map<number, string[]>();
  for (const episode of episodes) assignments.set(episode.index, []);

  for (const scene of normalizedData.scenes) {
    const inferredIndex = inferSceneEpisodeIndex(scene);
    const targetIndex = inferredIndex !== undefined && episodeByIndex.has(inferredIndex)
      ? inferredIndex
      : originalOwner.get(scene.id) ?? episodes[0].index;
    const target = assignments.get(targetIndex) || [];
    if (!target.includes(scene.id)) target.push(scene.id);
    assignments.set(targetIndex, target);
  }

  return {
    data: {
      ...normalizedData,
      episodes: episodes.map(episode => ({
        ...episode,
        sceneIds: assignments.get(episode.index) || [],
      })),
    },
    sceneIdRemap: normalized.remap,
  };
}

export function repairEpisodeSceneAssignments(scriptData: ScriptData): ScriptData {
  const episodes = scriptData.episodes || [];
  const normalizedData = normalizeSceneIds(scriptData).data;
  if (episodes.length === 0 || normalizedData.scenes.length === 0) return normalizedData;

  const episodeByIndex = new Map(episodes.map(episode => [episode.index, episode]));
  const originalOwner = new Map<string, number>();
  for (const episode of episodes) {
    for (const sceneId of episode.sceneIds || []) {
      if (!originalOwner.has(sceneId)) originalOwner.set(sceneId, episode.index);
    }
  }

  const assignments = new Map<number, string[]>();
  for (const episode of episodes) assignments.set(episode.index, []);

  for (const scene of normalizedData.scenes) {
    const inferredIndex = inferSceneEpisodeIndex(scene);
    const targetIndex = inferredIndex !== undefined && episodeByIndex.has(inferredIndex)
      ? inferredIndex
      : originalOwner.get(scene.id) ?? episodes[0].index;
    const target = assignments.get(targetIndex) || [];
    if (!target.includes(scene.id)) target.push(scene.id);
    assignments.set(targetIndex, target);
  }

  return {
    ...normalizedData,
    episodes: episodes.map(episode => ({
      ...episode,
      sceneIds: assignments.get(episode.index) || [],
    })),
  };
}
