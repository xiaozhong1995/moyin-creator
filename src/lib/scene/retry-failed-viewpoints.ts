// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 补跑 / 单独重生成「逐视角」的某几张图。
 *
 * 为什么需要它：一次逐视角生图跑下来，通常只有 1 张挂在（中转站排队/限流/超时），
 * 而挂掉的那张会退回联合图切割小图 —— 1280x720 的联合图切 3x3，每格只剩 426x240，
 * 在卡片上就是"这张还是糊的、看起来是失败了"。修这一张的正规做法是重跑
 * 「联合图 + 全部视角」，代价是约 19 分钟和 7 张图额度，完全不成比例。
 *
 * 这里只重跑指定的那几个视角，并保证与已经成片的兄弟图一致：
 *   ① 锚图原样复用（不因分辨率不达标重新生成，否则补出来的图跟兄弟不是一个世界）
 *   ② 复用身份块/物件台账（由 generateViewpointImages 内部保证，用的是完整视角列表）
 *   ③ 构图画布参考直接取该视角子场景当前的图 —— 那张正是原来的切割小图，
 *      也就是第一批用的同一张 image 2，不需要再去切一遍联合图
 *
 * 除了「补失败的那几张」（retryFailedViewpoints），也支持用户对**任意**一张
 * 视角图单独重生成（regenerateViewpoints）：可传入编辑过的提示词
 * （promptOverrides），让「某一张不合要求 → 看它的提示词 → 改 → 单独出图」成为闭环。
 */

import { useSceneStore, type Scene } from '@/stores/scene-store';
import { generateViewpointImages } from '@/lib/scene/viewpoint-image-generator';
import { readImageAsBase64, saveImageToLocal } from '@/lib/image-storage';
import { probeImageSize } from '@/lib/scene/image-size';
import { pickDegradedViewpointIds } from '@/lib/scene/degraded-cells';

export { DEGRADED_CELL_RATIO, pickDegradedViewpointIds } from '@/lib/scene/degraded-cells';

// ==================== 单独重生成（任意视角，可带用户编辑的提示词） ====================

export interface RegenerateViewpointsInput {
  /** 父场景（视角子场景的 parentSceneId） */
  parentSceneId: string;
  /** 要（重新）生成的视角 id 列表；单独重生成时只传 1 个 */
  viewpointIds: string[];
  /** 目标分辨率，默认 2K（与逐视角主流程保持一致） */
  resolution?: '1K' | '2K' | '4K';
  /** 联合图/子场景用的宽高比；不传则从父场景封面推断，再不行按 16:9 */
  aspectRatio?: '16:9' | '9:16';
  /** 并发数，默认 1（单独重生成一次只出一张；补跑可调大） */
  concurrency?: number;
  /** 视角 id → 覆盖提示词（用户编辑过的完整提示词） */
  promptOverrides?: Record<string, string>;
  /**
   * 视角 id → 构图参考图。
   * 不传时自动取该视角子场景当前的图（第一批用的同一张 image 2）。
   * 子场景还没保存时（联合图面板的切割预览阶段），调用方需显式传入。
   */
  framingRefs?: Record<string, string>;
  /**
   * 是否把新图回写到子场景（覆盖当前图）。
   * - true（默认）：新图存盘并替换子场景 referenceImage；**覆盖前自动把原图归档到
   *   该子场景的 imageHistory**，保证重生成永远不丢原图。
   * - false：只生成并返回新图，完全不改场景（配合「保留原图」选项，新图由调用方另存）。
   */
  writeBack?: boolean;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

export interface RegenerateViewpointsResult {
  /** 本次请求重生成的视角数 */
  requested: number;
  succeeded: number;
  /** 重生成后仍然失败的视角 */
  failed: Array<{ viewpointId: string; name: string; error: string }>;
  /** 因找不到对应子场景而无法回写的视角名（图仍可通过 images 拿回） */
  skipped: string[];
  elapsedMs: number;
  message: string;
  /** 视角 id → 新图（base64 data URL）。子场景尚未保存时也能用它在预览里替换 */
  images: Record<string, string>;
  /** 视角 id → 本次实际使用的提示词（含用户覆盖） */
  prompts: Record<string, string>;
}

/** 父场景的视角子场景（一个视角一张卡） */
function childScenesOf(allScenes: Scene[], parentSceneId: string): Scene[] {
  return allScenes.filter(
    (s) => s.parentSceneId === parentSceneId && Boolean(s.viewpointId),
  );
}

/**
 * 存盘并返回可持久化的路径。
 * saveImageToLocal 在写盘失败时会退回原始 dataURL —— 那玩意儿塞进 zustand 持久化
 * 会让 scenes.json 膨胀几十 MB，所以写盘不成功时宁可不写（图仍在内存里能看）。
 */
async function persistImage(dataUrl: string, filename: string): Promise<string | null> {
  const saved = await saveImageToLocal(dataUrl, 'scenes', filename);
  if (saved.startsWith('local-image://')) return saved;
  console.error('[ViewpointRegen] 图片写盘失败，跳过回写:', filename, saved.slice(0, 40));
  return null;
}

/**
 * 为指定视角重新生成逐视角图，并把结果回写到对应子场景。
 *
 * - 视角列表 / 身份块 / 物件台账总是用父场景的**完整**视角定义：
 *   只有用同一份文本，新图才和旁边的兄弟图是一个世界。
 * - 真正生成哪几张由 viewpointIds 收敛（对应 generateViewpointImages 的 onlyViewpointIds）。
 * - 可传 promptOverrides 覆盖某几个视角的提示词（用户编辑后的完整文本）。
 *
 * 调用方需要自己防重入（按钮 disabled）+ toast。
 */
export async function regenerateViewpoints(
  input: RegenerateViewpointsInput,
): Promise<RegenerateViewpointsResult> {
  const {
    parentSceneId,
    viewpointIds,
    resolution = '2K',
    concurrency = 1,
    promptOverrides,
    framingRefs: providedFramingRefs,
    writeBack = true,
    onProgress,
    signal,
  } = input;
  const store = useSceneStore.getState();
  const parent = store.scenes.find((s) => s.id === parentSceneId);
  if (!parent) {
    throw new Error('父场景不存在（可能已被删除）');
  }

  const viewpoints = parent.viewpoints || [];
  if (viewpoints.length === 0) {
    throw new Error('该场景没有视角定义，无法重生成');
  }

  const ids = viewpointIds.filter(Boolean);
  if (ids.length === 0) {
    throw new Error('没有指定要重生成的视角');
  }

  const targetViewpoints = viewpoints.filter((vp) => ids.includes(vp.id));
  if (targetViewpoints.length === 0) {
    throw new Error('找不到指定视角对应的视角定义，无法重生成');
  }

  // 宽高比：优先入参，其次从父场景封面推断，最后 16:9
  let aspectRatio: '16:9' | '9:16' = input.aspectRatio ?? '16:9';
  if (!input.aspectRatio && parent.contactSheetImage) {
    const base64 = await readImageAsBase64(parent.contactSheetImage);
    const size = base64 ? await probeImageSize(base64) : null;
    if (size && size.height > size.width) aspectRatio = '9:16';
  }

  // ③ 构图参考 = 该视角子场景当前的那张图（正是第一批用的同一张 image 2）
  const framingRefs: Record<string, string> = { ...(providedFramingRefs || {}) };
  const childByViewpoint = new Map<string, Scene>();
  for (const child of childScenesOf(store.scenes, parentSceneId)) {
    if (!child.viewpointId || !ids.includes(child.viewpointId)) continue;
    childByViewpoint.set(child.viewpointId, child);
    if (!framingRefs[child.viewpointId] && child.referenceImage) {
      framingRefs[child.viewpointId] = child.referenceImage;
    }
  }

  onProgress?.(`正在重生成 ${targetViewpoints.length} 个视角（锚图沿用原图）...`);
  const gen = await generateViewpointImages({
    scene: {
      name: parent.name,
      location: parent.location,
      visualPrompt: parent.visualPrompt,
      notes: parent.notes,
      time: parent.time,
      atmosphere: parent.atmosphere,
      architectureStyle: parent.architectureStyle,
      colorPalette: parent.colorPalette,
      eraDetails: parent.eraDetails,
      lightingDesign: parent.lightingDesign,
      spatialLayout: parent.spatialLayout,
      keyProps: parent.keyProps,
      tags: parent.tags,
    },
    // 必须传**完整**视角列表：身份块与物件台账是「逐字相同」的锁，
    // 只有用与第一批完全相同的那份文本，重生成的图才和旁边的兄弟图是一个世界。
    // 真正要生成哪几个由 onlyViewpointIds 收敛。
    viewpoints: viewpoints.map((vp) => ({
      id: vp.id,
      name: vp.name,
      nameEn: vp.nameEn,
      keyProps: vp.keyProps,
      keyPropsEn: vp.keyPropsEn,
      gridIndex: vp.gridIndex,
    })),
    onlyViewpointIds: ids,
    promptOverrides,
    aspectRatio,
    resolution,
    styleId: parent.styleId,
    anchorImage: parent.referenceImage,
    framingRefs,
    concurrency,
    // 重生成本身就是为了救这张图，失败再自动重试一次，避免又要用户点第二遍
    retryFailed: true,
    onProgress: (p) => onProgress?.(p.message),
    signal,
  });

  // ---------- 回写：新图存盘 → 覆盖对应子场景（writeBack=false 时只生成、不改场景） ----------
  const skipped: string[] = [];
  const written: string[] = [];
  for (const [viewpointId, dataUrl] of Object.entries(gen.images)) {
    const child = childByViewpoint.get(viewpointId);
    if (!child) {
      // 视角没有对应的子场景卡片，图无处可挂 —— 说明父场景结构不完整，如实报告
      skipped.push(targetViewpoints.find((vp) => vp.id === viewpointId)?.name || viewpointId);
      continue;
    }
    if (!writeBack) {
      // 「保留原图」模式：只出图，不碰场景，由调用方决定新图去向
      written.push(viewpointId);
      continue;
    }
    // 覆盖前先把当前图归档到历史图片 —— 重新生成永远不丢原图
    const oldImage = child.referenceImage;
    const oldPrompt = child.viewpointPrompt || (parent.viewpointPrompts || {})[viewpointId];
    const historyEntry = oldImage
      ? { url: oldImage, ...(oldPrompt ? { prompt: oldPrompt } : {}), at: Date.now() }
      : null;
    const localPath = await persistImage(dataUrl, `${child.name || viewpointId}.png`);
    if (!localPath) {
      skipped.push(child.name || viewpointId);
      continue;
    }
    store.updateScene(child.id, {
      // 原图进历史（最新在前）
      ...(historyEntry ? { imageHistory: [historyEntry, ...(child.imageHistory || [])] } : {}),
      referenceImage: localPath,
      // 这张图用的提示词一并落盘，右侧详情面板可直接看到/再编辑
      viewpointPrompt: gen.prompts[viewpointId],
    });
    written.push(viewpointId);
  }

  // 重生成顺带生成了新锚图（父场景没有可用封面时）→ 也存下来当封面
  if (writeBack && gen.anchorGenerated && gen.anchorImage && !gen.anchorViewpointId) {
    const anchorPath = await persistImage(gen.anchorImage, `${parent.name || 'scene'}-锚图.png`);
    if (anchorPath) store.updateScene(parent.id, { referenceImage: anchorPath });
  }

  // ---------- 更新父场景：视角提示词台账 + 结局记录 ----------
  // ---------- 更新父场景：视角提示词台账 + 结局记录（writeBack=false 时跳过，不碰场景） ----------
  if (writeBack && Object.keys(gen.prompts).length > 0) {
    store.updateScene(parent.id, {
      viewpointPrompts: {
        ...(parent.viewpointPrompts || {}),
        ...gen.prompts,
      },
    });
  }

  const remaining = gen.failures;
  const seconds = Math.round(gen.elapsedMs / 1000);
  const recoveredNote = gen.recoveredViewpointIds.length > 0
    ? `（其中 ${gen.recoveredViewpointIds.length} 张重试后成功）`
    : '';
  const baseSummary = writeBack
    ? `逐视角重生成：${written.length}/${targetViewpoints.length} 张 · ${seconds} 秒${recoveredNote}`
    : `已生成 ${written.length}/${targetViewpoints.length} 张（未替换场景图片）· ${seconds} 秒${recoveredNote}`;

  // 体检明细要跟着落盘：只有"配置几"没有意义，得能看出"实测峰值几条在飞"、
  // 每张花了多久。补跑路径曾经漏了这一段，于是事后复盘时数据是空的。
  const diagnostics = gen.parallelism ? {
    concurrency: gen.parallelism.concurrentCount,
    peakInFlight: gen.parallelism.peakInFlight,
    avgMs: gen.parallelism.avgMs,
    anchorMs: gen.anchorMs,
    timings: (gen.timings ?? []).map((t) => ({
      name: t.name,
      ms: Math.max(0, t.endedAt - t.startedAt),
      refs: t.refCount ?? 0,
    })),
  } : {};

  if (writeBack) {
    if (remaining.length === 0) {
      store.updateScene(parent.id, {
        hdGeneration: {
          status: 'ok',
          message: baseSummary,
          at: Date.now(),
          failedViewpointIds: [],
          ...diagnostics,
        },
      });
    } else {
      store.updateScene(parent.id, {
        hdGeneration: {
          status: 'partial',
          message: `${baseSummary} · 仍未成功：${remaining.map((f) => `${f.name}（${f.error}）`).join('；')}`,
          at: Date.now(),
          failedViewpointIds: remaining.map((f) => f.viewpointId),
          ...diagnostics,
        },
      });
    }
  }

  const message = remaining.length === 0
    ? baseSummary
    : `${baseSummary} · 仍有 ${remaining.length} 张失败`;

  return {
    requested: targetViewpoints.length,
    succeeded: written.length,
    failed: remaining,
    skipped,
    elapsedMs: gen.elapsedMs,
    message,
    images: gen.images,
    prompts: gen.prompts,
  };
}

// ==================== 补跑失败视角（兼容旧入口） ====================

export interface RetryFailedViewpointsInput {
  /** 父场景（视角子场景的 parentSceneId） */
  parentSceneId: string;
  /** 目标分辨率，默认 2K（与逐视角主流程保持一致） */
  resolution?: '1K' | '2K' | '4K';
  /** 联合图/子场景用的宽高比；不传则从父场景封面推断，再不行按 16:9 */
  aspectRatio?: '16:9' | '9:16';
  /** 并发数，默认 2（与主流程保持一致；端点若串行则调大无效） */
  concurrency?: number;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

export type RetryFailedViewpointsResult = RegenerateViewpointsResult;

/**
 * 找出「成片仍然是切割小图」的视角 id。
 * 优先用 hdGeneration.failedViewpointIds（新记录会写），
 * 旧记录没有这个字段时按相对尺寸推断，好让历史场景也能被修。
 */
async function resolveFailedViewpointIds(
  parent: Scene,
  children: Scene[],
): Promise<{ ids: string[]; source: 'recorded' | 'inferred' | 'none' }> {
  const recorded = parent.hdGeneration?.failedViewpointIds;
  if (recorded && recorded.length > 0) {
    return { ids: recorded, source: 'recorded' };
  }

  const sizes = await Promise.all(
    children.map(async (child) => {
      const base64 = child.referenceImage ? await readImageAsBase64(child.referenceImage) : null;
      const size = base64 ? await probeImageSize(base64) : null;
      return { viewpointId: child.viewpointId as string, width: size?.width ?? null };
    }),
  );

  const ids = pickDegradedViewpointIds(sizes);
  return { ids, source: ids.length > 0 ? 'inferred' : 'none' };
}

/**
 * 补跑某个父场景里失败的逐视角图（只补失败的，不重跑联合图/全部视角）。
 *
 * 注意：调用方需要自己防重入（按钮 disabled）+ toast。
 */
export async function retryFailedViewpoints(
  input: RetryFailedViewpointsInput,
): Promise<RetryFailedViewpointsResult> {
  const { parentSceneId, resolution = '2K', concurrency = 2, onProgress, signal } = input;
  const store = useSceneStore.getState();
  const parent = store.scenes.find((s) => s.id === parentSceneId);
  if (!parent) {
    throw new Error('父场景不存在（可能已被删除）');
  }

  const viewpoints = parent.viewpoints || [];
  if (viewpoints.length === 0) {
    throw new Error('该场景没有视角定义，无法补跑');
  }

  const children = childScenesOf(store.scenes, parentSceneId);
  const { ids: failedIds, source } = await resolveFailedViewpointIds(parent, children);
  if (failedIds.length === 0) {
    return {
      requested: 0,
      succeeded: 0,
      failed: [],
      skipped: [],
      elapsedMs: 0,
      message: '没有需要补跑的视角（所有视角都已是高清成片）',
      images: {},
      prompts: {},
    };
  }
  console.log(`[ViewpointRetry] 需补跑 ${failedIds.length} 个视角（来源：${source}）`, failedIds);

  return regenerateViewpoints({
    parentSceneId,
    viewpointIds: failedIds,
    resolution,
    aspectRatio: input.aspectRatio,
    concurrency,
    onProgress,
    signal,
  });
}
