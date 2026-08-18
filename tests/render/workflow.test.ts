import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComfyWorkflow, getVideoDimensions, normalizeComfyWorkflowCompatibility, preflightWorkflow } from '../../src/lib/render/comfy-workflow-builder.ts';
import { validateWorkflowTemplate } from '../../src/lib/render/workflow-template.ts';
import type { WorkflowTemplate } from '../../src/lib/render/workflow-template.ts';

function template(): WorkflowTemplate {
  return {
    id: 'fixture', name: 'fixture', version: '1', source: 'imported', licenseStatus: 'mit',
    createdAt: 0, updatedAt: 0,
    workflowJson: {
      '1': { inputs: { image: 'old-main' } },
      '2': { inputs: { image: 'old-start' } },
      '3': { inputs: { image: 'old-end' } },
      '4': { inputs: { image: 'old-scene' } },
      '5': { inputs: { image: 'old-location' } },
      '6': { inputs: { image: 'old-character' } },
      '7': { inputs: { text: 'old-prompt' } },
      '10': { inputs: { text: 'old-positive' } },
      '11': { inputs: { text: 'old-negative' } },
      '8': { inputs: { value: 1 } },
      '9': { inputs: { noise_seed: 1 } },
    },
    binding: {
      mainImage: { nodeId: '1', inputKey: 'image' }, startFrame: { nodeId: '2', inputKey: 'image' },
      endFrame: { nodeId: '3', inputKey: 'image' }, sceneReferences: [{ nodeId: '4', inputKey: 'image' }],
      locationReferences: [{ nodeId: '5', inputKey: 'image' }], characterReferences: [{ nodeId: '6', inputKey: 'image' }],
      motionPrompt: { nodeId: '7', inputKey: 'text' }, positivePrompt: { nodeId: '10', inputKey: 'text' }, negativePrompt: { nodeId: '11', inputKey: 'text' }, duration: { nodeId: '8', inputKey: 'value' }, seed: { nodeId: '9', inputKey: 'noise_seed' },
    },
    capabilities: { mainImage: true, startFrame: true, endFrame: true, characterReference: true, sceneReference: true, locationReference: true, seed: true, motionPrompt: true, duration: true, subtitle: false },
  };
}

test('injects all bound input roles without mutating the template', () => {
  const source = template();
  const result = buildComfyWorkflow(source, {
    mainImageFilename: 'main.png', startFrameFilename: 'start.png', endFrameFilename: 'end.png',
    sceneReferenceFilenames: ['scene.png'], locationReferenceFilenames: ['location.png'], characterReferenceFilenames: ['character.png'],
    motionPrompt: 'camera pan', positivePrompt: 'positive prompt', negativePrompt: 'negative prompt', durationSeconds: 5.6, seed: 42,
  });
  assert.equal(result.validation.valid, true);
  assert.equal(result.workflowJson['1'].inputs.image, 'main.png');
  assert.equal(result.workflowJson['2'].inputs.image, 'start.png');
  assert.equal(result.workflowJson['3'].inputs.image, 'end.png');
  assert.equal(result.workflowJson['4'].inputs.image, 'scene.png');
  assert.equal(result.workflowJson['5'].inputs.image, 'location.png');
  assert.equal(result.workflowJson['6'].inputs.image, 'character.png');
  assert.equal(result.workflowJson['7'].inputs.text, 'old-prompt');
  assert.equal(result.workflowJson['10'].inputs.text, 'positive prompt');
  assert.equal(result.workflowJson['11'].inputs.text, 'negative prompt');
  assert.equal(result.workflowJson['8'].inputs.value, 6);
  assert.equal(result.workflowJson['9'].inputs.noise_seed, 42);
  assert.equal(source.workflowJson['1'].inputs.image, 'old-main');
});

test('calculates and injects aligned 480P video dimensions', () => {
  assert.deepEqual(getVideoDimensions('16:9', '480p'), { width: 864, height: 480 });
  assert.deepEqual(getVideoDimensions('9:16', '480p'), { width: 480, height: 864 });

  const source = template();
  source.workflowJson['12'] = { inputs: { width: 1280, height: 720 } };
  source.binding.width = { nodeId: '12', inputKey: 'width' };
  source.binding.height = { nodeId: '12', inputKey: 'height' };
  const result = buildComfyWorkflow(source, {
    width: getVideoDimensions('16:9', '480p').width,
    height: getVideoDimensions('16:9', '480p').height,
  });
  assert.equal(result.workflowJson['12'].inputs.width, 864);
  assert.equal(result.workflowJson['12'].inputs.height, 480);
});

test('injects a variable H3 media manifest without requiring six pictures', () => {
  const source = template();
  source.workflowJson['12'] = { class_type: 'MiniMaxH3MediaLoader', inputs: { media_state: '[]' } };
  source.binding.mediaLoader = { nodeId: '12', inputKey: 'media_state', mediaType: 'manifest' };
  source.capabilities.referenceMedia = true;
  const result = buildComfyWorkflow(source, {
    referenceMedia: [
      { kind: 'picture', uri: 'one.png', name: 'one.png' },
      { kind: 'video', uri: 'clip.mp4', name: 'clip.mp4', hasAudio: true, audioMode: 'paired' },
      { kind: 'audio', uri: 'voice.wav', name: 'voice.wav' },
    ],
    referenceMediaFiles: ['remote-one.png', 'remote-clip.mp4', 'remote-voice.wav'],
  });
  assert.equal(result.report.errors.length, 0);
  assert.deepEqual(JSON.parse((result.workflowJson['12'] as { inputs: { media_state: string } }).inputs.media_state), [
    { kind: 'picture', file: 'remote-one.png [input]', name: 'one.png', duration: null, has_audio: false, audio_mode: 'off', enabled: true },
    { kind: 'video', file: 'remote-clip.mp4 [input]', name: 'clip.mp4', duration: null, has_audio: true, audio_mode: 'paired', enabled: true },
    { kind: 'audio', file: 'remote-voice.wav [input]', name: 'voice.wav', duration: null, has_audio: false, audio_mode: 'off', enabled: true },
  ]);
});

test('forces dynamic H3 media workflows to REF mode without mutating the template', () => {
  const source = template();
  source.workflowJson['12'] = { class_type: 'MiniMaxH3MediaLoader', inputs: { media_state: '[]' } };
  source.workflowJson['13'] = {
    class_type: 'MiniMaxH3PromptBuilder',
    inputs: {
      prompt_text: 'old prompt',
      builder_state: JSON.stringify({ version: 1, mode: 'L2VA', duration: 5 }),
    },
  };
  source.binding.mediaLoader = { nodeId: '12', inputKey: 'media_state', mediaType: 'manifest' };
  source.binding.positivePrompt = { nodeId: '13', inputKey: 'prompt_text' };
  source.capabilities.referenceMedia = true;

  const result = buildComfyWorkflow(source, {
    h3ReferenceManifest: {
      mode: 'dynamic-media', generatedAt: 0, promptPictureTags: ['<Picture 1>'],
      items: [{ pictureIndex: 1, mediaIndex: 0, role: 'reference_media', uri: 'one.png', comfyFilename: 'remote-one.png', source: 'explicit', purpose: 'anchor', kind: 'picture', slotIndex: 0 }],
    },
    referenceMedia: [{ kind: 'picture', uri: 'one.png', name: 'one.png' }],
    referenceMediaFiles: ['remote-one.png'],
    h3FinalPrompt: 'Use <Picture 1>.',
  });

  const builderState = JSON.parse((result.workflowJson['13'] as { inputs: { builder_state: string } }).inputs.builder_state);
  assert.equal(builderState.mode, 'REF');
  assert.equal(source.workflowJson['13'].inputs.builder_state, JSON.stringify({ version: 1, mode: 'L2VA', duration: 5 }));
  assert.equal(result.workflowJson['13'].inputs.prompt_text, 'Use <Picture 1>.');
  assert.ok(result.report.injected.some((item) => item.field === 'h3ReferenceMode'));
});

test('injects H3 manifest pictures in continuous picture order instead of semantic slots', () => {
  const source = template();
  const result = buildComfyWorkflow(source, {
    h3ReferenceManifest: {
      mode: 'ref2va', generatedAt: 0, promptPictureTags: ['<Picture 1>', '<Picture 2>'],
      items: [
        { pictureIndex: 1, role: 'main', uri: 'main.png', comfyFilename: 'remote-main.png', source: 'explicit', purpose: 'anchor' },
        { pictureIndex: 2, role: 'scene', uri: 'scene.png', comfyFilename: 'remote-scene.png', source: 'explicit', purpose: 'environment' },
      ],
    },
    h3FinalPrompt: 'subject_definitions:\n<Subject 1> is defined by <Picture 1>.',
  });
  assert.equal(result.workflowJson['1'].inputs.image, 'remote-main.png');
  assert.equal(result.workflowJson['6'].inputs.image, 'remote-scene.png');
  assert.equal(result.workflowJson['4'].inputs.image, 'old-scene');
  assert.equal(result.workflowJson['10'].inputs.text, 'subject_definitions:\n<Subject 1> is defined by <Picture 1>.');
});

test('rejects fixed Ref2VA manifests that exceed the six-image binding matrix', () => {
  const source = template();
  const result = buildComfyWorkflow(source, {
    h3ReferenceManifest: {
      mode: 'ref2va', generatedAt: 0, promptPictureTags: Array.from({ length: 7 }, (_, index) => `<Picture ${index + 1}>`),
      items: Array.from({ length: 7 }, (_, index) => ({
        pictureIndex: index + 1,
        role: index === 0 ? 'main' : 'scene',
        uri: `picture-${index + 1}.png`,
        comfyFilename: `remote-${index + 1}.png`,
        source: 'explicit',
        purpose: `picture ${index + 1}`,
      })),
    },
    h3FinalPrompt: 'subject_definitions:\n<Subject 1> is defined by <Picture 1>.',
  });
  assert.ok(result.report.errors.some((message) => message.includes('6 张图片')));
});

test('inserts LoadImage for direct image sockets and injects generic video parameters', () => {
  const source = template();
  source.binding = {
    mainImage: { nodeId: '1', inputKey: 'image', valueType: 'image', required: false },
    width: { nodeId: '8', inputKey: 'value' },
    height: { nodeId: '8', inputKey: 'height' },
    frameLength: { nodeId: '8', inputKey: 'length' },
  };
  source.workflowJson['8'] = { inputs: { value: 1, height: 1, length: 1 } };
  const result = buildComfyWorkflow(source, {
    mainImageFilename: 'main.png', width: 960, height: 544, frameLength: 121,
  });
  const loadNode = Object.values(result.workflowJson).find((node) => (node as { class_type?: string }).class_type === 'LoadImage') as { inputs: { image: string } } | undefined;
  assert.equal(loadNode?.inputs.image, 'main.png');
  assert.deepEqual(result.workflowJson['1'].inputs.image, [Object.keys(result.workflowJson).find((id) => result.workflowJson[id] === loadNode), 0]);
  assert.equal(result.workflowJson['8'].inputs.value, 960);
  assert.equal(result.workflowJson['8'].inputs.height, 544);
  assert.equal(result.workflowJson['8'].inputs.length, 121);
});

test('falls back to the legacy motion prompt binding', () => {
  const source = template();
  delete source.binding.positivePrompt;
  const result = buildComfyWorkflow(source, { motionPrompt: 'legacy prompt' });
  assert.equal(result.workflowJson['7'].inputs.text, 'legacy prompt');
});

test('replaces the unavailable Comfyroll float-to-integer node for XGPU LTX images', () => {
  const workflow = {
    '17': { class_type: 'CR Float To Integer', inputs: { _float: ['132', 0] } },
    '132': { class_type: 'PrimitiveFloat', inputs: { value: 24 } },
  };
  const normalized = normalizeComfyWorkflowCompatibility(workflow);
  assert.deepEqual(normalized['17'], { class_type: 'LTXFloatToInt', inputs: { a: ['132', 0] } });
  assert.deepEqual(workflow['132'], { class_type: 'PrimitiveFloat', inputs: { value: 24 } });
});

test('namespaces LTX dynamic guide inputs for current ComfyUI API', () => {
  const workflow = {
    '146': {
      class_type: 'LTXVAddGuideMulti',
      inputs: {
        image_1: ['102', 0],
        image_2: ['103', 0],
        frame_idx_1: 0,
        strength_1: 1,
        frame_idx_2: 120,
        strength_2: 1,
        num_guides: 2,
      },
    },
  };

  const normalized = normalizeComfyWorkflowCompatibility(workflow);
  const inputs = normalized['146'].inputs;
  assert.equal(inputs.num_guides, '2');
  assert.deepEqual(inputs['num_guides.image_1'], ['102', 0]);
  assert.deepEqual(inputs['num_guides.image_2'], ['103', 0]);
  assert.equal(inputs['num_guides.frame_idx_1'], 0);
  assert.equal(inputs['num_guides.strength_2'], 1);
  assert.equal(inputs.image_1, undefined);
  assert.equal(inputs.frame_idx_1, undefined);
});

test('preflight ignores unsupported extra inputs and still rejects missing required frame', () => {
  const source = template();
  source.capabilities.sceneReference = false;
  assert.equal(preflightWorkflow(source, { mainImageFilename: 'main.png', sceneReferenceFilenames: ['scene.png'] }).ok, true);
  assert.equal(preflightWorkflow(source, { mainImageFilename: 'main.png', requiredImageRoles: ['startFrame'] }).ok, false);
});

test('updates LTX temporal guide positions to the requested video boundary', () => {
  const source = template();
  source.workflowJson['12'] = {
    class_type: 'LTXVAddGuideMulti',
    inputs: { frame_idx_1: 0, strength_1: 1, frame_idx_2: 120, strength_2: 0.8 },
  };
  source.binding.temporalGuides = [{ nodeId: '12', startFrameInputKey: 'frame_idx_1', endFrameInputKey: 'frame_idx_2' }];
  const fiveSeconds = buildComfyWorkflow(source, { durationSeconds: 5 });
  assert.equal((fiveSeconds.workflowJson['12'] as { inputs: Record<string, unknown> }).inputs.frame_idx_1, 0);
  assert.equal((fiveSeconds.workflowJson['12'] as { inputs: Record<string, unknown> }).inputs.frame_idx_2, 120);
  assert.equal((fiveSeconds.workflowJson['12'] as { inputs: Record<string, unknown> }).inputs.strength_2, 0.8);
  const eightSeconds = buildComfyWorkflow(source, { durationSeconds: 8 });
  assert.equal((eightSeconds.workflowJson['12'] as { inputs: Record<string, unknown> }).inputs.frame_idx_2, 192);
});

test('validates declared output contract', () => {
  const source = template();
  source.binding.outputs = [
    { nodeId: 'missing', role: 'video_result', kind: 'video' },
    { nodeId: '9', role: 'video_result', kind: 'image' },
  ];
  const result = validateWorkflowTemplate(source);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.message.includes('does not exist')));
  assert.ok(result.errors.some((error) => error.message.includes('video_result must declare kind')));
});
