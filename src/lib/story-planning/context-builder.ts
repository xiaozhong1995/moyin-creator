import type { ScriptProjectData } from '@/stores/script-store';
import type { EpisodeRawScript, SceneRawContent } from '@/types/script';
import { getMemoryContext } from '@/lib/memory/memory-context';
import { useNovelEventStore } from '@/stores/novel-event-store';
import type { PlanningSceneInput } from './types';

/**
 * Return the original episode source when available. AI direct parsing only
 * creates ScriptData, so synthesize the minimum source shape needed by the
 * planning pipeline from its structured scenes in that case.
 */
export function getEpisodePlanningSource(
  project: ScriptProjectData,
  episodeIndex: number,
): EpisodeRawScript | undefined {
  const existing = project.episodeRawScripts.find(item => item.episodeIndex === episodeIndex);
  if (existing) return existing;

  const scriptData = project.scriptData;
  const episode = scriptData?.episodes.find(item => item.index === episodeIndex);
  if (!scriptData || !episode) return undefined;

  const episodeScenes = scriptData.scenes.filter(scene =>
    episode.sceneIds.includes(scene.id) || scene.episodeIndex === episodeIndex
  );
  const rawScenes: SceneRawContent[] = episodeScenes.map((scene, index) => {
    const paragraphText = scriptData.storyParagraphs
      .filter(paragraph => paragraph.sceneRefId === scene.id)
      .map(paragraph => paragraph.text)
      .filter(Boolean)
      .join('\n');
    const content = scene.sourceContent || paragraphText || [
      scene.location,
      scene.atmosphere,
      scene.notes,
    ].filter(Boolean).join('；');

    return {
      sceneHeader: scene.sourceHeader || scene.name || `${episodeIndex}-${index + 1} ${scene.location}`,
      characters: [],
      content,
      dialogues: [],
      actions: [],
      subtitles: [],
      timeOfDay: scene.time,
    };
  });

  return {
    episodeIndex,
    title: episode.title,
    synopsis: episode.description,
    rawContent: rawScenes.map(scene => `${scene.sceneHeader}\n${scene.content}`).join('\n\n'),
    scenes: rawScenes,
    shotGenerationStatus: 'idle',
  };
}

export function buildEpisodePlanningContext(projectId: string, project: ScriptProjectData, episodeIndex: number): PlanningSceneInput[] {
  if (!project.scriptData) throw new Error('剧本数据不存在');
  const episode = project.scriptData.episodes.find(item => item.index === episodeIndex);
  const rawEpisode = getEpisodePlanningSource(project, episodeIndex);
  if (!episode || !rawEpisode) throw new Error('找不到目标集');
  const scriptData = project.scriptData;
  const confirmedEventSummaries = useNovelEventStore.getState().getConfirmedProject()
    .map(event => event.title + '：' + event.action);
  const scenes = scriptData.scenes.filter(scene => episode.sceneIds.includes(scene.id));
  return scenes.map((scene, index) => ({
    projectId,
    scene,
    rawScene: rawEpisode.scenes[index] || {
      sceneHeader: scene.location,
      characters: [],
      content: '',
      dialogues: [],
      actions: [],
      subtitles: [],
    },
    characters: scriptData.characters,
    episodeIndex,
    episodeTitle: episode.title,
    episodeSynopsis: rawEpisode.synopsis || '',
    keyEvents: [...(rawEpisode.keyEvents || []), ...confirmedEventSummaries],
    projectBackground: {
      title: project.projectBackground?.title || scriptData.title || '未命名剧本',
      genre: project.projectBackground?.genre || scriptData.genre,
      era: project.projectBackground?.era,
      outline: project.projectBackground?.outline,
      worldSetting: project.projectBackground?.worldSetting,
      themes: project.projectBackground?.themes,
    },
    memory: getMemoryContext({
      projectId,
      taskType: 'scene',
      sceneId: scene.id,
      episodeIndex,
      tokenBudget: 1200,
    }),
  }));
}
