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

function normalizeSceneIds(scriptData: ScriptData): ScriptData {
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

  if (!scenesChanged && storyParagraphs.every((paragraph, index) => paragraph === scriptData.storyParagraphs[index])) {
    return scriptData;
  }
  return { ...scriptData, scenes, storyParagraphs };
}

/**
 * Rebuild episode.sceneIds and normalize scene record ids. Explicit stable episode
 * metadata wins over stale memberships left by older imports or migrations.
 */
export function repairEpisodeSceneAssignments(scriptData: ScriptData): ScriptData {
  const episodes = scriptData.episodes || [];
  const normalizedData = normalizeSceneIds(scriptData);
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
