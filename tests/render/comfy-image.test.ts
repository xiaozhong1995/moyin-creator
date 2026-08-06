import assert from 'node:assert/strict';
import test from 'node:test';
import { getAdapter } from '../../src/lib/render/render-router.ts';
import { validateWorkflowTemplate } from '../../src/lib/render/workflow-template.ts';
import { useAppSettingsStore } from '../../src/stores/app-settings-store.ts';
import { getComfyUIImageDimensions, getComfyUIImageWorkflowId, getImageGenerationBackend } from '../../src/lib/ai/image-generator.ts';
import type { WorkflowTemplate } from '../../src/lib/render/workflow-template.ts';

test('legacy image settings default to provider_api', () => {
  useAppSettingsStore.setState({ imageGeneration: {
    backend: 'provider_api', useWorkstationPool: true, autoBoot: false, manualInstanceUrl: '',
  } });
  assert.equal(getImageGenerationBackend(), 'provider_api');
});

test('image and video ComfyUI backends are registered separately', () => {
  assert.notEqual(getAdapter('comfyui'), getAdapter('comfyui_image'));
});

test('image workflow requires exactly one image_result output', () => {
  const template: WorkflowTemplate = {
    id: 'image-contract', name: 'image-contract', version: '1', source: 'imported', licenseStatus: 'mit',
    createdAt: 0, updatedAt: 0,
    workflowJson: { '1': { inputs: {} }, '2': { inputs: {} } },
    binding: { outputs: [{ nodeId: '1', role: 'image_result', kind: 'image' }] },
    capabilities: { mainImage: false, startFrame: false, endFrame: false, characterReference: false, sceneReference: false, locationReference: false, seed: false, motionPrompt: false, duration: false, subtitle: false },
  };
  assert.equal(validateWorkflowTemplate(template).valid, true);
  template.binding.outputs = [
    { nodeId: '1', role: 'image_result', kind: 'image' },
    { nodeId: '2', role: 'image_result', kind: 'image' },
  ];
  assert.equal(validateWorkflowTemplate(template).valid, false);
});

test('reference image generation falls back to the text-to-image workflow when unset', () => {
  useAppSettingsStore.setState({ imageGeneration: {
    backend: 'comfyui',
    workflowId: 'comfy-image-text-to-image',
    referenceWorkflowId: undefined,
    useWorkstationPool: true,
    autoBoot: false,
    manualInstanceUrl: '',
  } });
  const settings = useAppSettingsStore.getState().imageGeneration;
  assert.equal(getComfyUIImageWorkflowId(settings, true), 'comfy-image-text-to-image');
});

test('ComfyUI image dimensions cover every supported aspect ratio', () => {
  const expected = {
    '1:1': [1024, 1024],
    '16:9': [1280, 720],
    '9:16': [720, 1280],
    '4:3': [1152, 864],
    '3:4': [864, 1152],
    '3:2': [1248, 832],
    '2:3': [832, 1248],
    '21:9': [1512, 648],
  } as const;
  for (const [aspectRatio, [width, height]] of Object.entries(expected)) {
    assert.deepEqual(getComfyUIImageDimensions({ aspectRatio: aspectRatio as keyof typeof expected }), { width, height });
  }
});
