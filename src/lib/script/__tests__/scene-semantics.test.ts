import { describe, expect, it } from 'vitest';
import { analyzeSceneSemantics } from '@/lib/script/scene-semantics';
import { convertToScriptData } from '@/lib/script/episode-parser';

const background = {
  title: '测试剧',
  outline: '一个关于家族秘密的故事。',
  characterBios: '',
};

describe('scene semantic analysis', () => {
  it('protects mourning scenes from warm atmosphere false positives', () => {
    const result = analyzeSceneSemantics({
      header: '1-3 日 内 灵堂',
      location: '灵堂',
      content: '灵堂内悬挂遗像，众人守灵。有人强忍悲痛，回忆起逝者生前的笑容。',
    });

    expect(result.atmosphere).toContain('肃穆');
    expect(result.atmosphere).not.toContain('温馨');
    expect(result.tags).toEqual(expect.arrayContaining(['mourning', '灵堂']));
    expect(result.forbiddenAtmospheres).toEqual(expect.arrayContaining(['温馨', '欢乐']));
  });

  it('keeps source context and semantic tags when creating initial script scenes', () => {
    const content = '灵堂内白幡低垂，遗像前燃着长明灯，家人肃立守灵。';
    const scriptData = convertToScriptData(background, [{
      episodeIndex: 1,
      title: '第一集',
      rawContent: content,
      scenes: [{
        sceneHeader: '1-3 日 内 灵堂',
        characters: ['家人'],
        content,
        dialogues: [],
        actions: ['家人肃立守灵'],
        subtitles: [],
      }],
      shotGenerationStatus: 'idle',
    }]);

    expect(scriptData.scenes[0]).toMatchObject({
      location: '灵堂',
      atmosphere: expect.stringContaining('肃穆'),
      sourceHeader: '1-3 日 内 灵堂',
      sourceContent: content,
    });
    expect(scriptData.scenes[0].semanticTags).toEqual(expect.arrayContaining(['mourning', '灵堂']));
  });
});
