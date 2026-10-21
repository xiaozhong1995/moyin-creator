import { describe, expect, it } from 'vitest';
import { cleanPropLedger, normalizePropKey } from '@/lib/scene/viewpoint-image-generator';

/**
 * 回归护栏：物件台账曾经把真实场景里 33 条**原封不动**拼进提示词，
 * 里面有重复、有非道具标签、还有人形/面孔条目 —— 而同一提示词末尾又写着
 * "NO people, NO humans, NO figures, NO silhouettes"。一边要求画人一边禁止画人。
 *
 * 下面这组数据就是 2026-09-25 从真实场景（1-2 灵堂）提示词里抓出来的原文。
 */
const REAL_RAW = [
  '黑漆棺材（钉死状态）', '白色挽联/白布', '香炉与缭绕香烟', '木质长凳',
  '角落里的村民剪影（仅作为环境氛围暗示，非具体人物特写）',   // 人形 → 剔除
  'main',                                                   // 标签 → 剔除
  '出场1次',                                                // 标签 → 剔除
  '黑漆棺材（盖已钉死）', '白色孝布帷幔', '供桌与香炉', '黑漆棺材', // 与第 1 条重复
  '白孝布帷幔', '烛台', '香案', '黑漆棺盖', '表面划痕', '灰尘', '烛火反光',
  '门口逆光', '父亲剪影', '木棍', '母亲轮廓', '香炉', '青烟光柱', '村民剪影',
  '白孝布前景', '孔雨绵侧脸轮廓', '烛光', '父亲僵住面孔', '香烟光柱',
  '孔雨绵坐姿', '白孝布框景', '长影',
];

describe('prop ledger cleaning', () => {
  it('cuts the real 灵堂 ledger down and removes the contradictions', () => {
    const { entries, dropped } = cleanPropLedger(REAL_RAW);
    // 33 条原始数据里有一半以上是重复/标签/人形
    expect(REAL_RAW.length).toBe(33);
    // 33 条里超过四成是重复/标签/人形，剔除后应明显收敛
    expect(entries.length).toBeLessThanOrEqual(25);
    expect(dropped).toBeGreaterThanOrEqual(8);
    expect(entries.length).toBeLessThan(REAL_RAW.length);
    // 人形与面孔绝不允许再出现在「固定物件清单」里
    for (const bad of ['村民剪影', '父亲剪影', '父亲僵住面孔', '孔雨绵侧脸轮廓', '母亲轮廓', '孔雨绵坐姿']) {
      expect(entries.join('、')).not.toContain(bad);
    }
    // 非道具标签也不行
    expect(entries).not.toContain('main');
    expect(entries).not.toContain('出场1次');
    // 真正的道具必须留下（且只留一次）
    expect(entries.filter((e) => e.includes('黑漆棺材'))).toHaveLength(1);
    expect(entries).toContain('烛台');
    expect(entries).toContain('香案');
  });

  it('dedupes entries that differ only by parenthetical notes or spacing', () => {
    expect(normalizePropKey('黑漆棺材（钉死状态）')).toBe(normalizePropKey('黑漆棺材'));
    expect(normalizePropKey(' 白 孝 布 ')).toBe(normalizePropKey('白孝布'));
    const { entries } = cleanPropLedger(['黑漆棺材（盖已钉死）', '黑漆棺材', '黑漆棺材（钉死）']);
    expect(entries).toHaveLength(1);
  });

  it('keeps a clean ledger untouched', () => {
    const { entries, dropped } = cleanPropLedger(['烛台', '香案', '木凳']);
    expect(entries).toEqual(['烛台', '香案', '木凳']);
    expect(dropped).toBe(0);
  });

  it('drops empty and punctuation-only entries', () => {
    const { entries } = cleanPropLedger(['', '   ', '、', '烛台']);
    expect(entries).toEqual(['烛台']);
  });
});
