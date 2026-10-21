// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 上一镜尾帧承接锚的取帧与占位检测
 *
 * 背景：H3 的"上一镜尾帧"承接锚若直接取导演台 endFrameImageUrl 字段，可能是
 * "计划边界帧"而非真实结尾——导演台允许尾帧来源为 next-scene（下一镜首帧）或
 * prev-scene-cascade（旧首帧级联占位），于是生成视频会从"上一个的首帧"开场。
 *
 * 正确优先级：
 *   ① 上一镜有生成视频 → 从视频提取【实际最后一帧】；
 *   ② 无视频 → 回退导演台尾帧字段；
 *   ③ 回退时若尾帧图与上一镜首帧图是同一张（占位/未真生成）→ 跳过并提示。
 */

/** 两张图片 URL 是否为同一张图（data URL 或 http URL；空值不算） */
export function isSameImage(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a || '').trim();
  const y = (b || '').trim();
  return x.length > 0 && x === y;
}

/** prev-frame 参考图是否与上一镜首帧是同一张图（= 级联占位 / 未真正生成尾帧） */
export function isStalePrevFrame(
  assetDataUrl: string | null | undefined,
  assetHttpUrl: string | null | undefined,
  prevFirstUrl: string | null | undefined,
): boolean {
  return isSameImage(assetDataUrl, prevFirstUrl) || isSameImage(assetHttpUrl, prevFirstUrl);
}

export interface PrevTailResolution {
  /** 用于承接/续拍的尾帧图 URL */
  dataUrl: string;
  httpUrl: string | null;
  /** 是否来自上一镜视频的实际尾帧（而非"计划边界帧"字段） */
  extractedFromVideo: boolean;
  /** 回退字段时发现"尾帧==首帧"（级联占位 / 未真正生成尾帧） */
  stale: boolean;
}

export interface PrevShotLike {
  name?: string | null;
  videoUrl?: string | null;
  lastFrameUrl?: string | null;
  lastFrameHttpUrl?: string | null;
  firstFrameUrl?: string | null;
  firstFrameHttpUrl?: string | null;
}

/**
 * 解析上一镜的真实尾帧（承接锚 / 续拍统一入口）：
 * ① 上一镜有生成视频 → 提取【实际最后一帧】（优先，忽略可能是"计划边界帧/旧首帧占位"的字段）；
 * ② 提取失败 → 返回 null（不静默回退到可能的首帧占位字段，调用方负责提示）；
 * ③ 无视频 → 回退 lastFrameUrl 字段，并标记 stale（字段与首帧同图 = 级联占位/未真生成）。
 */
export async function resolvePrevTailFrame(prevShot: PrevShotLike | null | undefined): Promise<PrevTailResolution | null> {
  if (!prevShot) return null;
  if (prevShot.videoUrl?.trim()) {
    const extracted = await extractVideoLastFrame(prevShot.videoUrl);
    if (extracted) {
      return { dataUrl: extracted, httpUrl: null, extractedFromVideo: true, stale: false };
    }
    return null;
  }
  const tailUrl = prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || '';
  if (!tailUrl.trim()) return null;
  const firstUrl = (prevShot.firstFrameUrl || prevShot.firstFrameHttpUrl || '').trim();
  const stale = !!firstUrl && isStalePrevFrame(prevShot.lastFrameUrl, prevShot.lastFrameHttpUrl, firstUrl);
  return {
    dataUrl: prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || '',
    httpUrl: prevShot.lastFrameHttpUrl || null,
    extractedFromVideo: false,
    stale,
  };
}

/**
 * 从本地视频（local-image:// / file:// / http）提取最后一帧为 JPEG data URL。
 * 用于「上一镜尾帧承接锚」：优先用上一镜生成视频的实际结尾帧。
 */
export function extractVideoLastFrame(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      video.remove();
      resolve(value);
    };
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    video.src = url;
    video.onloadedmetadata = () => {
      const duration = Number(video.duration) || 0;
      try {
        video.currentTime = Math.max(0, duration - 0.05);
      } catch {
        finish(null);
      }
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 768;
        canvas.height = video.videoHeight || 768;
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        finish(null);
      }
    };
    video.onerror = () => finish(null);
    // 兜底超时：某些环境 seek 不触发 onseeked
    setTimeout(() => finish(null), 8000);
  });
}
