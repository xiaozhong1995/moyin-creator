import { describe, expect, it } from 'vitest';
import {
  deduplicateEpisodeRawScripts,
  normalizeScriptBundle,
  repairEpisodeSceneIds,
  selectMostCompleteEpisodeRawScript,
} from '@/lib/script/episode-normalizer';

const rawEpisode = (episodeIndex: number, sceneCount: number, rawLength: number, title = `第${episodeIndex}集`) => ({
  episodeIndex,
  title,
  rawContent: 'x'.repeat(rawLength),
  scenes: Array.from({ length: sceneCount }, (_, index) => ({
    sceneHeader: `${episodeIndex}-${index + 1} 日 内 车内`,
    characters: [],
    content: 'content',
    dialogues: [],
    actions: [],
    subtitles: [],
  })),
  shotGenerationStatus: 'idle' as const,
});

describe('episode-normalizer', () => {
  it('keeps the most complete duplicate episode', () => {
    const short = rawEpisode(1, 1, 100);
    const complete = rawEpisode(1, 6, 500, '第1集：完整标题');

    expect(deduplicateEpisodeRawScripts([short, complete])).toEqual([complete]);
    expect(selectMostCompleteEpisodeRawScript([short, complete], 1)).toBe(complete);
  });

  it('removes scenes and shots attached to a discarded duplicate episode', () => {
    const scriptData = {
      title: '测试',
      language: '中文',
      characters: [],
      episodes: [
        { id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_short'] },
        { id: 'ep_1', index: 1, title: '第1集：完整标题', sceneIds: ['scene_1', 'scene_2'] },
      ],
      scenes: [
        { id: 'scene_short', location: '车内', time: 'day', atmosphere: '平静' },
        { id: 'scene_1', location: '车内', time: 'day', atmosphere: '平静' },
        { id: 'scene_2', location: '车内', time: 'day', atmosphere: '平静' },
      ],
      storyParagraphs: [],
    };
    const short = rawEpisode(1, 1, 100);
    const complete = rawEpisode(1, 2, 300, '第1集：完整标题');
    const result = normalizeScriptBundle(scriptData, [short, complete], [
      { id: 'shot_short', episodeId: 'ep_1', sceneRefId: 'scene_short' } as any,
      { id: 'shot_1', episodeId: 'ep_1', sceneRefId: 'scene_1' } as any,
    ]);

    expect(result.scriptData?.episodes).toHaveLength(1);
    expect(result.scriptData?.episodes[0].sceneIds).toEqual(['scene_1', 'scene_2']);
    expect(result.scriptData?.scenes.map((scene) => scene.id)).toEqual(['scene_1', 'scene_2']);
    expect(result.shots.map((shot) => shot.id)).toEqual(['shot_1']);
  });

  it('repairs scenes incorrectly assigned to episode one using scene prefixes', () => {
    const scriptData = {
      title: '测试',
      language: '中文',
      characters: [],
      episodes: [
        { id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1', 'scene_2', 'scene_3'] },
        { id: 'ep_2', index: 2, title: '第2集', sceneIds: [] },
        { id: 'ep_3', index: 3, title: '第3集', sceneIds: [] },
      ],
      scenes: [
        { id: 'scene_1', name: '1-1 城市出租屋', location: '城市出租屋', time: 'night', atmosphere: '平静' },
        { id: 'scene_2', name: '2-6 灵堂', location: '灵堂', time: 'night', atmosphere: '阴森' },
        { id: 'scene_3', name: '3-10 灵堂', location: '灵堂', time: 'night', atmosphere: '阴森' },
      ],
      storyParagraphs: [],
    };

    const repaired = repairEpisodeSceneIds(scriptData);
    expect(repaired.episodes.map((episode) => episode.sceneIds)).toEqual([
      ['scene_1'],
      ['scene_2'],
      ['scene_3'],
    ]);
  });
});
