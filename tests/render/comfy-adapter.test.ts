import assert from 'node:assert/strict';
import test from 'node:test';
import { ComfyUIAdapter } from '../../src/lib/render/providers/comfyui-adapter.ts';
import { useWorkflowStore } from '../../src/stores/workflow-store.ts';
import type { WorkflowTemplate } from '../../src/lib/render/workflow-template.ts';
import type { GenerationJob } from '../../src/lib/render/types.ts';

function template(): WorkflowTemplate {
  const image = (value: string) => ({ inputs: { image: value } });
  return {
    id: 'mock-comfy', name: 'mock-comfy', version: '1', source: 'imported', licenseStatus: 'mit',
    createdAt: 0, updatedAt: 0,
    workflowJson: {
      '1': image('main-old'), '2': image('start-old'), '3': image('end-old'),
      '4': image('scene-old'), '5': image('location-old'), '6': image('character-old'),
      '7': { inputs: { text: 'old prompt' } }, '8': { inputs: { value: 1 } },
      '9': { inputs: { noise_seed: 1 } }, '10': { inputs: {} },
    },
    binding: {
      mainImage: { nodeId: '1', inputKey: 'image' },
      startFrame: { nodeId: '2', inputKey: 'image' },
      endFrame: { nodeId: '3', inputKey: 'image' },
      sceneReferences: [{ nodeId: '4', inputKey: 'image' }],
      locationReferences: [{ nodeId: '5', inputKey: 'image' }],
      characterReferences: [{ nodeId: '6', inputKey: 'image' }],
      motionPrompt: { nodeId: '7', inputKey: 'text' },
      duration: { nodeId: '8', inputKey: 'value' },
      seed: { nodeId: '9', inputKey: 'noise_seed' },
      outputs: [{ nodeId: '10', role: 'video_result', kind: 'video' }],
    },
    capabilities: {
      mainImage: true, startFrame: true, endFrame: true,
      characterReference: true, sceneReference: true, locationReference: true,
      seed: true, motionPrompt: true, duration: true, subtitle: false,
    },
  };
}

test('uploads six image roles, injects returned filenames, and archives declared output', async () => {
  const workflow = template();
  useWorkflowStore.setState({ templates: { [workflow.id]: workflow }, builtinsLoaded: true });
  const calls = { upload: [] as string[], prompts: 0, downloads: 0 };
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    renderAPI: {
      uploadComfyImage: async ({ localPath }: { localPath: string }) => {
        calls.upload.push(localPath);
        return { success: true, data: { filename: `remote-${calls.upload.length}.png`, subfolder: '', type: 'input' } };
      },
      submitComfyWorkflow: async ({ workflowJson }: { workflowJson: Record<string, any> }) => {
        calls.prompts++;
        assert.equal(workflowJson['1'].inputs.image, 'remote-1.png');
        assert.equal(workflowJson['2'].inputs.image, 'remote-1.png');
        assert.equal(workflowJson['3'].inputs.image, 'remote-2.png');
        assert.equal(workflowJson['4'].inputs.image, 'remote-4.png');
        assert.equal(workflowJson['5'].inputs.image, 'remote-5.png');
        assert.equal(workflowJson['6'].inputs.image, 'remote-3.png');
        assert.equal(workflowJson['7'].inputs.text, 'camera pan');
        assert.equal(workflowJson['8'].inputs.value, 5);
        assert.equal(workflowJson['9'].inputs.noise_seed, 42);
        return { success: true, data: { promptId: '123e4567-e89b-12d3-a456-426614174000' } };
      },
      getComfyTaskStatus: async () => ({
        success: true,
        data: {
          promptId: '123e4567-e89b-12d3-a456-426614174000', state: 'succeeded',
          outputs: [{ nodeId: '10', filename: 'shot.mp4', subfolder: '', type: 'output', viewUrl: 'http://comfy/view?filename=shot.mp4' }],
        },
      }),
      downloadComfyOutput: async () => {
        calls.downloads++;
        return { success: true, data: { localPath: 'local-image://videos/shot.mp4', filename: 'shot.mp4', sizeBytes: 100 } };
      },
    },
  };

  try {
    const adapter = new ComfyUIAdapter();
    const request = {
      projectId: 'project-1', type: 'video' as const, backend: 'comfyui' as const,
      workflowId: workflow.id, prompt: 'camera pan', inputAssetIds: [],
      parameters: {
        instanceUrl: 'http://comfy',
        mainImageUri: '/tmp/main.png', startFrameUri: '/tmp/main.png', endFrameUri: '/tmp/end.png',
        sceneReferenceUris: ['/tmp/scene.png'], locationReferenceUris: ['/tmp/location.png'],
        characterReferenceUris: ['/tmp/character.png'], durationSeconds: 5, seed: 42,
      },
    };
    const result = await adapter.submit(request);
    assert.equal(result.remoteTaskId, '123e4567-e89b-12d3-a456-426614174000');
    assert.equal(calls.upload.length, 5);

    const job: GenerationJob = {
      id: 'job-1', projectId: 'project-1', type: 'video', backend: 'comfyui', workflowId: workflow.id,
      remoteTaskId: result.remoteTaskId, instanceId: 'http://comfy', inputAssetIds: [], outputAssetIds: [],
      parameters: {}, status: 'succeeded', progress: 100, retryCount: 0, unknownOutcome: false,
      createdAt: 0, updatedAt: 0,
    };
    const status = await adapter.getStatus(job);
    assert.equal(status.status, 'succeeded');
    assert.equal(status.remoteOutputs?.[0]?.role, 'video_result');
    const assets = await adapter.downloadOutputs(job);
    assert.equal(assets.length, 1);
    assert.equal(assets[0].role, 'video_result');
    assert.equal(calls.prompts, 1);
    assert.equal(calls.downloads, 1);
  } finally {
    (globalThis as { window?: unknown }).window = previousWindow;
  }
});
