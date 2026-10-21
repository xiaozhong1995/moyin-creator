// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Image size probing & verification
 *
 * 生图链路里最容易静默失败的一环：请求 2K，端点只回 1K 甚至 1280x720。
 * 联合图被切成 N 格后缩水会被放大 N 倍（3x3 → 每格只剩请求面积的 1/9），
 * 而且不会有任何报错 —— 只是"看起来糊"。
 *
 * 因此所有生图入口都应调用 verifyImageSize() 做一次体检，把静默降级变成显式告警。
 */

export interface ImageSize {
  width: number;
  height: number;
}

export interface SizeCheckResult {
  ok: boolean;
  actual: ImageSize | null;
  expected: ImageSize | null;
  /** 人话告警；ok=true 时为 undefined */
  warning?: string;
}

/**
 * 容忍度：短边低于请求值的 90% 才判定为「未按分辨率出图」。
 * Gemini 的 2K 实际输出 2752x1536 (> 2560x1440)，不能误报。
 */
const MIN_EDGE_RATIO = 0.9;

/** 读取任意图片源的像素尺寸（dataURL / blob / http(s) / file:// 均可） */
export function probeImageSize(src: string): Promise<ImageSize | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * 校验一张图的真实像素是否达到请求值。
 * 只告警、不抛错 —— 生图端降级不该中断整条流水线，但必须让人看见。
 */
export async function verifyImageSize(
  src: string,
  expected: ImageSize | null | undefined,
  label = '图片',
): Promise<SizeCheckResult> {
  const actual = await probeImageSize(src);

  if (!actual) {
    console.warn(`[ImageSize] ${label}: 无法读取尺寸`);
    return {
      ok: false,
      actual: null,
      expected: expected ?? null,
      warning: `${label}：无法读取返回图尺寸`,
    };
  }

  if (!expected) {
    console.log(`[ImageSize] ${label}: 实际 ${actual.width}x${actual.height}（未指定期望尺寸）`);
    return { ok: true, actual, expected: null };
  }

  console.log(
    `[ImageSize] ${label}: 实际 ${actual.width}x${actual.height} / 请求 ${expected.width}x${expected.height}`,
  );

  const underWidth = actual.width < expected.width * MIN_EDGE_RATIO;
  const underHeight = actual.height < expected.height * MIN_EDGE_RATIO;
  if (!underWidth && !underHeight) {
    return { ok: true, actual, expected };
  }

  return {
    ok: false,
    actual,
    expected,
    warning:
      `${label}：请求 ${expected.width}x${expected.height}，实际只返回 ${actual.width}x${actual.height}`
      + '（生图端未按分辨率出图，建议换用支持 2K/4K 的图片模型）',
  };
}

/**
 * 批量体检，返回去重后的告警列表（可直接丢给 toast）。
 */
export async function verifyImageSizes(
  items: Array<{ src: string; label: string }>,
  expected: ImageSize | null | undefined,
): Promise<{ warnings: string[]; allOk: boolean; checks: SizeCheckResult[] }> {
  const checks = await Promise.all(items.map((it) => verifyImageSize(it.src, expected, it.label)));
  const warnings = [...new Set(checks.map((c) => c.warning).filter((w): w is string => !!w))];
  return { warnings, allOk: warnings.length === 0, checks };
}
