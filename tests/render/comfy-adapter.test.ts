import assert from 'node:assert/strict';
import test from 'node:test';
import { ComfyUIAdapter } from '../../src/lib/render/providers/comfyui-adapter.ts';
import { useWorkflowStore } from '../../src/stores/workflow-store.ts';
import type { WorkflowTemplate } from '../../src/lib/render/workflow-template.ts';
import type { GenerationJob } from '../../src/lib/render/types.ts';

function template(): WorkflowTemplate {
  return {
    id: 'minimax-h3-production-reference-t2v-upscale-canvas', name: 'mock-comfy', version: '1', source: 'imported', licenseStatus: 'mit',
    createdAt: 0, updatedAt: 0,
    workflowJson: {
      '1': { inputs: { text: 'old prompt' } }, '11': { inputs: { media_state: 'old media' } },
      '7': { inputs: { text: 'old prompt' } }, '8': { inputs: { value: 1 } },
      '9': { inputs: { noise_seed: 1 } }, '10': { inputs: {} },
    },
    binding: {
      motionPrompt: { nodeId: '7', inputKey: 'text' },
      mediaLoader: { nodeId: '11', inputKey: 'media_state', mediaType: 'manifest' },
      seed: { nodeId: '9', inputKey: 'noise_seed' },
      outputs: [{ nodeId: '10', role: 'video_result', kind: 'video' }],
    },
    capabilities: {
      mainImage: false, startFrame: false, endFrame: false,
      characterReference: false, sceneReference: false, locationReference: false,
      seed: true, motionPrompt: true, duration: false, subtitle: false, referenceMedia: true,
    },
  };
}

test('uploads only selected H3 material media and archives declared output', async () => {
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
        assert.equal(workflowJson['7'].inputs.text, 'camera pan');
        assert.equal(workflowJson['8'].inputs.value, 1);
        assert.equal(workflowJson['9'].inputs.noise_seed, 1);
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
        referenceMedia: [{ uri: '/tmp/material.png', kind: 'picture', name: 'material', description: { text: 'detailed material reference', source: 'manual', status: 'ready', updatedAt: 1 } }], durationSeconds: 5, seed: 42,
      },
    };
    const result = await adapter.submit(request);
    assert.equal(result.remoteTaskId, '123e4567-e89b-12d3-a456-426614174000');
    assert.equal(calls.upload.length, 1);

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
