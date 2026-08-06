import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDirectorRenderInputs, buildDirectorNegativePrompt, buildDirectorRenderPrompt } from '../../src/lib/render/director-render-input-builder.ts';
import type { SplitScene } from '../../src/stores/director-store.ts';
import type { Character } from '../../src/stores/character-library-store.ts';
import type { Scene } from '../../src/stores/scene-store.ts';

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

const characters = [
  {
    id: 'alice',
    name: 'Alice',
    thumbnailUrl: 'alice-base.png',
    variations: [{ id: 'battle', name: 'Battle', visualPrompt: '', referenceImage: 'alice-battle.png' }],
  },
] as Character[];

const scenes = [
  { id: 'scene-1', name: 'Room', referenceImage: 'parent-scene.png' },
  { id: 'location-1', name: 'Room sofa', parentSceneId: 'scene-1', isViewpointVariant: true, referenceImage: 'sofa-location.png' },
] as Scene[];

test('resolves all six director image roles with variant and location semantics', () => {
  const result = buildDirectorRenderInputs(shot({
    sceneLibraryId: 'location-1',
    viewpointId: 'sofa',
    characterVariationMap: { alice: 'battle' },
    needsEndFrame: true,
    endFrameImageUrl: 'end.png',
  }), {
    characters,
    scenes,
    previousScenes: [{ id: 1, endFrameImageUrl: 'previous-end.png', endFrameStatus: 'completed', videoMediaId: 'media-1' } as SplitScene],
    continuityMode: 'shared_boundary',
  });

  assert.equal(result.report.errors.length, 0);
  assert.equal(result.inputs.main?.uri, 'data:image/png;base64,main');
  assert.equal(result.inputs.startFrame?.uri, 'previous-end.png');
  assert.equal(result.inputs.endFrame?.uri, 'end.png');
  assert.equal(result.inputs.sceneReferences[0]?.uri, 'parent-scene.png');
  assert.equal(result.inputs.locationReferences[0]?.uri, 'sofa-location.png');
  assert.equal(result.inputs.characterReferences[0]?.uri, 'alice-battle.png');
  assert.equal(result.inputs.startFrame?.source, 'previous_shot');
});

test('independent shots use main as a start-frame fallback and do not inject an end frame', () => {
  const result = buildDirectorRenderInputs(shot({ needsEndFrame: false }), { characters, scenes });
  assert.equal(result.report.errors.length, 0);
  assert.equal(result.inputs.startFrame?.uri, result.inputs.main?.uri);
  assert.equal(result.inputs.startFrame?.source, 'fallback');
  assert.equal(result.inputs.endFrame, undefined);
  assert.ok(result.report.notes.some((note) => note.role === 'start_frame' && note.source === 'fallback'));
});

test('shared-boundary shots block without an archived upstream tail frame', () => {
  const result = buildDirectorRenderInputs(shot(), {
    characters,
    scenes,
    continuityMode: 'shared_boundary',
    previousScenes: [{ id: 1, endFrameImageUrl: 'data:image/png;base64,temp', endFrameStatus: 'completed' } as SplitScene],
  });
  assert.ok(result.report.errors.some((message) => message.includes('连续镜头缺少首帧')));
  assert.equal(result.inputs.startFrame, undefined);
});

test('manual start frame overrides the shared-boundary dependency', () => {
  const result = buildDirectorRenderInputs(shot({ startFrameOverrideUri: 'manual-start.png' }), {
    characters,
    scenes,
    continuityMode: 'shared_boundary',
    manualStartFrameUri: 'manual-start.png',
    previousScenes: [],
  });
  assert.equal(result.report.errors.length, 0);
  assert.equal(result.inputs.startFrame?.uri, 'manual-start.png');
  assert.equal(result.inputs.startFrame?.source, 'manual');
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
  assert.equal(buildDirectorNegativePrompt(shot(), 'zh').includes('flicker'), false);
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
  assert.match(buildDirectorNegativePrompt(shot(), 'en'), /flicker/);
});
