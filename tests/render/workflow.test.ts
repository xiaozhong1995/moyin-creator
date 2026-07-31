import assert from 'node:assert/strict';
import test from 'node:test';
import { buildComfyWorkflow, preflightWorkflow } from '../../src/lib/render/comfy-workflow-builder.ts';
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

test('falls back to the legacy motion prompt binding', () => {
  const source = template();
  delete source.binding.positivePrompt;
  const result = buildComfyWorkflow(source, { motionPrompt: 'legacy prompt' });
  assert.equal(result.workflowJson['7'].inputs.text, 'legacy prompt');
});

test('preflight rejects an unsupported actual input and missing required frame', () => {
  const source = template();
  source.capabilities.sceneReference = false;
  assert.equal(preflightWorkflow(source, { mainImageFilename: 'main.png', sceneReferenceFilenames: ['scene.png'] }).ok, false);
  assert.equal(preflightWorkflow(source, { mainImageFilename: 'main.png', requiredImageRoles: ['startFrame'] }).ok, false);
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
