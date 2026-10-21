// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 图片 URL 归一化
 *
 * 中转站常在 url 字段返回数组（多图），这里统一收敛成单个字符串，
 * 供视频生成链路的各个分支复用。
 */

export function normalizeUrl(url: unknown): string | undefined {
  if (!url) return undefined;
  if (Array.isArray(url)) return url[0] || undefined;
  if (typeof url === 'string') return url;
  return undefined;
}
