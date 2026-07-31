import assert from 'node:assert/strict';
import test from 'node:test';
import { recommendDirectorWorkflow } from '../../src/lib/render/workflow-recommendation.ts';

const base = (id: string, extras: Partial<Record<'startFrame' | 'endFrame' | 'sceneReference' | 'locationReference' | 'characterReference', boolean>> = {}) => ({
  id, name: id, version: '1', source: 'imported' as const, licenseStatus: 'mit' as const, workflowJson: {}, binding: {}, createdAt: 0, updatedAt: 0,
  capabilities: { mainImage: true, startFrame: Boolean(extras.startFrame), endFrame: Boolean(extras.endFrame), characterReference: Boolean(extras.characterReference), sceneReference: Boolean(extras.sceneReference), locationReference: Boolean(extras.locationReference), seed: false, motionPrompt: false, duration: false, subtitle: false },
});

test('prefers the smallest workflow that supports actual inputs', () => {
  const inputs = { main: { role: 'main' as const, uri: 'main', source: 'explicit' as const }, startFrame: { role: 'start_frame' as const, uri: 'start', source: 'fallback' as const }, endFrame: undefined, sceneReferences: [], locationReferences: [], characterReferences: [] };
  assert.equal(recommendDirectorWorkflow([base('main'), base('start', { startFrame: true }), base('full', { startFrame: true, endFrame: true })], inputs).workflowId, 'start');
});

test('reports unsupported roles instead of silently degrading', () => {
  const inputs = { main: { role: 'main' as const, uri: 'main', source: 'explicit' as const }, startFrame: undefined, endFrame: undefined, sceneReferences: [{ role: 'scene' as const, uri: 'scene', source: 'explicit' as const }], locationReferences: [], characterReferences: [] };
  const result = recommendDirectorWorkflow([base('main')], inputs);
  assert.deepEqual(result.unsupported, ['场景参考']);
});
