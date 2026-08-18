import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeAdjacentShots } from '../../src/lib/script/shot-merger.ts';
import type { Shot } from '../../src/types/script.ts';

function shot(overrides: Partial<Shot> = {}): Shot {
  return {
    id: 'shot-1',
    index: 1,
    sceneRefId: 'scene-1',
    actionSummary: '动作',
    characterIds: ['hero'],
    characterVariations: {},
    imageStatus: 'idle',
    imageProgress: 0,
    videoStatus: 'idle',
    videoProgress: 0,
    duration: 3,
    continuityGroupId: 'scene-1-group-1',
    ...overrides,
  };
}

test('merges adjacent shots in the same continuity group', () => {
  const result = mergeAdjacentShots([
    shot({ id: 'shot-1', actionSummary: '接通电话', dialogue: '女主：喂', duration: 3 }),
    shot({ id: 'shot-2', index: 2, actionSummary: '继续通话', dialogue: '女主：你说', duration: 4 }),
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].duration, 7);
  assert.match(result[0].dialogue || '', /你说/);
  assert.deepEqual(result[0].sourceShotIds, ['shot-1', 'shot-2']);
});

test('does not merge across scenes or explicit cut reasons', () => {
  const result = mergeAdjacentShots([
    shot({ id: 'shot-1' }),
    shot({ id: 'shot-2', index: 2, cutReason: '情绪转折' }),
    shot({ id: 'shot-3', index: 3, sceneRefId: 'scene-2' }),
  ]);
  assert.equal(result.length, 3);
});

test('splits a continuity group at the 15 second generation boundary', () => {
  const result = mergeAdjacentShots([
    shot({ id: 'shot-1', duration: 8 }),
    shot({ id: 'shot-2', index: 2, duration: 8 }),
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].duration, 8);
  assert.equal(result[1].duration, 8);
});

test('clamps an isolated short shot to the provider minimum', () => {
  const result = mergeAdjacentShots([shot({ continuityGroupId: undefined, duration: 2 })]);
  assert.equal(result[0].duration, 4);
});
