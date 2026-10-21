import { describe, expect, it } from 'vitest';
import { DEGRADED_CELL_RATIO, pickDegradedViewpointIds } from '@/lib/scene/degraded-cells';

/**
 * 回归护栏：用户实际遇到的那次「六张里就一张还是糊的」。
 *
 * 现场数据（2026-09 灵堂场景，真实落盘尺寸）：
 *   联合图 1280x720 → 3x3 切格 → floor(1280/3)=426, floor(720/3)=240
 *   5 张逐视角成功 = 1280x720，第 6 张（孔雨绵过肩视角）失败 → 保留 426x240 的切割小图
 * 结果就是卡片上"有一张依旧很模糊，看起来是失败了"。
 *
 * 判据必须基于同批次内部的**相对**尺寸：若拿"是否达到请求的 2K"来判，
 * 这批 6 张全都（包括 5 张好的）不达标，会把好图也重跑一遍。
 */
describe('degraded cell detection', () => {
  const realRun = [
    { viewpointId: 'coffin_front', width: 1280 },
    { viewpointId: 'coffin_surface', width: 1280 },
    { viewpointId: 'entrance_backlit', width: 1280 },
    { viewpointId: 'incense_villagers', width: 1280 },
    { viewpointId: 'over_shoulder_daughter', width: 426 }, // ← 兜底格
    { viewpointId: 'coffin_sitting', width: 1280 },
  ];

  it('picks exactly the fallback cell of the real 灵堂 run', () => {
    expect(pickDegradedViewpointIds(realRun)).toEqual(['over_shoulder_daughter']);
  });

  it('does not flag a uniformly downgraded batch (relay caps everyone at 1280x720)', () => {
    // 端点给不了 2K 时全部视角都是 1280x720 —— 没有"更小的那个"，不该判为失败
    expect(pickDegradedViewpointIds(realRun.filter(v => v.viewpointId !== 'over_shoulder_daughter')))
      .toEqual([]);
  });

  it('只有低于阈值（严格小于）才判为兜底格', () => {
    // 426/1280 ≈ 0.333，远低于 0.6；而兄弟图之间不应有 40% 以上的差距
    expect(426 / 1280).toBeLessThan(DEGRADED_CELL_RATIO);
    // 阈值 = 1000 * 0.6 = 600：599 判失败，600 不判
    expect(pickDegradedViewpointIds([
      { viewpointId: 'a', width: 1000 },
      { viewpointId: 'b', width: 599 },
    ])).toEqual(['b']);
    expect(pickDegradedViewpointIds([
      { viewpointId: 'a', width: 1000 },
      { viewpointId: 'b', width: 600 },
    ])).toEqual([]);
  });

  it('flags unreadable images (cannot prove they are HD plates)', () => {
    expect(pickDegradedViewpointIds([
      { viewpointId: 'a', width: 1280 },
      { viewpointId: 'b', width: null },
    ])).toEqual(['b']);
  });

  it('returns nothing when no size could be read at all', () => {
    expect(pickDegradedViewpointIds([
      { viewpointId: 'a', width: null },
      { viewpointId: 'b', width: null },
    ])).toEqual([]);
    expect(pickDegradedViewpointIds([])).toEqual([]);
  });
});
