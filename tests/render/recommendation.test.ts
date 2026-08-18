import assert from 'node:assert/strict';
import test from 'node:test';
import { recommendDirectorWorkflow } from '../../src/lib/render/workflow-recommendation.ts';

const base = (id: string, extras: Partial<Record<'startFrame' | 'endFrame' | 'sceneReference' | 'locationReference' | 'characterReference' | 'referenceMedia', boolean>> = {}) => ({
  id, name: id, version: '1', source: 'imported' as const, licenseStatus: 'mit' as const, workflowJson: {}, binding: {}, createdAt: 0, updatedAt: 0,
  capabilities: { mainImage: true, startFrame: Boolean(extras.startFrame), endFrame: Boolean(extras.endFrame), characterReference: Boolean(extras.characterReference), sceneReference: Boolean(extras.sceneReference), locationReference: Boolean(extras.locationReference), referenceMedia: Boolean(extras.referenceMedia), seed: false, motionPrompt: false, duration: false, subtitle: false },
});

test('always recommends the MiniMax H3 material workflow', () => {
  const inputs = { mode: 'multimodal' as const, main: undefined, startFrame: undefined, endFrame: undefined, sceneReferences: [], locationReferences: [], characterReferences: [], referenceMedia: [] };
  assert.equal(recommendDirectorWorkflow([base('i2v'), base('dynamic', { referenceMedia: true })], inputs).workflowId, 'dynamic');
});

test('old image roles do not affect recommendation', () => {
  const inputs = { mode: 'multimodal' as const, main: { role: 'main' as const, uri: 'old-main', source: 'explicit' as const }, startFrame: { role: 'start_frame' as const, uri: 'old-start', source: 'previous_shot' as const }, endFrame: { role: 'end_frame' as const, uri: 'old-end', source: 'explicit' as const }, sceneReferences: [{ role: 'scene' as const, uri: 'old-scene', source: 'explicit' as const }], locationReferences: [{ role: 'location' as const, uri: 'old-location', source: 'explicit' as const }], characterReferences: [{ role: 'character_reference' as const, uri: 'old-character', source: 'explicit' as const }], referenceMedia: [] };
  const result = recommendDirectorWorkflow([base('i2v'), base('dynamic', { referenceMedia: true })], inputs);
  assert.equal(result.workflowId, 'dynamic');
  assert.deepEqual(result.unsupported, []);
});

test('multimodal mode selects a media workflow even before slots are populated', () => {
  const inputs = {
    mode: 'multimodal' as const,
    main: undefined,
    startFrame: undefined,
    endFrame: undefined,
    sceneReferences: [],
    locationReferences: [],
    characterReferences: [],
    referenceMedia: [],
  };
  const result = recommendDirectorWorkflow([
    base('continuity', { startFrame: true }),
    base('dynamic-media', { referenceMedia: true }),
  ], inputs);
  assert.equal(result.workflowId, 'dynamic-media');
  assert.deepEqual(result.unsupported, []);
});

test('continuity mode selects the H3 temporal workflow', () => {
  const inputs = {
    mode: 'continuity' as const,
    main: { role: 'main' as const, uri: 'start.png', source: 'explicit' as const },
    startFrame: { role: 'start_frame' as const, uri: 'start.png', source: 'explicit' as const },
    endFrame: undefined,
    sceneReferences: [],
    locationReferences: [],
    characterReferences: [],
    referenceMedia: [],
  };
  const temporal = { ...base('temporal'), capabilities: { ...base('temporal').capabilities, referenceMode: 'continuity' as const, endFrame: true } };
  const media = { ...base('media', { referenceMedia: true }), capabilities: { ...base('media', { referenceMedia: true }).capabilities, referenceMode: 'multimodal' as const } };
  assert.equal(recommendDirectorWorkflow([media, temporal], inputs).workflowId, 'temporal');
});
