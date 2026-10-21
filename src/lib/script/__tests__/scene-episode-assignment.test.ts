import { describe, expect, it } from 'vitest';
import { repairEpisodeSceneAssignments } from '@/lib/script/scene-episode-assignment';
import type { ScriptData } from '@/types/script';

function createScriptData(): ScriptData {
  return {
    title: '测试剧',
    language: '中文',
    characters: [],
    scenes: [
      { id: 'scene_1', name: '1-1 城市出租屋', location: '城市出租屋', time: 'night', atmosphere: '紧张' },
      { id: 'scene_2', name: '2-5 灵堂', location: '灵堂', time: 'day', atmosphere: '肃穆' },
      { id: 'scene_3', name: '3-8 屋后', location: '屋后', time: 'night', atmosphere: '神秘' },
    ],
    episodes: [
      { id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1', 'scene_2', 'scene_3'] },
      { id: 'ep_2', index: 2, title: '第2集', sceneIds: [] },
      { id: 'ep_3', index: 3, title: '第3集', sceneIds: [] },
    ],
    storyParagraphs: [],
  };
}

describe('scene episode assignment repair', () => {
  it('moves scenes back to the episode encoded by their stable scene name', () => {
    const repaired = repairEpisodeSceneAssignments(createScriptData());

    expect(repaired.episodes[0].sceneIds).toEqual(['scene_1']);
    expect(repaired.episodes[1].sceneIds).toEqual(['scene_2']);
    expect(repaired.episodes[2].sceneIds).toEqual(['scene_3']);
  });

  it('does not duplicate scenes or discard scenes without an inferable episode', () => {
    const data = createScriptData();
    data.scenes.push({ id: 'scene_unknown', name: '未知地点', location: '未知地点', time: 'day', atmosphere: '平静' });
    data.episodes[0].sceneIds.push('scene_unknown');

    const repaired = repairEpisodeSceneAssignments(data);
    const allSceneIds = repaired.episodes.flatMap(episode => episode.sceneIds);

    expect(allSceneIds).toHaveLength(data.scenes.length);
    expect(new Set(allSceneIds).size).toBe(data.scenes.length);
    expect(allSceneIds).toContain('scene_unknown');
  });

  it('assigns unique ids when AI returns duplicate scene records', () => {
    const data = createScriptData();
    data.scenes[1] = { ...data.scenes[1], id: 'scene_2', name: '1-2 灵堂' };
    data.scenes.push({ ...data.scenes[1], name: '1-3 灵堂' });
    data.episodes[0].sceneIds = ['scene_1', 'scene_2', 'scene_2'];

    const repaired = repairEpisodeSceneAssignments(data);
    const ids = repaired.scenes.map(scene => scene.id);

    expect(ids).toEqual(['scene_1', 'scene_2', 'scene_3', 'scene_2_2']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(repaired.episodes[0].sceneIds).toEqual(['scene_1', 'scene_2', 'scene_2_2']);
  });
});

describe('scene id normalization remap', () => {
  it('disambiguates duplicate scene ids and keeps the first occurrence untouched', async () => {
    const { repairEpisodeSceneAssignmentsWithRemap } = await import('@/lib/script/scene-episode-assignment');
    // provider 侧重复 id（ai-scene-finder 用 scene_<Date.now()>，同毫秒即撞）是这条归一化存在的理由
    const duplicated = {
      title: 't',
      language: '中文',
      characters: [],
      episodes: [
        { id: 'ep_1', index: 1, title: '第一集', description: '', sceneIds: ['scene_1'] },
        { id: 'ep_2', index: 2, title: '第二集', description: '', sceneIds: ['scene_1'] },
      ],
      scenes: [
        { id: 'scene_1', episodeIndex: 1, name: '1-1 灵堂', location: '灵堂', time: 'night', atmosphere: 'a' },
        { id: 'scene_1', episodeIndex: 2, name: '2-1 灵堂', location: '灵堂', time: 'night', atmosphere: 'a' },
      ],
      storyParagraphs: [],
    } as unknown as import('@/types/script').ScriptData;

    const { data, sceneIdRemap } = repairEpisodeSceneAssignmentsWithRemap(duplicated);
    expect(data.scenes.map(s => s.id)).toEqual(['scene_1', 'scene_1_2']);
    // 首个出现者始终保留原 id，所以既有的 sceneRefId 引用天然仍然有效 ——
    // remap 为空即代表「没有任何引用需要改写」，这正是分镜不需要重映射的原因。
    expect(sceneIdRemap.size).toBe(0);
    expect(data.episodes.map(e => e.sceneIds)).toEqual([['scene_1'], ['scene_1_2']]);
  });

  it('reports an empty remap for a clean project', async () => {
    const { repairEpisodeSceneAssignmentsWithRemap } = await import('@/lib/script/scene-episode-assignment');
    const clean = {
      title: 't', language: '中文', characters: [],
      episodes: [{ id: 'ep_1', index: 1, title: '第一集', description: '', sceneIds: ['scene_1'] }],
      scenes: [{ id: 'scene_1', episodeIndex: 1, name: '1-1 灵堂', location: '灵堂', time: 'night', atmosphere: 'a' }],
      storyParagraphs: [],
    } as unknown as import('@/types/script').ScriptData;
    expect(repairEpisodeSceneAssignmentsWithRemap(clean).sceneIdRemap.size).toBe(0);
  });
});
