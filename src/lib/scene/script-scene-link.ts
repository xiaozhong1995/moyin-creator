// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 场景库 Scene ↔ 剧本场景 ScriptScene 的关联解析
 *
 * 两边的 id 空间是分开的：
 *   - 场景库：`scene_1787755982604_9pd1ejk`（时间戳 + 随机后缀）
 *   - 剧本：  `scene_8`（短序号 id）
 *
 * 直接拿 `libraryScene.id` 去比对 `shot.sceneRefId` 永远不会成立 —— 症状是
 * 「该场景没有关联的分镜，将使用默认视角」，然后视角退化成关键词提取。
 *
 * 正确顺序：scriptSceneId（权威）→ 名称/地点精确命中 → 归一化名称包含命中。
 */

import type { ScriptScene, Shot } from '@/types/script';

/** 参与匹配的场景库场景字段（Scene 与若干轻量快照均可满足） */
export interface LibrarySceneLink {
  id?: string;
  name?: string;
  location?: string;
  scriptSceneId?: string;
}

const normalize = (value?: string) => (value || '').replace(/\s+/g, '').trim();

/**
 * 解析出场景库场景对应的剧本场景。
 * 解析不出来时返回 undefined（调用方应据此降级，而不是拿错误的 id 去比对）。
 */
export function findScriptSceneForLibraryScene(
  libraryScene: LibrarySceneLink | null | undefined,
  scriptScenes: ScriptScene[] | null | undefined,
): ScriptScene | undefined {
  if (!libraryScene || !scriptScenes || scriptScenes.length === 0) return undefined;

  // 1) 权威路径：场景由剧本流程创建时会写入来源剧本场景 id
  if (libraryScene.scriptSceneId) {
    const byId = scriptScenes.find(scene => String(scene.id) === String(libraryScene.scriptSceneId));
    if (byId) return byId;
  }

  const names = [libraryScene.name, libraryScene.location]
    .map(normalize)
    .filter(Boolean);
  if (names.length === 0) return undefined;

  // 2) 精确命中
  for (const name of names) {
    const exact = scriptScenes.find(scene => normalize(scene.name) === name || normalize(scene.location) === name);
    if (exact) return exact;
  }

  // 3) 包含命中 —— 场景库名常带视角后缀（如「1-1 柳溪村村口-全景」），
  //    剧本侧则是「1-1 柳溪村村口」。精确匹配失败时退到这里。
  for (const name of names) {
    const contains = scriptScenes.find(scene => {
      const sceneName = normalize(scene.name);
      const sceneLocation = normalize(scene.location);
      return (sceneName && (name.includes(sceneName) || sceneName.includes(name)))
        || (sceneLocation && (name.includes(sceneLocation) || sceneLocation.includes(name)));
    });
    if (contains) return contains;
  }

  return undefined;
}

/**
 * 取某个场景库场景名下的全部分镜。
 * 关联不上剧本场景时返回空数组（调用方据此走「无分镜」兜底）。
 */
export function findShotsForLibraryScene(
  libraryScene: LibrarySceneLink | null | undefined,
  scriptScenes: ScriptScene[] | null | undefined,
  shots: Shot[] | null | undefined,
): Shot[] {
  const scriptScene = findScriptSceneForLibraryScene(libraryScene, scriptScenes);
  if (!scriptScene || !shots || shots.length === 0) return [];
  return shots.filter(shot => String(shot.sceneRefId) === String(scriptScene.id));
}
