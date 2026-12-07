import { describe, it, expect } from 'vitest';
import { buildSplitScenesFromScript } from '../script-sync';
import type { ScriptData, Shot } from '@/types/script';
import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';

describe('buildSplitScenesFromScript', () => {
  const scriptData: ScriptData = {
    title: '同步测试剧',
    language: 'zh',
    characters: [
      { id: 'c1', name: '林婉', characterLibraryId: 'lib_c1' },
      { id: 'c2', name: '顾辰' },
    ],
    scenes: [
      { id: 's1', name: '书房', location: '老宅书房', time: '夜', atmosphere: '静谧' },
      { id: 's2', name: '天台', location: '高楼天台', time: '黄昏', atmosphere: '辽阔' },
    ],
    episodes: [
      { id: 'ep1', index: 1, title: '第1集', sceneIds: ['s1'] },
      { id: 'ep2', index: 2, title: '第2集', sceneIds: ['s2'] },
    ],
  } as ScriptData;

  const shots: Shot[] = [
    {
      id: 'sh1',
      sceneRefId: 's1',
      index: 1,
      actionSummary: '林婉翻开旧相册',
      visualDescription: '暖黄台灯下林婉翻开相册',
      imagePrompt: 'warm desk lamp, Lin Wan opens album',
      videoPrompt: 'slow push in',
      characterIds: ['c1'],
      characterNames: ['顾辰'],
      duration: 6,
    } as Shot,
  ];

  const libraryCharacters: Character[] = [
    { id: 'lib_c1', name: '林婉', description: '', visualTraits: '', views: [], variations: [], createdAt: 1, updatedAt: 1 },
    { id: 'lib_c2', name: '顾辰', description: '', visualTraits: '', views: [], variations: [], createdAt: 1, updatedAt: 1 },
  ];

  const libraryScenes: Scene[] = [
    {
      id: 'lib_s1',
      name: '书房',
      location: '老宅书房',
      time: '夜',
      atmosphere: '静谧',
      scriptSceneId: 's1',
      referenceImage: 'local-image://study.png',
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'lib_s1_vp1',
      name: '书桌视角',
      location: '老宅书房',
      time: '夜',
      atmosphere: '静谧',
      parentSceneId: 'lib_s1',
      isViewpointVariant: true,
      viewpointId: 'vp_desk',
      viewpointName: '书桌特写',
      shotIds: ['sh1'],
      referenceImage: 'local-image://study-desk.png',
      createdAt: 2,
      updatedAt: 2,
    },
  ];

  it('maps characters, matches scene viewpoints, and creates fallback for shotless scenes', () => {
    const result = buildSplitScenesFromScript({
      scriptData,
      shots,
      libraryCharacters,
      libraryScenes,
    });

    expect(result.scenes).toHaveLength(2);
    expect(result.scenes[0].characterIds).toEqual(['lib_c1', 'lib_c2']);
    expect(result.scenes[0].sceneLibraryId).toBe('lib_s1_vp1');
    expect(result.scenes[0].viewpointId).toBe('vp_desk');
    expect(result.scenes[0].sceneReferenceImage).toBe('local-image://study-desk.png');
    expect(result.scenes[0].duration).toBe(6);

    // Scene s2 has no shots -> fallback scene entry
    expect(result.scenes[1].sceneName).toBe('天台');
    expect(result.matchedSceneCount).toBe(1);
    expect(result.matchedCharacterShots).toBe(1);
  });

  it('filters scenes by activeEpisodeIndex when provided', () => {
    const result = buildSplitScenesFromScript({
      scriptData,
      shots,
      libraryCharacters,
      libraryScenes,
      activeEpisodeIndex: 1,
    });

    expect(result.scenes).toHaveLength(1);
    expect(result.scenes[0].sceneName).toBe('书桌特写');
  });
});
