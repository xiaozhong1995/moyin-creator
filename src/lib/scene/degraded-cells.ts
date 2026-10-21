// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 「这一格还是切割小图吗」的判定 —— 纯函数，便于单测。
 *
 * 为什么不能拿「是否达到请求的 2K」当判据：端点给不了 2K 时（gpt-image-2 实测只有
 * 1280x720），全部视角都不达标，那会把 6 张好图全判成失败、白烧一遍额度。
 * 真正可靠的特征是**同批次内部的相对尺寸**：切割小图的宽度只有兄弟图的一个零头
 * （实测 1280x720 的联合图切 3x3，兜底格只剩 426x240，即 33%）。
 */

/**
 * 相对阈值：某视角成片宽度不到「兄弟图最大宽度」的这个比例，判为兜底格。
 * 取 0.6 —— 兜底格实测在 33% 上下，而同一批成功图之间不会有这么大的差距。
 */
export const DEGRADED_CELL_RATIO = 0.6;

export interface ViewpointImageWidth {
  viewpointId: string;
  width: number | null;
}

/**
 * 按相对宽度挑出「明显比兄弟小」的视角 id。
 * 宽度读不出来（null）的也一并挑出：无法确认是高清成片的，宁可补跑一次。
 */
export function pickDegradedViewpointIds(sizes: ViewpointImageWidth[]): string[] {
  const widths = sizes.map((s) => s.width ?? 0).filter((w) => w > 0);
  if (widths.length === 0) return [];
  const threshold = Math.max(...widths) * DEGRADED_CELL_RATIO;
  return sizes.filter((s) => !s.width || s.width < threshold).map((s) => s.viewpointId);
}
