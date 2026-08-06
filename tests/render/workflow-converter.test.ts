import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { applyBuiltinVideoEnhancements, convertComfyCanvasToApi, inferComfyApiBindingWithMetadata } from '../../src/lib/render/comfy-workflow-converter.ts';
import { capabilitiesFromBinding, getWorkflowImageSlots, validateWorkflowTemplate } from '../../src/lib/render/workflow-template.ts';

test('converts a ComfyUI canvas graph into API prompt references', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-canvas-first-last-main.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  assert.equal(converted.workflowJson['7'].class_type, 'CLIPTextEncode');
  assert.deepEqual((converted.workflowJson['7'] as { inputs: Record<string, unknown> }).inputs.clip, ['6', 0]);
  assert.equal(converted.binding.mainImage?.nodeId, '3');
  assert.equal(converted.binding.startFrame?.nodeId, '1');
  assert.equal(converted.binding.endFrame?.nodeId, '2');
  assert.deepEqual(converted.binding.temporalGuides, [{ nodeId: '19', startFrameInputKey: 'frame_idx_1', endFrameInputKey: 'frame_idx_2' }]);
  assert.equal((converted.workflowJson['19'] as { inputs: Record<string, unknown> }).inputs.frame_idx_2, 120);
  assert.equal(converted.binding.outputs?.[0].role, 'video_result');
  const template = {
    id: 'canvas', name: 'canvas', version: '1', workflowJson: converted.workflowJson,
    binding: converted.binding, capabilities: capabilitiesFromBinding(converted.binding, converted.workflowJson),
    source: 'imported' as const, licenseStatus: 'pending' as const, createdAt: 0, updatedAt: 0,
  };
  assert.equal(validateWorkflowTemplate(template).valid, true);
});

test('applies built-in video enhancements without mutating the source workflow', () => {
  const workflow = {
    '1': { class_type: 'VAEDecodeTiled', inputs: {} },
    '2': { class_type: 'CFGGuider', inputs: { cfg: 1 } },
    '3': { class_type: 'VHS_VideoCombine', inputs: { images: ['1', 0], frame_rate: ['10', 0] } },
  };
  const enhanced = applyBuiltinVideoEnhancements(workflow);
  assert.equal((enhanced['2'] as { inputs: Record<string, unknown> }).inputs.cfg, 2);
  assert.equal((enhanced['3'] as { inputs: Record<string, unknown> }).inputs.frame_rate, 48);
  const rifeId = ((enhanced['3'] as { inputs: Record<string, unknown> }).inputs.images as [string, number])[0];
  assert.equal((enhanced[rifeId] as { class_type: string }).class_type, 'RIFE VFI');
  assert.deepEqual(workflow['3'].inputs.images, ['1', 0]);
});

test('keeps single-purpose first-frame canvas workflows renderable via main fallback', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-canvas-only-first.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  assert.equal(converted.binding.mainImage?.nodeId, '1');
  assert.equal(converted.binding.startFrame?.nodeId, '1');
  assert.deepEqual(getWorkflowImageSlots({
    id: 'only-first', name: 'only-first', version: '1', workflowJson: converted.workflowJson,
    binding: converted.binding, capabilities: capabilitiesFromBinding(converted.binding, converted.workflowJson),
    source: 'imported', licenseStatus: 'pending', createdAt: 0, updatedAt: 0,
  }), [{ role: 'start_frame', nodeId: '1', inputKey: 'image' }]);
});

test('uses guide semantics and traces preprocessed location images', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-canvas-first-last-main-position.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  assert.equal(converted.binding.startFrame?.nodeId, '1');
  assert.equal(converted.binding.endFrame?.nodeId, '2');
  assert.equal(converted.binding.mainImage?.nodeId, '3');
  assert.equal(converted.binding.locationReferences?.[0].nodeId, '5');
  assert.equal(converted.bindingMetadata.confidence, 'high');
  assert.match(converted.bindingMetadata.imageSlots.find((slot) => slot.nodeId === '5')?.evidence ?? '', /Canny/);
});

test('does not expose disconnected canvas placeholders as image inputs', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-canvas-only-first-last.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  const template = {
    id: 'only-first-last', name: 'only-first-last', version: '1', workflowJson: converted.workflowJson,
    binding: converted.binding, capabilities: capabilitiesFromBinding(converted.binding, converted.workflowJson),
    source: 'imported' as const, licenseStatus: 'pending' as const, createdAt: 0, updatedAt: 0,
  };
  assert.deepEqual(getWorkflowImageSlots(template), [
    { role: 'start_frame', nodeId: '1', inputKey: 'image' },
    { role: 'end_frame', nodeId: '2', inputKey: 'image' },
  ]);
});

test('keeps the built-in canvas role matrix aligned with node semantics', () => {
  const cases = [
    ['ltx23-aniflow-shot-canvas-first-last-main-scene.json', { main: '3', start: '1', end: '2', scene: '4' }],
    ['ltx23-aniflow-shot-canvas-first-last-position.json', { start: '1', end: '2', location: '5' }],
    ['ltx23-aniflow-shot-canvas-first-main-position.json', { main: '3', start: '1', location: '5' }],
    ['ltx23-aniflow-shot-canvas-last-main.json', { main: '3', end: '2' }],
    ['ltx23-aniflow-shot-canvas-main-scene.json', { main: '3', scene: '4' }],
  ] as const;
  for (const [filename, expected] of cases) {
    const converted = convertComfyCanvasToApi(JSON.parse(fs.readFileSync(`public/workflows/${filename}`, 'utf8')));
    if (expected.main) assert.equal(converted.binding.mainImage?.nodeId, expected.main);
    if (expected.start) assert.equal(converted.binding.startFrame?.nodeId, expected.start);
    if (expected.end) assert.equal(converted.binding.endFrame?.nodeId, expected.end);
    if (expected.scene) assert.equal(converted.binding.sceneReferences?.[0]?.nodeId, expected.scene);
    if (expected.location) assert.equal(converted.binding.locationReferences?.[0]?.nodeId, expected.location);
  }
});

test('API inference reports missing canvas semantics instead of guessing reference roles', () => {
  const api = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-api.json', 'utf8'));
  const inferred = inferComfyApiBindingWithMetadata(api);
  assert.equal(inferred.binding.startFrame?.nodeId, '102');
  assert.equal(inferred.binding.endFrame?.nodeId, '103');
  assert.equal(inferred.binding.mainImage, undefined);
  assert.equal(inferred.metadata.confidence, 'needs_review');
  assert.match(inferred.metadata.notes.join(' '), /画布标题/);
});

test('keeps Union Control canvas links consistent and ordered through the final guide', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-aniflow-shot-canvas-ltx-union-control.json', 'utf8'));
  const nodes = new Map(canvas.nodes.map((node: { id: number }) => [node.id, node]));
  const links = new Map(canvas.links.map((link: [number, number, number, number, number, string]) => [link[0], link]));
  for (const node of canvas.nodes) {
    for (const input of node.inputs ?? []) {
      if (input.link == null) continue;
      const link = links.get(input.link);
      assert.ok(link, `missing link ${input.link} for node ${node.id}.${input.name}`);
      assert.equal(link[3], node.id);
      assert.equal(link[4], node.inputs.indexOf(input));
    }
    for (const output of node.outputs ?? []) {
      for (const linkId of output.links ?? []) {
        const link = links.get(linkId);
        assert.ok(link, `missing output link ${linkId} for node ${node.id}`);
        assert.equal(link[1], node.id);
        assert.equal(link[2], output.slot_index);
      }
    }
  }
  const guide = nodes.get(19);
  const unionGuide = nodes.get(40);
  assert.deepEqual(guide.outputs[0].links, [64]);
  assert.deepEqual(guide.outputs[1].links, [65]);
  assert.deepEqual(guide.outputs[2].links, [68]);
  assert.deepEqual(unionGuide.outputs[0].links, [83, 85]);
  assert.deepEqual(unionGuide.outputs[1].links, [84, 86]);
  assert.deepEqual(unionGuide.outputs[2].links, [87]);
});

test('keeps every builtin canvas workflow link table consistent', () => {
  const files = fs.readdirSync('public/workflows')
    .filter((filename) => filename.includes('canvas') && filename.endsWith('.json'))
    .sort();
  for (const filename of files) {
    const canvas = JSON.parse(fs.readFileSync(`public/workflows/${filename}`, 'utf8'));
    const nodes = new Map(canvas.nodes.map((node: { id: number }) => [node.id, node]));
    const links = new Map(canvas.links.map((link: [number, number, number, number, number, string]) => [link[0], link]));
    for (const node of canvas.nodes) {
      for (const input of node.inputs ?? []) {
        if (input.link == null) continue;
        const link = links.get(input.link);
        assert.ok(link, `${filename}: missing link ${input.link}`);
        assert.equal(link[3], node.id, `${filename}: input target mismatch`);
        assert.equal(link[4], node.inputs.indexOf(input), `${filename}: input slot mismatch`);
      }
      for (const output of node.outputs ?? []) {
        for (const linkId of output.links ?? []) {
          const link = links.get(linkId);
          assert.ok(link, `${filename}: missing output link ${linkId}`);
          assert.equal(link[1], node.id, `${filename}: output source mismatch`);
          assert.equal(link[2], output.slot_index, `${filename}: output slot mismatch`);
        }
      }
    }
    for (const link of canvas.links) {
      const source = nodes.get(link[1]);
      const target = nodes.get(link[3]);
      assert.ok(source && target, `${filename}: dangling node in link ${link[0]}`);
      assert.equal(target.inputs?.[link[4]]?.link, link[0], `${filename}: link target record mismatch`);
    }
  }
});

test('auto-binds the MiniMax H3 multimodal node', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/minimax-h3-production-t2v-i2v.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  assert.deepEqual(converted.binding.mainImage, { nodeId: '6', inputKey: 'first_frame', valueType: 'image', required: false });
  assert.deepEqual(converted.binding.endFrame, { nodeId: '6', inputKey: 'last_frame', valueType: 'image', required: false });
  assert.deepEqual(converted.binding.positivePrompt, { nodeId: '6', inputKey: 'prompt' });
  assert.deepEqual(converted.binding.width, { nodeId: '6', inputKey: 'width' });
  assert.deepEqual(converted.binding.frameLength, { nodeId: '6', inputKey: 'length' });
  assert.equal(converted.binding.outputs?.[0].nodeId, '15');
});

test('preserves MiniMax H3 reference autogrow names and links', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/minimax-h3-production-reference-t2v-canvas.json', 'utf8'));
  const reference = canvas.nodes.find((node: { type: string }) => node.type === 'MiniMaxH3ReferenceToVideo');
  assert.ok(reference);
  const imageInputs = reference.inputs.filter((input: { type: string }) => input.type === 'IMAGE');
  assert.deepEqual(imageInputs.map((input: { name: string; label?: string }) => [input.name, input.label]), [
    ['ref_images.ref_image_0', 'ref_image_0'],
    ['ref_images.ref_image_1', 'ref_image_1'],
    ['ref_images.ref_image_2', 'ref_image_2'],
    ['ref_images.ref_image_3', 'ref_image_3'],
    ['ref_images.ref_image_4', 'ref_image_4'],
    ['ref_images.ref_image_5', 'ref_image_5'],
  ]);
  const converted = convertComfyCanvasToApi(canvas);
  const inputs = (converted.workflowJson['6'] as { inputs: Record<string, unknown> }).inputs;
  for (let index = 0; index < 6; index += 1) {
    assert.deepEqual(inputs[`ref_images.ref_image_${index}`], [String(22 + index), 0]);
    assert.equal(inputs[`ref_image_${index}`], undefined);
  }
});

test('converts the dynamic MiniMax H3 media canvas and exposes the media loader binding', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/minimax-h3-production-reference-t2v-upscale-canvas.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  const template = {
    id: 'dynamic-h3', name: 'dynamic-h3', version: '1', workflowJson: converted.workflowJson,
    binding: { ...converted.binding, mediaLoader: { nodeId: '36', inputKey: 'media_state', mediaType: 'manifest' as const } },
    capabilities: capabilitiesFromBinding({ ...converted.binding, mediaLoader: { nodeId: '36', inputKey: 'media_state', mediaType: 'manifest' as const } }, converted.workflowJson),
    source: 'imported' as const, licenseStatus: 'pending' as const, createdAt: 0, updatedAt: 0,
  };
  assert.equal(validateWorkflowTemplate(template).valid, true);
  assert.equal(converted.workflowJson['36'].class_type, 'MiniMaxH3MediaLoader');
  assert.equal(converted.workflowJson['16'].inputs.references[0], '36');
  assert.deepEqual((converted.workflowJson['6'].inputs['ref_images.ref_image_8']), ['16', 9]);
  assert.deepEqual((converted.workflowJson['6'].inputs['ref_videos.ref_video_2']), ['16', 12]);
  assert.deepEqual((converted.workflowJson['6'].inputs['ref_audios.ref_audio_2']), ['16', 18]);
});

test('auto-binds the LTX two-step prompt, image, frames, seeds and output', () => {
  const canvas = JSON.parse(fs.readFileSync('public/workflows/ltx23-two-step.json', 'utf8'));
  const converted = convertComfyCanvasToApi(canvas);
  assert.equal(converted.binding.mainImage?.nodeId, '2004');
  assert.equal(converted.binding.positivePrompt?.nodeId, '2483');
  assert.equal(converted.binding.negativePrompt?.nodeId, '2612');
  assert.equal(converted.binding.width?.nodeId, '3059');
  assert.equal(converted.binding.frameLength?.nodeId, '4988');
  assert.equal(converted.binding.frameRate?.nodeId, '4989');
  assert.equal(converted.binding.seedBindings?.length, 2);
  assert.equal(converted.binding.outputs?.[0].nodeId, '4852');
});
