import { describe, it, expect } from 'vitest';
import { getH3ShotReadiness } from '../shot-readiness';
import type { H3Shot } from '@/stores/h3-store';

function makeShot(overrides: Partial<H3Shot> = {}): H3Shot {
  return {
    id: 'h3_1',
    name: '镜头 1',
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
    createdAt: 1,
    ...overrides,
  };
}

describe('getH3ShotReadiness', () => {
  it('detects missing last frame in frames mode', () => {
    const res = getH3ShotReadiness(makeShot({
      mode: 'frames',
      firstFrameUrl: 'data:image/png;base64,a',
      sourcePrompt: 'test prompt',
    }));
    expect(res.state).toBe('incomplete');
    expect(res.canGenerate).toBe(false);
    expect(res.missingReasons).toEqual(['缺尾帧']);
    expect(res.badgeLabel).toBe('缺尾帧');
    expect(res.primaryTabHint).toBe('assets');
  });

  it('detects missing prompt when frames are ready and points to prompt tab', () => {
    const res = getH3ShotReadiness(makeShot({
      mode: 'frames',
      firstFrameUrl: 'img1',
      lastFrameUrl: 'img2',
    }));
    expect(res.state).toBe('incomplete');
    expect(res.missingReasons).toEqual(['缺提示词']);
    expect(res.primaryTabHint).toBe('prompt');
  });

  it('marks frames shot ready when first frame, last frame, and h3Prompt exist', () => {
    const res = getH3ShotReadiness(makeShot({
      mode: 'frames',
      firstFrameUrl: 'img1',
      lastFrameUrl: 'img2',
      h3Prompt: 'A cinematic camera push in',
    }));
    expect(res.state).toBe('ready');
    expect(res.canGenerate).toBe(true);
    expect(res.badgeLabel).toBe('已改写·可生成');
  });

  it('detects missing ref images in omni mode', () => {
    const res = getH3ShotReadiness(makeShot({
      mode: 'omni',
      sourcePrompt: 'omni prompt',
    }));
    expect(res.state).toBe('incomplete');
    expect(res.missingReasons).toEqual(['缺参考图']);
  });

  it('marks completed when videoUrl is present', () => {
    const res = getH3ShotReadiness(makeShot({
      mode: 'omni',
      refImages: [{ id: 'r1', kind: 'image', dataUrl: 'img1', httpUrl: null }],
      h3Prompt: 'ok',
      videoStatus: 'completed',
      videoUrl: 'https://example.com/v.mp4',
    }));
    expect(res.state).toBe('completed');
    expect(res.badgeLabel).toBe('已出片');
    expect(res.primaryTabHint).toBe('review');
  });
});
