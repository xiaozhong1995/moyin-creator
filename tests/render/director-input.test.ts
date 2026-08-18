import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDirectorRenderInputs, buildDirectorRenderPrompt, buildUpstreamPictureDescription } from '../../src/lib/render/director-render-input-builder.ts';
import { getStaticFramePrompt } from '../../src/lib/generation/frame-prompt.ts';
import type { SplitScene } from '../../src/stores/director-store.ts';

function shot(overrides: Partial<SplitScene> = {}): SplitScene {
  return {
    id: 2,
    imageDataUrl: 'data:image/png;base64,main',
    imageHttpUrl: null,
    needsEndFrame: false,
    endFrameImageUrl: null,
    endFrameHttpUrl: null,
    characterIds: ['alice'],
    videoPrompt: 'camera pan',
    duration: 5,
    sceneLibraryId: 'scene-1',
    ...overrides,
  } as SplitScene;
}

test('uses the selected H3 continuity or multimodal mode without LTX role resolution', () => {
  const result = buildDirectorRenderInputs(shot({
    renderReferenceMode: 'multimodal',
    needsEndFrame: true,
    endFrameImageUrl: 'old-end.png',
    sceneReferenceImage: 'old-scene.png',
    characterIds: ['old-character'],
    continuityMode: 'shared_boundary',
    referenceMedia: [{ uri: 'material.png', kind: 'picture', name: 'material', description: { text: 'A detailed material reference', source: 'manual', status: 'ready', updatedAt: 1 } }],
  }));
  assert.equal(result.report.errors.length, 0);
  assert.equal(result.inputs.mode, 'multimodal');
  assert.deepEqual(result.inputs.referenceMedia?.map((item) => item.uri), ['material.png']);
  assert.equal(result.inputs.main, undefined);
  assert.equal(result.inputs.startFrame, undefined);
  assert.equal(result.inputs.endFrame, undefined);
  assert.deepEqual(result.inputs.sceneReferences, []);
  assert.deepEqual(result.inputs.locationReferences, []);
  assert.deepEqual(result.inputs.characterReferences, []);
});

test('builds H3 continuity inputs from explicit boundary frames', () => {
  const result = buildDirectorRenderInputs(shot({
    renderReferenceMode: 'continuity',
    renderReferences: {
      mode: 'continuity',
      continuity: {
        startFrame: { slotIndex: 0, kind: 'picture', uri: 'start.png', status: 'ready' },
        endFrame: { slotIndex: 0, kind: 'picture', uri: 'end.png', status: 'ready' },
      },
      multimodal: { pictures: [], videos: [], audios: [] },
    },
  }));
  assert.equal(result.report.errors.length, 0);
  assert.equal(result.inputs.mode, 'continuity');
  assert.equal(result.inputs.startFrame?.uri, 'start.png');
  assert.equal(result.inputs.endFrame?.uri, 'end.png');
  assert.deepEqual(result.inputs.referenceMedia, []);
});

test('renders a Chinese-only prompt when the project language is Chinese', () => {
  const prompt = buildDirectorRenderPrompt(shot({
    imagePrompt: 'anime style, close-up of a girl',
    imagePromptZh: '动漫风格，女孩面部特写',
    videoPrompt: 'camera pan right',
    videoPromptZh: '镜头向右摇移',
    cameraMovement: 'pan-right',
    shotSize: 'cu',
  }), 'zh');
  assert.match(prompt, /动漫风格/);
  assert.doesNotMatch(prompt, /anime style|close-up|pan right/);
});

test('renders an English-only prompt when the project language is English', () => {
  const prompt = buildDirectorRenderPrompt(shot({
    imagePrompt: 'anime style, close-up of a girl',
    imagePromptZh: '动漫风格，女孩面部特写',
    videoPrompt: 'camera pan right',
    videoPromptZh: '镜头向右摇移',
    cameraMovement: 'pan-right',
    shotSize: 'cu',
  }), 'en');
  assert.match(prompt, /anime style/);
  assert.doesNotMatch(prompt, /动漫风格|镜头向右摇移|画面设定/);
});

test('uses the Chinese director prompt as the render source', () => {
  const result = buildDirectorRenderInputs(shot({
    renderPrompt: {
      originalPrompt: 'subject_definitions:\nlegacy prompt should not override the Chinese source',
      adjustedPromptStatus: 'empty',
    },
  }), { prompt: 'generated fallback' });
  assert.equal(result.inputs.originalPrompt, 'generated fallback');
});

test('removes legacy global narrative context before rendering a shot', () => {
  const prompt = buildDirectorRenderPrompt(shot({
    videoPromptZh: '叙事语境：孔父随后给她披上道袍并要求她镇棺三天。\n孔雨绵拖着行李箱停在门口。',
  }), 'zh');

  assert.match(prompt, /孔雨绵拖着行李箱停在门口/);
  assert.doesNotMatch(prompt, /叙事语境|道袍|镇棺三天/);
});

test('keeps editable static frame descriptions separate from motion prompts', () => {
  assert.equal(getStaticFramePrompt(shot({
    imagePrompt: '',
    imagePromptZh: '',
    videoPrompt: 'camera pan',
    videoPromptZh: '镜头推近',
  }), 'first'), '');
  assert.equal(getStaticFramePrompt(shot({
    endFramePrompt: 'stable ending pose',
    endFramePromptZh: '门口站定，神情疲惫',
    videoPromptZh: '她快步走到门口',
  }), 'end'), '门口站定，神情疲惫');
  assert.equal(getStaticFramePrompt(shot({
    imagePrompt: 'edited English opening frame',
    imagePromptZh: '旧的中文首帧说明',
  }), 'first', 'en'), 'edited English opening frame');
});

test('uses the edited Chinese image description for render reference metadata', () => {
  const description = buildUpstreamPictureDescription(shot({
    imagePrompt: 'old English description',
    imagePromptZh: '用户修改后的首帧静态画面',
    videoPromptZh: '镜头缓慢推近',
  }));
  assert.match(description.text, /用户修改后的首帧静态画面/);
  assert.doesNotMatch(description.text, /old English description/);
});
