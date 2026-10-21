import { describe, expect, it } from 'vitest';
import { applyShotMerge, validateShotMergePlan, type ShotMergeAction } from '@/lib/story-planning/shot-merger';

const baseShot = {
  beatId: 'beat_1',
  sourceText: '甲走进屋。',
  narrativeFunction: 'development' as const,
  shotPurpose: '展示动作',
  action: '动作描述',
  visualDescription: '中景',
  shotSize: 'MS',
  cameraAngle: 'eye',
  cameraPosition: '正面',
  cameraMovement: 'static',
  movementSpeed: 'static' as const,
  characterBlocking: '甲在中央',
  visualFocus: '甲',
  rhythm: '正常',
  duration: 5,
  durationReason: '动作简短',
  durationSource: 'ai' as const,
  startState: '屋外',
  endState: '屋内',
  needsEndFrame: false,
  continuity: { axis: '行动轴', screenSide: { 甲: 'center' as const } },
};

function makeShots(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...baseShot,
    id: `scene_1-shot-${index + 1}`,
    order: index + 1,
    beatId: `beat_${index + 1}`,
    continuity: {
      ...baseShot.continuity,
      previousShotId: index === 0 ? undefined : `scene_1-shot-${index}`,
    },
  }));
}

describe('validateShotMergePlan', () => {
  it('accepts a valid merge action', () => {
    const shots = makeShots(3);
    const action: ShotMergeAction = { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-2'], reason: '相邻重复反应' };
    expect(validateShotMergePlan(shots, [action])).toEqual({ valid: true });
  });

  it('rejects a keep shot that does not exist', () => {
    const shots = makeShots(2);
    const action: ShotMergeAction = { keepShotId: 'scene_1-shot-9', dropShotIds: ['scene_1-shot-2'], reason: 'x' };
    expect(validateShotMergePlan(shots, [action]).valid).toBe(false);
  });

  it('rejects a drop shot that does not exist', () => {
    const shots = makeShots(2);
    const action: ShotMergeAction = { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-9'], reason: 'x' };
    expect(validateShotMergePlan(shots, [action]).valid).toBe(false);
  });

  it('rejects dropping the keep shot itself', () => {
    const shots = makeShots(2);
    const action: ShotMergeAction = { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-1'], reason: 'x' };
    expect(validateShotMergePlan(shots, [action]).valid).toBe(false);
  });

  it('rejects processing the same shot twice', () => {
    const shots = makeShots(3);
    const actions: ShotMergeAction[] = [
      { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-2'], reason: 'a' },
      { keepShotId: 'scene_1-shot-2', dropShotIds: ['scene_1-shot-3'], reason: 'b' },
    ];
    expect(validateShotMergePlan(shots, actions).valid).toBe(false);
  });

  it('rejects an empty merge result', () => {
    const shots = makeShots(2);
    const action: ShotMergeAction = { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-2'], reason: 'x' };
    // 两镜被处理掉一镜，还剩一镜 → 合法；但若唯一剩余镜也被删则非法
    expect(validateShotMergePlan(shots, [action]).valid).toBe(true);
    const action2: ShotMergeAction = { keepShotId: 'scene_1-shot-1', dropShotIds: ['scene_1-shot-1', 'scene_1-shot-2'], reason: 'x' };
    expect(validateShotMergePlan(shots, [action2]).valid).toBe(false);
  });
});

describe('applyShotMerge', () => {
  it('drops redundant shots, renumbers ids and repairs continuity', () => {
    const shots = makeShots(4);
    const actions: ShotMergeAction[] = [
      { keepShotId: 'scene_1-shot-2', dropShotIds: ['scene_1-shot-3'], reason: '相邻重复' },
    ];
    const merged = applyShotMerge('scene_1', shots, actions);
    expect(merged.shots.map(shot => shot.id)).toEqual([
      'scene_1-shot-1', 'scene_1-shot-2', 'scene_1-shot-3',
    ]);
    expect(merged.shots.map(shot => shot.order)).toEqual([1, 2, 3]);
    expect(merged.shots[1].id).toBe('scene_1-shot-2');
    // 原 shot-3 被删 → 原 shot-4 变成新 shot-3，其 previousShotId 指向新 shot-2
    expect(merged.shots[2].id).toBe('scene_1-shot-3');
    expect(merged.shots[2].continuity.previousShotId).toBe('scene_1-shot-2');
    expect(merged.shots[0].continuity.previousShotId).toBeUndefined();
    expect(merged.audit.droppedIds).toEqual(['scene_1-shot-3']);
  });

  it('absorbs updated action and endState into the kept shot', () => {
    const shots = makeShots(2);
    const actions: ShotMergeAction[] = [{
      keepShotId: 'scene_1-shot-1',
      dropShotIds: ['scene_1-shot-2'],
      reason: '吸收',
      updatedAction: '甲走进屋并关门。',
      updatedEndState: '甲在屋内，门已关上。',
    }];
    const merged = applyShotMerge('scene_1', shots, actions);
    expect(merged.shots).toHaveLength(1);
    expect(merged.shots[0].action).toBe('甲走进屋并关门。');
    expect(merged.shots[0].endState).toBe('甲在屋内，门已关上。');
    expect(merged.audit.keptUpdates).toEqual([
      { id: 'scene_1-shot-1', field: 'action' },
      { id: 'scene_1-shot-1', field: 'endState' },
    ]);
  });

  it('is a no-op for an empty merge plan', () => {
    const shots = makeShots(3);
    const merged = applyShotMerge('scene_1', shots, []);
    expect(merged.shots.map(shot => shot.id)).toEqual(['scene_1-shot-1', 'scene_1-shot-2', 'scene_1-shot-3']);
    expect(merged.audit.droppedIds).toEqual([]);
  });
});
