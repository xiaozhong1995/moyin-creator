// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 分镜显示序号
 *
 * `SplitScene.id` 是**稳定身份**：删除分镜时不再重编号，否则所有异步回填
 * （图片/视频/尾帧）、shotGroups[].sceneIds、预告片批量删除都会引用到错误的对象。
 * 代价是 id 不再等于列表序号，于是所有「分镜 N」文案都必须经此反查。
 */

/** 用稳定 id 反查当前显示序号（从 1 开始）；id 不在列表中时回退为 id + 1 */
export function displayOrdinal(scenes: Array<{ id: number }>, sceneId: number): number {
  const index = scenes.findIndex(scene => scene.id === sceneId);
  return (index >= 0 ? index : sceneId) + 1;
}
