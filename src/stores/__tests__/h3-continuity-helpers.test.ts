import { describe, expect, it } from 'vitest';
import { orderShotsForContinuity, getPreviousShot, type H3Shot } from '@/stores/h3-store';

function makeShot(overrides: Partial<Omit<H3Shot, 'id'>> & { id: string }): H3Shot {
  return {
    name: overrides.name || '镜头',
    mode: 'frames',
    firstFrameUrl: null,
    firstFrameHttpUrl: null,
    lastFrameUrl: null,
    lastFrameHttpUrl: null,
    refImages: [],
    refAudios: [],
    sourcePrompt: '',
    h3Prompt: '',
    promptStatus: 'idle',
    promptError: null,
    duration: 5,
    resolution: '768p竖',
    seed: null,
    videoStatus: 'idle',
    videoProgress: 0,
    videoUrl: null,
    videoError: null,
    videoMediaId: null,
    taskId: null,
    source: 'manual',
    createdAt: 0,
    ...overrides,
    id: overrides.id,
  };
}

describe('H3 continuity helpers', () => {
  it('orders director scenes by sourceSceneId and manual shots after them by createdAt', () => {
    const shots = [
      makeShot({ id: 'manual', source: 'manual', createdAt: 200 }),
      makeShot({ id: 'scene2', source: 'director', sourceSceneId: 2, createdAt: 1 }),
      makeShot({ id: 'scene1', source: 'director', sourceSceneId: 1, createdAt: 1 }),
    ];

    expect(orderShotsForContinuity(shots).map((s) => s.id)).toEqual(['scene1', 'scene2', 'manual']);
  });

  it('returns the previous shot in story order', () => {
    const shots = [
      makeShot({ id: 'a', source: 'director', sourceSceneId: 1 }),
      makeShot({ id: 'b', source: 'director', sourceSceneId: 2 }),
      makeShot({ id: 'c', source: 'director', sourceSceneId: 3 }),
    ];

    expect(getPreviousShot(shots, 'b')?.id).toBe('a');
    expect(getPreviousShot(shots, 'a')).toBeNull();
    expect(getPreviousShot(shots, 'missing')).toBeNull();
  });

  it('treats a later-inserted manual shot as the previous one when no director scenes exist', () => {
    const shots = [
      makeShot({ id: 'first', createdAt: 100 }),
      makeShot({ id: 'second', createdAt: 300 }),
      makeShot({ id: 'third', createdAt: 200 }),
    ];

    // 手动镜头按创建时间排序：first(100) → third(200) → second(300)
    expect(getPreviousShot(shots, 'second')?.id).toBe('third');
    expect(getPreviousShot(shots, 'third')?.id).toBe('first');
  });
});
