import { describe, expect, it } from 'vitest';
import { buildAutoRefCandidates, type CharacterLike, type SceneLike } from '@/lib/h3/ref-asset-candidates';

const character = (overrides: Partial<CharacterLike> = {}): CharacterLike => ({
  id: 'char_lin',
  name: '林舟',
  appearance: '二十五岁，短发，深色风衣',
  views: [{ imageBase64: 'data:image/png;base64,CHAR' }],
  variations: [
    { id: 'var_rain', name: '雨夜装', visualPromptZh: '湿透的风衣', referenceImage: 'data:image/png;base64,VAR' },
  ],
  ...overrides,
});

const scene = (overrides: Partial<SceneLike> = {}): SceneLike => ({
  id: 'scene_hall',
  name: '灵堂',
  location: '挂着白色挽幛的堂屋',
  time: '夜',
  atmosphere: '压抑',
  referenceImageBase64: 'data:image/png;base64,SCENE',
  ...overrides,
});

describe('H3 auto reference candidates', () => {
  it('orders identity images before scene images and frames', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character()],
      sceneIds: ['scene_hall'],
      scenes: [scene()],
      firstFrame: { dataUrl: 'data:image/png;base64,FIRST' },
      lastFrame: { dataUrl: 'data:image/png;base64,LAST' },
    });

    expect(candidates.map(item => item.role)).toEqual(['character', 'scene', 'frame', 'frame']);
    expect(candidates.map(item => item.source)).toEqual(['character', 'scene', 'frame', 'frame']);
  });

  it('prefers the assigned wardrobe variation over the base look', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      variationMap: { char_lin: 'var_rain' },
      characters: [character()],
      scenes: [],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].dataUrl).toContain('VAR');
    expect(candidates[0].description).toContain('雨夜装');
    expect(candidates[0].role).toBe('character');
  });

  it('falls back to the base look when the referenced variation has no image', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      variationMap: { char_lin: 'var_missing' },
      characters: [character()],
      scenes: [],
    });

    expect(candidates[0].dataUrl).toContain('CHAR');
    expect(candidates[0].description).toContain('基础形象');
  });

  it('skips characters and scenes that have no image instead of inventing one', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin', 'char_no_image'],
      characters: [character(), { id: 'char_no_image', name: '群演' }],
      sceneIds: ['scene_no_image'],
      scenes: [scene({ id: 'scene_no_image', name: '空场景', referenceImageBase64: undefined, referenceImage: undefined })],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].fileName).toBe('林舟-基础形象');
  });

  it('deduplicates the same image referenced by two sources', () => {
    // 同一个镜头里首帧图恰好就是角色基础图时，不应该占两个参考配额
    const shared = 'data:image/png;base64,SHARED';
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character({ views: [{ imageBase64: shared }] })],
      scenes: [],
      firstFrame: { dataUrl: shared },
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].role).toBe('character');
  });

  it('caps at the model limit and reports how many were dropped', () => {
    const characters = Array.from({ length: 12 }, (_, index) => character({
      id: `char_${index}`,
      name: `角色${index}`,
      views: [{ imageBase64: `data:image/png;base64,C${index}` }],
      variations: [],
    }));
    const { candidates, skipped } = buildAutoRefCandidates({
      characterIds: characters.map(item => item.id),
      characters,
      scenes: [],
    });

    expect(candidates).toHaveLength(9);
    expect(skipped).toBe(3);
  });

  it('can omit frames for callers that only want identity and environment references', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character()],
      scenes: [],
      firstFrame: { dataUrl: 'data:image/png;base64,FIRST' },
      includeFrames: false,
    });

    expect(candidates.map(item => item.source)).toEqual(['character']);
  });

  it('returns nothing when the shot has no linked library assets', () => {
    const { candidates, skipped } = buildAutoRefCandidates({ characters: [character()], scenes: [scene()] });
    expect(candidates).toEqual([]);
    expect(skipped).toBe(0);
  });

  it('puts the previous shot tail frame first as the continuity anchor', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character()],
      sceneIds: ['scene_hall'],
      scenes: [scene()],
      firstFrame: { dataUrl: 'data:image/png;base64,FIRST' },
      lastFrame: { dataUrl: 'data:image/png;base64,LAST' },
      prevShotLastFrame: { dataUrl: 'data:image/png;base64,PREV_TAIL' },
      prevShotLastFrameDescription: '女主转身离开',
      prevShotName: '分镜 3·离别',
    });

    // 承接锚点必须排在参考图最前（ref_image_0，权重最大）
    expect(candidates[0].role).toBe('prev-frame');
    expect(candidates[0].source).toBe('frame');
    expect(candidates[0].dataUrl).toContain('PREV_TAIL');
    expect(candidates[0].description).toContain('承接锚点');
    expect(candidates[0].description).toContain('分镜 3·离别');
    expect(candidates.map(item => item.role)).toEqual(['prev-frame', 'character', 'scene', 'frame', 'frame']);
  });

  it('drops the prev-frame when frames are omitted entirely', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character()],
      scenes: [],
      prevShotLastFrame: { dataUrl: 'data:image/png;base64,PREV_TAIL' },
      includeFrames: false,
    });

    expect(candidates.map(item => item.role)).not.toContain('prev-frame');
  });

  it('deduplicates a prev tail frame that equals the current first frame', () => {
    // 导演台级联（prev-scene-cascade）时上一镜尾帧 == 本镜首帧：只保留一个，prev-frame 在前
    const shared = 'data:image/png;base64,SHARED';
    const { candidates } = buildAutoRefCandidates({
      characters: [],
      scenes: [],
      firstFrame: { dataUrl: shared },
      prevShotLastFrame: { dataUrl: shared },
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].role).toBe('prev-frame');
  });

  it('skips the prev-frame when the previous shot has no tail frame', () => {
    const { candidates } = buildAutoRefCandidates({
      characterIds: ['char_lin'],
      characters: [character()],
      scenes: [],
      prevShotLastFrame: null,
      prevShotLastFrameDescription: '女主转身离开',
    });

    expect(candidates.map(item => item.role)).not.toContain('prev-frame');
  });
});
