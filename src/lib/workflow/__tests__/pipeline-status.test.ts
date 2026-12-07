import { describe, it, expect } from 'vitest';
import { computeProjectPipelineStatus } from '../pipeline-status';
import type { ScriptData, Shot } from '@/types/script';
import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';
import type { SplitScene } from '@/stores/director-store';
import type { ShotGroup } from '@/stores/sclass-store';
import type { H3Shot } from '@/stores/h3-store';

function makeScriptData(): ScriptData {
  return {
    title: '测试短剧',
    language: 'zh',
    characters: [
      { id: 'c1', name: '林婉', role: '女主' },
      { id: 'c2', name: '顾辰', role: '男主' },
    ],
    scenes: [
      { id: 's1', name: '咖啡厅', location: '城市咖啡厅', time: '白天', atmosphere: '温暖' },
      { id: 's2', name: '雨夜街头', location: '市中心街道', time: '夜晚', atmosphere: '紧张' },
    ],
    episodes: [
      { id: 'ep1', index: 1, title: '第1集', sceneIds: ['s1'] },
      { id: 'ep2', index: 2, title: '第2集', sceneIds: ['s2'] },
    ],
  } as ScriptData;
}

function makeShots(): Shot[] {
  return [
    {
      id: 'sh1',
      sceneRefId: 's1',
      index: 1,
      actionSummary: '林婉推门走进咖啡厅',
      imagePrompt: 'Lin Wan enters cafe',
      videoPrompt: 'camera pans slowly',
      characterIds: ['c1'],
    },
    {
      id: 'sh2',
      sceneRefId: 's2',
      index: 2,
      actionSummary: '顾辰在雨中奔跑',
      characterIds: ['c2'],
    },
  ] as Shot[];
}

describe('computeProjectPipelineStatus', () => {
  it('returns not_started and recommends importing script on empty project', () => {
    const status = computeProjectPipelineStatus({
      scriptData: null,
      shots: [],
      episodeRawScripts: [],
      activeEpisodeIndex: null,
      libraryCharacters: [],
      libraryScenes: [],
      directorSplitScenes: [],
      sclassShotGroups: [],
      h3Shots: [],
      timelineClips: [],
    });

    expect(status.hasScript).toBe(false);
    expect(status.overallProgress).toBe(0);
    expect(status.nextAction.targetTab).toBe('script');
    expect(status.canExport).toBe(false);
  });

  it('tracks missing characters and scenes accurately after script import', () => {
    const status = computeProjectPipelineStatus({
      scriptData: makeScriptData(),
      shots: makeShots(),
      episodeRawScripts: [],
      activeEpisodeIndex: null,
      libraryCharacters: [
        { id: 'lc1', name: '林婉', description: '', visualTraits: '', views: [], variations: [], thumbnailUrl: 'data:image/png;base64,abc', createdAt: 1, updatedAt: 1 } as Character,
      ],
      libraryScenes: [],
      directorSplitScenes: [],
      sclassShotGroups: [],
      h3Shots: [],
      timelineClips: [],
    });

    expect(status.hasScript).toBe(true);
    expect(status.scriptShotCount).toBe(2);
    expect(status.calibratedShotCount).toBe(1);
    expect(status.readyCharacterCount).toBe(1);
    expect(status.missingCharacterCount).toBe(1);
    expect(status.missingSceneCount).toBe(2);
    expect(status.nextAction.targetTab).toBe('characters');
  });

  it('aggregates videos across Director, S-Class, and H3 and unlocks export', () => {
    const status = computeProjectPipelineStatus({
      scriptData: makeScriptData(),
      shots: makeShots(),
      episodeRawScripts: [],
      activeEpisodeIndex: null,
      libraryCharacters: [
        { id: 'lc1', name: '林婉', description: '', visualTraits: '', views: [], variations: [], thumbnailUrl: 'img1', createdAt: 1, updatedAt: 1 } as Character,
        { id: 'lc2', name: '顾辰', description: '', visualTraits: '', views: [], variations: [], thumbnailUrl: 'img2', createdAt: 1, updatedAt: 1 } as Character,
      ],
      libraryScenes: [
        { id: 'ls1', name: '咖啡厅', location: '城市咖啡厅', time: '白天', atmosphere: '温暖', referenceImage: 'img1', createdAt: 1, updatedAt: 1 } as Scene,
        { id: 'ls2', name: '雨夜街头', location: '市中心街道', time: '夜晚', atmosphere: '紧张', referenceImage: 'img2', createdAt: 1, updatedAt: 1 } as Scene,
      ],
      directorSplitScenes: [
        { id: 0, videoUrl: 'https://example.com/d1.mp4', videoStatus: 'completed', imageDataUrl: 'img' } as unknown as SplitScene,
      ],
      sclassShotGroups: [
        { id: 'g1', name: '组1', videoUrl: 'https://example.com/s1.mp4', videoStatus: 'completed' } as ShotGroup,
      ],
      h3Shots: [
        { id: 'h1', name: 'H3-1', videoUrl: 'https://example.com/h1.mp4', videoStatus: 'completed' } as H3Shot,
      ],
      timelineClips: [],
    });

    expect(status.totalProductionVideoCount).toBe(3);
    expect(status.exportableVideoCount).toBe(3);
    expect(status.canExport).toBe(true);
    expect(status.overallProgress).toBe(100);
    expect(status.nextAction.targetTab).toBe('export');
  });

  it('scopes scene and shot counts when activeEpisodeIndex is set', () => {
    const status = computeProjectPipelineStatus({
      scriptData: makeScriptData(),
      shots: makeShots(),
      episodeRawScripts: [],
      activeEpisodeIndex: 1,
      libraryCharacters: [],
      libraryScenes: [],
      directorSplitScenes: [],
      sclassShotGroups: [],
      h3Shots: [],
      timelineClips: [],
    });

    expect(status.scriptSceneCount).toBe(1);
    expect(status.scriptShotCount).toBe(1);
  });
});
