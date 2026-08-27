import type { Shot } from '@/types/script';
import type { AnalyzedViewpoint, ViewpointAnalysisOptions } from './viewpoint-analyzer';
import { analyzeMultipleScenesViewpoints } from './viewpoint-analyzer';
import { useScriptStore } from '@/stores/script-store';

export function mapViewpointsToScene(viewpoints: AnalyzedViewpoint[], shots: Array<Pick<Shot, 'id'>>) {
  return viewpoints.map((viewpoint, gridIndex) => ({
    id: viewpoint.id,
    name: viewpoint.name,
    nameEn: viewpoint.nameEn,
    shotIds: viewpoint.shotIndexes.map(index => shots[index - 1]?.id).filter((id): id is string => Boolean(id)),
    keyProps: viewpoint.keyProps,
    gridIndex,
  }));
}

export async function analyzeApprovedEpisodeViewpoints(projectId: string, episodeIndex: number): Promise<void> {
  const store = useScriptStore.getState();
  const project = store.projects[projectId];
  const episode = project?.scriptData?.episodes.find(item => item.index === episodeIndex);
  const rawEpisode = project?.episodeRawScripts.find(item => item.episodeIndex === episodeIndex);
  if (!project?.scriptData || !episode || !rawEpisode) throw new Error('视角分析缺少目标集数据');
  const scenes = project.scriptData.scenes.filter(scene => episode.sceneIds.includes(scene.id));
  const sceneShots = scenes
    .map(scene => ({ scene, shots: project.shots.filter(shot => shot.sceneRefId === scene.id) }))
    .filter(item => item.shots.length > 0);
  const options: ViewpointAnalysisOptions = {
    episodeSynopsis: rawEpisode.synopsis,
    keyEvents: rawEpisode.keyEvents,
    title: project.projectBackground?.title,
    genre: project.projectBackground?.genre,
    era: project.projectBackground?.era,
    worldSetting: project.projectBackground?.worldSetting,
  };
  const results = await analyzeMultipleScenesViewpoints(sceneShots, options);
  store.setScriptData(projectId, {
    ...project.scriptData,
    scenes: project.scriptData.scenes.map(scene => {
      const result = results.get(scene.id);
      const matching = sceneShots.find(item => item.scene.id === scene.id);
      return result && matching ? { ...scene, viewpoints: mapViewpointsToScene(result.viewpoints, matching.shots) } : scene;
    }),
  });
}
