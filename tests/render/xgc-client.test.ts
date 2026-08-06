import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeXgcComfyUrl, normalizeXgcGpuModel, parseXgcAccount, parseXgcInstance, parseXgcInstances } from '../../electron/xgc-client.ts';

test('normalizes common GPU shorthand to the XGC documented model name', () => {
  assert.equal(normalizeXgcGpuModel('RTX 4090'), 'NVIDIA GeForce RTX 4090');
  assert.equal(normalizeXgcGpuModel('NVIDIA GeForce RTX 4090'), 'NVIDIA GeForce RTX 4090');
  assert.equal(normalizeXgcGpuModel('RTX 4090 D'), 'NVIDIA GeForce RTX 4090 D');
  assert.equal(normalizeXgcGpuModel('RTX 4090 D 48G'), 'NVIDIA GeForce RTX 4090 D 48G');
  assert.equal(normalizeXgcGpuModel('RTX 4090 48G'), 'NVIDIA GeForce RTX 4090 48G');
});

test('normalizes XGPU web URLs to the ComfyUI 8188 endpoint', () => {
  assert.equal(normalizeXgcComfyUrl('https://04tz6csqpratoif8-80.container.x-gpu.com'), 'https://04tz6csqpratoif8-8188.container.x-gpu.com');
  assert.equal(normalizeXgcComfyUrl('https://instance-8188.container.x-gpu.com'), 'https://instance-8188.container.x-gpu.com');
  assert.equal(normalizeXgcComfyUrl('https://instance-80.container.x-gpu.com/comfyui?view=1'), 'https://instance-8188.container.x-gpu.com/comfyui?view=1');
  assert.equal(normalizeXgcComfyUrl('https://comfy.example:8188'), 'https://comfy.example:8188');
});

test('parses XGC account identity and balance from wrapped payloads', () => {
  assert.deepEqual(parseXgcAccount(
    { data: { username: 'director-user' } },
    { data: { available_balance: '12.50' } },
  ), {
    identity: 'director-user',
    balance: 12.5,
    balanceLabel: '¥12.50',
  });
});

test('normalizes XGC instance aliases and ignores malformed entries', () => {
  assert.deepEqual(parseXgcInstance({
    instanceId: 'xgc-1', instanceName: 'moyin-comfyui', state: 'running', gpuModel: 'RTX 4090', webUrl: 'https://comfy.example',
  }), {
    id: 'xgc-1', name: 'moyin-comfyui', status: 'running', gpuModel: 'RTX 4090', createdAt: null, webUrl: 'https://comfy.example',
  });
  assert.equal(parseXgcInstance({ id: 'xgc-2', webUrl: 'https://xgc-2-80.container.x-gpu.com' })?.webUrl, 'https://xgc-2-8188.container.x-gpu.com');
  assert.equal(parseXgcInstance({ state: 'running' }), null);
  assert.equal(parseXgcInstances({ data: { items: [{ id: '1' }, { name: 'missing-id' }] } }).length, 1);
});
