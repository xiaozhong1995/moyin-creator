import { describe, expect, it } from 'vitest';
import * as scenePromptGenerator from '@/lib/storyboard/scene-prompt-generator';

type VisionPromptParser = (content: string, expectedSceneIds: number[]) => Array<{
  id: number;
  imagePrompt: string;
  imagePromptZh: string;
  videoPrompt: string;
  videoPromptZh: string;
}>;

const parseVisionPromptResponse = (content: string, expectedSceneIds: number[]) => (
  (scenePromptGenerator as typeof scenePromptGenerator & {
    parseVisionPromptResponse: VisionPromptParser;
  }).parseVisionPromptResponse(content, expectedSceneIds)
);

const validPrompt = {
  id: 1,
  imagePrompt: 'A person stands by the door.',
  imagePromptZh: '人物站在门边。',
  videoPrompt: 'The person opens the door.',
  videoPromptZh: '人物推开门。',
  needsEndFrame: false,
};

describe('vision storyboard prompt response', () => {
  it('extracts a text wrapper instead of passing [object Object] downstream', () => {
    const prompts = parseVisionPromptResponse(JSON.stringify({
      prompts: [{ ...validPrompt, videoPromptZh: { text: '人物缓慢推开门。' } }],
    }), [1]);

    expect(prompts[0].videoPromptZh).toBe('人物缓慢推开门。');
  });

  it('rejects an unsupported object in a required prompt field', () => {
    expect(() => parseVisionPromptResponse(JSON.stringify({
      prompts: [{ ...validPrompt, imagePrompt: { unexpected: 'value' } }],
    }), [1])).toThrow('imagePrompt');
  });

  it.each([
    ['omits the prompts array', {}],
    ['returns an empty prompts array', { prompts: [] }],
    ['returns a non-numeric scene id', { prompts: [{ ...validPrompt, id: '1' }] }],
  ])('returns a domain error when the response %s', (_description, response) => {
    expect(() => parseVisionPromptResponse(JSON.stringify(response), [1]))
      .toThrow('VISION_PROMPT_RESPONSE_INVALID');
  });

  it('rejects a response that omits a requested scene', () => {
    expect(() => parseVisionPromptResponse(JSON.stringify({ prompts: [validPrompt] }), [1, 2]))
      .toThrow('VISION_PROMPT_SCENE_MISSING');
  });

  it('rejects a response containing an unknown scene', () => {
    expect(() => parseVisionPromptResponse(JSON.stringify({
      prompts: [{ ...validPrompt, id: 2 }],
    }), [1])).toThrow('VISION_PROMPT_SCENE_MISMATCH');
  });

  it('rejects a response containing duplicate scene prompts', () => {
    expect(() => parseVisionPromptResponse(JSON.stringify({
      prompts: [validPrompt, { ...validPrompt }],
    }), [1])).toThrow('VISION_PROMPT_SCENE_DUPLICATE');
  });
});
