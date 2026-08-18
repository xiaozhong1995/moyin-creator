import type { Episode, EpisodeRawScript, ScriptData, Shot } from '@/types/script';

/**
 * 同一集可能被结构化模型重复输出。优先保留场景更多、原文更完整的候选，
 * 避免生成流程拿到只有一个场景的残缺副本。
 */
function isGenericEpisodeTitle(title: string | undefined): boolean {
  return !title || /^第\d+集\s*$/u.test(title.trim());
}

export function episodeRawScriptScore(episode: EpisodeRawScript): [number, number, number] {
  return [
    Array.isArray(episode.scenes) ? episode.scenes.length : 0,
    episode.rawContent?.length || 0,
    isGenericEpisodeTitle(episode.title) ? 0 : 1,
  ];
}

function compareScores(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

export function selectMostCompleteEpisodeRawScript(
  episodes: EpisodeRawScript[],
  episodeIndex: number,
): EpisodeRawScript | undefined {
  return episodes
    .filter((episode) => episode.episodeIndex === episodeIndex)
    .sort((a, b) => compareScores(episodeRawScriptScore(a), episodeRawScriptScore(b)))[0];
}

export function deduplicateEpisodeRawScripts(episodes: EpisodeRawScript[]): EpisodeRawScript[] {
  const byIndex = new Map<number, EpisodeRawScript>();
  for (const episode of episodes) {
    const previous = byIndex.get(episode.episodeIndex);
    if (!previous || compareScores(episodeRawScriptScore(episode), episodeRawScriptScore(previous)) < 0) {
      byIndex.set(episode.episodeIndex, episode);
    }
  }
  return [...byIndex.values()].sort((a, b) => a.episodeIndex - b.episodeIndex);
}

function scriptEpisodeScore(episode: Episode): [number, number, number] {
  return [
    Array.isArray(episode.sceneIds) ? episode.sceneIds.length : 0,
    episode.description?.length || 0,
    isGenericEpisodeTitle(episode.title) ? 0 : 1,
  ];
}

export function selectMostCompleteScriptEpisode(
  episodes: Episode[],
  episodeIndex: number,
): Episode | undefined {
  return episodes
    .filter((episode) => episode.index === episodeIndex)
    .sort((a, b) => compareScores(scriptEpisodeScore(a), scriptEpisodeScore(b)))[0];
}

function deduplicateScriptEpisodes(episodes: Episode[]): Episode[] {
  const byIndex = new Map<number, Episode>();
  for (const episode of episodes) {
    const previous = byIndex.get(episode.index);
    if (!previous || compareScores(scriptEpisodeScore(episode), scriptEpisodeScore(previous)) < 0) {
      byIndex.set(episode.index, episode);
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

export interface NormalizedScriptBundle {
  episodeRawScripts: EpisodeRawScript[];
  scriptData: ScriptData | null;
  shots: Shot[];
  changed: boolean;
}

/**
 * 修复历史数据中被错误挂到第一集的场景归属。
 *
 * 场景名称由导入器生成时带有“集号-场号”前缀（如 2-6），新导入/补全的
 * 场景 ID 也带有 scene_ep2_ 前缀。优先使用这些稳定标记，无法判断时保留
 * 原有 episode.sceneIds 归属，避免把用户手动创建的场景误分集。
 */
export function repairEpisodeSceneIds(scriptData: ScriptData): ScriptData {
  const episodes = Array.isArray(scriptData.episodes) ? scriptData.episodes : [];
  if (episodes.length === 0 || !Array.isArray(scriptData.scenes)) return scriptData;

  const episodeByIndex = new Map(episodes.map((episode) => [episode.index, episode]));
  const originalOwnerBySceneId = new Map<string, Episode['index']>();
  for (const episode of episodes) {
    for (const sceneId of episode.sceneIds || []) {
      originalOwnerBySceneId.set(sceneId, episode.index);
    }
  }

  const repairedIds = new Map<Episode['index'], string[]>();
  for (const episode of episodes) repairedIds.set(episode.index, []);

  for (const scene of scriptData.scenes) {
    const nameMatch = scene.name?.match(/^\s*(\d+)\s*[-－—]\s*\d+(?:\s|$)/u);
    const idMatch = scene.id.match(/^scene_ep(\d+)(?:_|$)/i);
    const inferredIndex = Number(nameMatch?.[1] || idMatch?.[1]);
    const ownerIndex = episodeByIndex.has(inferredIndex)
      ? inferredIndex
      : originalOwnerBySceneId.get(scene.id);
    if (ownerIndex == null) continue;
    const ids = repairedIds.get(ownerIndex);
    if (ids && !ids.includes(scene.id)) ids.push(scene.id);
  }

  const nextEpisodes = episodes.map((episode) => ({
    ...episode,
    sceneIds: repairedIds.get(episode.index) || [],
  }));
  const changed = nextEpisodes.some((episode, index) =>
    episode.sceneIds.length !== episodes[index].sceneIds.length ||
    episode.sceneIds.some((sceneId, sceneIndex) => sceneId !== episodes[index].sceneIds[sceneIndex]),
  );

  return changed ? { ...scriptData, episodes: nextEpisodes } : scriptData;
}

/** 清理历史重复分集及其不再被有效集引用的场景、分镜。 */
export function normalizeScriptBundle(
  scriptData: ScriptData | null,
  episodeRawScripts: EpisodeRawScript[],
  shots: Shot[],
): NormalizedScriptBundle {
  const deduplicatedRawScripts = deduplicateEpisodeRawScripts(episodeRawScripts || []);
  if (!scriptData) {
    return {
      episodeRawScripts: deduplicatedRawScripts,
      scriptData,
      shots,
      changed: deduplicatedRawScripts.length !== (episodeRawScripts || []).length,
    };
  }

  const episodes = deduplicateScriptEpisodes(scriptData.episodes || []);
  const validEpisodeIds = new Set(episodes.map((episode) => episode.id));
  const validSceneIds = new Set(episodes.flatMap((episode) => episode.sceneIds || []));
  const scenes = (scriptData.scenes || []).filter((scene) => validSceneIds.has(scene.id));
  const normalizedShots = (shots || []).filter(
    (shot) => Boolean(shot.episodeId) && validEpisodeIds.has(shot.episodeId as string) && validSceneIds.has(shot.sceneRefId),
  );
  const episodesWithShots = new Set(normalizedShots.map((shot) => shot.episodeId));
  const normalizedRawScripts = deduplicatedRawScripts.map((rawScript) => {
    const episode = episodes.find((item) => item.index === rawScript.episodeIndex);
    if (
      (rawScript.shotGenerationStatus === 'completed' || rawScript.shotGenerationStatus === 'generating') &&
      episode &&
      !episodesWithShots.has(episode.id)
    ) {
      return { ...rawScript, shotGenerationStatus: 'idle' as const };
    }
    return rawScript;
  });

  const changed =
    normalizedRawScripts.length !== (episodeRawScripts || []).length ||
    normalizedRawScripts.some((episode, index) => episode.shotGenerationStatus !== episodeRawScripts[index]?.shotGenerationStatus) ||
    episodes.length !== (scriptData.episodes || []).length ||
    scenes.length !== (scriptData.scenes || []).length ||
    normalizedShots.length !== (shots || []).length;

  const normalizedScriptData = repairEpisodeSceneIds({ ...scriptData, episodes, scenes });
  const membershipChanged = normalizedScriptData.episodes.some((episode, index) => {
    const previous = episodes[index];
    return !previous ||
      episode.sceneIds.length !== previous.sceneIds.length ||
      episode.sceneIds.some((sceneId, sceneIndex) => sceneId !== previous.sceneIds[sceneIndex]);
  });

  return {
    episodeRawScripts: normalizedRawScripts,
    scriptData: normalizedScriptData,
    shots: normalizedShots,
    changed: changed || membershipChanged,
  };
}
