import { describe, it, expect } from 'vitest';
import {
  resolveEffectivePrompt,
  applyOverrideToShots,
  filterShots,
  sortShots,
  type ShotTableRow,
} from '../prompt-overrides';

const row = (id: number, patch?: Partial<ShotTableRow>): ShotTableRow => ({
  id,
  imagePrompt: `prompt-${id}`,
  imagePromptZh: `提示词-${id}`,
  videoPrompt: `video-${id}`,
  imageStatus: 'completed',
  videoStatus: 'completed',
  ...patch,
});

describe('resolveEffectivePrompt（生成优先级：行级 > 既有）', () => {
  it('有覆盖时优先返回覆盖值', () => {
    const scene = row(1, { promptOverrides: { imagePrompt: 'override', source: 'table-global', updatedAt: 1 } });
    expect(resolveEffectivePrompt(scene.promptOverrides, scene.imagePrompt, 'imagePrompt')).toBe('override');
  });

  it('无覆盖时回退既有字段', () => {
    const scene = row(1);
    expect(resolveEffectivePrompt(scene.promptOverrides, scene.imagePrompt, 'imagePrompt')).toBe('prompt-1');
  });

  it('覆盖与既有都不存在时返回 undefined', () => {
    expect(resolveEffectivePrompt(undefined, undefined, 'videoPrompt')).toBeUndefined();
  });
});

describe('applyOverrideToShots（应用到所选行）', () => {
  it('append：新覆盖 = 有效提示词 + 追加文本，且不修改既有字段', () => {
    const scenes = [row(1), row(2), row(3)];
    const result = applyOverrideToShots(scenes, [1, 3], { field: 'imagePrompt', value: '，电影感、冷色调' }, 'append');
    expect(result.updatedIds).toEqual([1, 3]);
    expect(result.rejected).toEqual([]);
    expect(result.scenes[0].promptOverrides?.imagePrompt).toBe('prompt-1，电影感、冷色调');
    expect(result.scenes[0].imagePrompt).toBe('prompt-1'); // 既有字段逐字节不变
    expect(result.scenes[2].promptOverrides?.imagePrompt).toBe('prompt-3，电影感、冷色调');
    expect(result.scenes[1].promptOverrides).toBeUndefined(); // 未选中行不受影响
  });

  it('append 在已有覆盖上累加', () => {
    const scenes = [
      row(1, { promptOverrides: { imagePrompt: 'p1，电影感', source: 'table-global', updatedAt: 1 } }),
    ];
    const once = applyOverrideToShots(scenes, [1], { field: 'imagePrompt', value: '，冷色调' }, 'append');
    const twice = applyOverrideToShots(once.scenes, [1], { field: 'imagePrompt', value: '，高对比' }, 'append');
    expect(twice.scenes[0].promptOverrides?.imagePrompt).toBe('p1，电影感，冷色调，高对比');
  });

  it('replace：覆盖 = 完整替换值', () => {
    const scenes = [row(1)];
    const result = applyOverrideToShots(scenes, [1], { field: 'imagePromptZh', value: '全新描述' }, 'replace');
    expect(result.scenes[0].promptOverrides?.imagePromptZh).toBe('全新描述');
    expect(result.scenes[0].imagePromptZh).toBe('提示词-1');
  });

  it('replace 空值被拒绝且无写入', () => {
    const scenes = [row(1)];
    const result = applyOverrideToShots(scenes, [1], { field: 'imagePrompt', value: '   ' }, 'replace');
    expect(result.rejected).toEqual([{ sceneId: 1, reason: '替换模式不能为空' }]);
    expect(result.updatedIds).toEqual([]);
    expect(result.scenes[0].promptOverrides).toBeUndefined();
  });

  it('source 与 updatedAt 正确记录', () => {
    const scenes = [row(1)];
    const result = applyOverrideToShots(scenes, [1], { field: 'imagePrompt', value: 'x' }, 'replace', 'table-global', () => 123);
    expect(result.scenes[0].promptOverrides?.source).toBe('table-global');
    expect(result.scenes[0].promptOverrides?.updatedAt).toBe(123);
  });
});

describe('filterShots（按审查/媒体状态筛选）', () => {
  const scenes = [
    row(1, { mediaReview: { status: 'blocked', score: 40 } }),
    row(2, { mediaReview: { status: 'warning', score: 70 } }),
    row(3, { mediaReview: { status: 'passed', score: 90 } }),
    row(4),
    row(5, { imageStatus: 'idle' }),
    row(6, { videoStatus: 'failed' }),
  ];

  it('review=blocked', () => expect(filterShots(scenes, { review: 'blocked' }).map(s => s.id)).toEqual([1]));
  it('review=warning', () => expect(filterShots(scenes, { review: 'warning' }).map(s => s.id)).toEqual([2]));
  it('review=unreviewed（mediaReview 缺失）', () => expect(filterShots(scenes, { review: 'unreviewed' }).map(s => s.id)).toEqual([4, 5, 6]));
  it('status=no-image', () => expect(filterShots(scenes, { status: 'no-image' }).map(s => s.id)).toEqual([5]));
  it('status=failed', () => expect(filterShots(scenes, { status: 'failed' }).map(s => s.id)).toEqual([6]));
  it('组合：blocked + all', () => expect(filterShots(scenes, { review: 'blocked', status: 'all' }).map(s => s.id)).toEqual([1]));
});

describe('sortShots（排序）', () => {
  const scenes = [
    row(1, { mediaReview: { status: 'blocked', score: 40 } }),
    row(2, { mediaReview: { status: 'passed', score: 90 } }),
    row(3, { mediaReview: { status: 'warning', score: 70 } }),
    row(4),
  ];

  it('ordinal 升序/降序', () => {
    expect(sortShots(scenes, { by: 'ordinal', dir: 'asc' }).map(s => s.id)).toEqual([1, 2, 3, 4]);
    expect(sortShots(scenes, { by: 'ordinal', dir: 'desc' }).map(s => s.id)).toEqual([4, 3, 2, 1]);
  });

  it('review-score 升序（缺省 score 视为 -1 排最前）', () => {
    expect(sortShots(scenes, { by: 'review-score', dir: 'asc' }).map(s => s.id)).toEqual([4, 1, 3, 2]);
  });

  it('status：blocked < warning < passed < unreviewed，同等级按镜头号', () => {
    expect(sortShots(scenes, { by: 'status', dir: 'asc' }).map(s => s.id)).toEqual([1, 3, 2, 4]);
    expect(sortShots(scenes, { by: 'status', dir: 'desc' }).map(s => s.id)).toEqual([4, 2, 3, 1]);
  });

  it('不修改原数组', () => {
    const copy = [...scenes];
    sortShots(scenes, { by: 'status', dir: 'asc' });
    expect(scenes).toEqual(copy);
  });
});
