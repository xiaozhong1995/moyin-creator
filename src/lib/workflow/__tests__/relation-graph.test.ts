import { describe, it, expect } from 'vitest';
import { buildRelationGraph, computeDropBindingPatch } from '../relation-graph';
import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';
import type { SplitScene } from '@/stores/director-store';
import type { H3Shot } from '@/stores/h3-store';

describe('relation-graph', () => {
  const characters: Character[] = [
    {
      id: 'c1',
      name: '林婉',
      description: '',
      visualTraits: '',
      thumbnailUrl: 'img_linwan',
      views: [],
      variations: [
        { id: 'v1', name: '雨天装扮', visualPrompt: 'rain', referenceImage: 'img_rain' },
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  const scenes: Scene[] = [
    {
      id: 's1',
      name: '老码头',
      location: '黄浦江码头',
      time: '夜',
      atmosphere: '雨夜',
      referenceImage: 'img_dock',
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 's1_vp1',
      name: '跳板特写',
      location: '黄浦江码头',
      time: '夜',
      atmosphere: '雨夜',
      parentSceneId: 's1',
      isViewpointVariant: true,
      viewpointId: 'vp_plank',
      viewpointName: '跳板视角',
      referenceImage: 'img_plank',
      createdAt: 2,
      updatedAt: 2,
    },
  ];

  it('builds edges and usage counts across character variations and scene viewpoints', () => {
    const directorScenes: SplitScene[] = [
      {
        id: 0,
        sceneName: '码头开场',
        sceneLocation: '黄浦江码头',
        characterIds: ['c1'],
        characterVariationMap: { c1: 'v1' },
        sceneLibraryId: 's1',
        viewpointId: 'vp_plank',
        duration: 5,
        imageDataUrl: 'img_shot0',
      } as unknown as SplitScene,
      {
        id: 1,
        sceneName: '空镜',
        sceneLocation: '黄浦江码头',
        characterIds: [],
        duration: 4,
      } as unknown as SplitScene,
    ];

    const graph = buildRelationGraph({
      sourceMode: 'director',
      characters,
      scenes,
      props: [],
      directorScenes,
      h3Shots: [],
    });

    expect(graph.shots).toHaveLength(2);
    expect(graph.edges).toHaveLength(2);
    expect(graph.unlinkedShotCount).toBe(1);
    expect(graph.characterAssets[0].usageCount).toBe(1);
    expect(graph.characterAssets[0].children?.[0].usageCount).toBe(1);
    expect(graph.sceneAssets[0].usageCount).toBe(1);
    expect(graph.sceneAssets[0].children?.[0].usageCount).toBe(1);
  });

  it('supports H3 shot mode including prop bindings', () => {
    const h3Shots: H3Shot[] = [
      {
        id: 'h3_1',
        name: '镜头1',
        mode: 'frames',
        characterIds: ['c1'],
        sceneLibraryId: 's1',
        propIds: ['p1'],
        firstFrameUrl: 'f1',
        firstFrameHttpUrl: null,
        lastFrameUrl: 'f2',
        lastFrameHttpUrl: null,
        refImages: [],
        refAudios: [],
        sourcePrompt: 'test',
        h3Prompt: '',
        promptStatus: 'idle',
        promptError: null,
        duration: 5,
        resolution: '768p竖',
        seed: null,
        videoStatus: 'completed',
        videoProgress: 100,
        videoUrl: 'v1.mp4',
        videoError: null,
        videoMediaId: null,
        taskId: null,
        source: 'manual',
        createdAt: 1,
      },
    ];

    const graph = buildRelationGraph({
      sourceMode: 'h3',
      characters,
      scenes,
      props: [{ id: 'p1', name: '怀表', prompt: 'pocket watch', imageUrl: 'img_watch', folderId: null, createdAt: 1 }],
      directorScenes: [],
      h3Shots,
    });

    expect(graph.edges).toHaveLength(3);
    expect(graph.shots[0].hasVideo).toBe(true);
    expect(graph.propAssets[0].usageCount).toBe(1);
  });

  it('computes drop binding patches cleanly for variation and viewpoint drops', () => {
    const patch1 = computeDropBindingPatch(
      { characterIds: [] },
      { kind: 'character-variation', characterId: 'c1', variationId: 'v1', label: '林婉 · 雨天装扮' }
    );
    expect(patch1.characterIds).toEqual(['c1']);
    expect(patch1.characterVariationMap).toEqual({ c1: 'v1' });

    const patch2 = computeDropBindingPatch(
      { sceneLibraryId: 's1' },
      { kind: 'scene-viewpoint', sceneLibraryId: 's1', viewpointId: 'vp_plank', label: '老码头 · 跳板视角' }
    );
    expect(patch2.sceneLibraryId).toBe('s1');
    expect(patch2.viewpointId).toBe('vp_plank');
  });
});
