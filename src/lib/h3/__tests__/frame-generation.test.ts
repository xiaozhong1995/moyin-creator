import { describe, expect, it } from 'vitest';
import {
  buildH3CharacterContexts,
  buildH3KeyframePrompt,
  resolveSceneReferenceImage,
  type H3KeyframeCharacter,
} from '@/lib/h3/frame-generation';

const character = (overrides: Partial<H3KeyframeCharacter> = {}): H3KeyframeCharacter => ({
  id: 'char_lin',
  name: '林舟',
  appearance: '二十五岁，短发，深色风衣',
  visualTraits: 'short dark hair, dark trench coat',
  thumbnailUrl: 'data:image/png;base64,CHAR',
  variations: [
    {
      id: 'var_rain',
      name: '雨夜装',
      visualPromptZh: '湿透的风衣',
      referenceImage: 'data:image/png;base64,VAR',
    },
  ],
  ...overrides,
});

describe('H3 keyframe generation helpers', () => {
  it('builds character contexts with the wardrobe variation reference first', () => {
    const contexts = buildH3CharacterContexts([character()], ['char_lin'], { char_lin: 'var_rain' });

    expect(contexts).toHaveLength(1);
    expect(contexts[0].name).toBe('林舟');
    expect(contexts[0].referenceImages[0]).toContain('VAR');
    expect(contexts[0].identityNotes.join('; ')).toContain('湿透的风衣');
  });

  it('falls back to the base look when no variation is mapped', () => {
    const contexts = buildH3CharacterContexts([character()], ['char_lin'], {});

    expect(contexts[0].referenceImages[0]).toContain('CHAR');
    expect(contexts[0].identityNotes.join('; ')).toContain('短发');
  });

  it('skips unknown character ids instead of inventing one', () => {
    const contexts = buildH3CharacterContexts([character()], ['char_missing'], {});

    expect(contexts).toEqual([]);
  });

  it('builds a first-frame prompt with style anchor and identity lock', () => {
    const prompt = buildH3KeyframePrompt({
      target: 'first',
      sourcePrompt: '林舟推门走进灵堂',
      firstFrameDescription: '林舟站在灵堂门口，神色凝重',
      stylePrompt: 'Live-action, cinematic, teal-orange grade',
      characterContexts: [{ name: '林舟', identityNotes: ['短发，深色风衣'], referenceImages: [] }],
    });

    expect(prompt).toContain('林舟站在灵堂门口');
    expect(prompt).toContain('Style: Live-action, cinematic, teal-orange grade');
    expect(prompt).toContain('Exact scene cast: 林舟 only. Do not add any other person.');
    expect(prompt).toContain('Character identity lock:');
    expect(prompt).toContain('- 林舟: 短发，深色风衣.');
  });

  it('locks photorealistic 3D style against 2D reference-style leakage', () => {
    const prompt = buildH3KeyframePrompt({
      target: 'first',
      sourcePrompt: '道士站在牌楼下',
      stylePrompt: '(photorealistic 3D render:1.3), Unreal Engine 5, cinematic lighting',
      characterContexts: [],
    });
    expect(prompt).toContain('Visual style lock: photorealistic cinematic 3D render');
    expect(prompt).toContain('Do not convert the image to 2D animation');
  });

  it('derives a last-frame prompt from the source prompt as the ending freeze-frame', () => {
    const prompt = buildH3KeyframePrompt({
      target: 'last',
      sourcePrompt: '林舟转身离开',
      firstFrameDescription: '开场',
      lastFrameDescription: null,
      characterContexts: [],
    });

    expect(prompt).toContain('The ending freeze-frame at the moment the action in this shot completes: 林舟转身离开');
  });

  it('adds selected prop identity to the keyframe prompt', () => {
    const prompt = buildH3KeyframePrompt({
      target: 'first',
      sourcePrompt: '桌上放着一只青瓷碗',
      characterContexts: [],
      propContexts: [{ name: '青瓷碗', prompt: '浅青色釉面，碗沿有一道缺口' }],
    });

    expect(prompt).toContain('Exact prop references');
    expect(prompt).toContain('青瓷碗: 浅青色釉面，碗沿有一道缺口');
  });

  it('normalizes explicitly selected keyframe images alongside linked references', () => {
    const prompt = buildH3KeyframePrompt({
      target: 'first',
      sourcePrompt: '林舟拿起照片',
      characterContexts: [],
      propContexts: [{ name: 'user-picked.jpg', prompt: '旧照片参考，保持画中人物外观' }],
    });
    expect(prompt).toContain('user-picked.jpg');
    expect(prompt).toContain('旧照片参考');
  });

  it('throws when the target frame has no description and no source prompt', () => {
    expect(() =>
      buildH3KeyframePrompt({
        target: 'first',
        sourcePrompt: '',
        firstFrameDescription: null,
        characterContexts: [],
      }),
    ).toThrow(/缺少首帧/);
  });

  it('resolves scene reference images by priority: sub-view > viewpoint variant > base scene', () => {
    const scenes = [
      { id: 'scene_hall', name: '灵堂', referenceImageBase64: 'data:image/png;base64,BASE' },
      { id: 'vp_dining', name: '餐桌区', parentSceneId: 'scene_hall', viewpointId: 'dining', referenceImage: 'data:image/png;base64,DINING' },
      { id: 'sub_front', name: '正面', parentSceneId: 'vp_dining', viewpointId: 'dining', referenceImage: 'data:image/png;base64,SUB' },
    ];

    expect(resolveSceneReferenceImage(scenes, { sceneLibraryId: 'scene_hall', viewpointId: 'dining', subViewId: 'sub_front' })).toContain('SUB');
    expect(resolveSceneReferenceImage(scenes, { sceneLibraryId: 'scene_hall', viewpointId: 'dining' })).toContain('DINING');
    expect(resolveSceneReferenceImage(scenes, { sceneLibraryId: 'scene_hall' })).toContain('BASE');
    expect(resolveSceneReferenceImage(scenes, {})).toBeUndefined();
  });
});
