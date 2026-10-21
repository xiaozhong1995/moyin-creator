// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 素材 → 工作流入参解析
 *
 * H3 云端工作流（comfyui_workflow）的素材入参同时支持两种形式：
 *   1. 公网可访问的 http(s) URL
 *   2. base64 内联数据（data URL，如 `data:image/jpeg;base64,...`）
 *
 * 因此这里统一按“能直接用就用、用不了才转码/上传”的顺序解析：
 *   - 已有公网 http(s) 地址（图床产物、云端图片地址）→ 直接复用，请求体最小
 *   - 图片：本地素材（data: 或 local-image:// 等本地文件）→ 就地转 base64 内联，**不依赖图床**
 *   - 音频/视频：体积通常较大，先尝试图床上传；图床不可用或上传失败时回退 base64 内联
 *
 * 关键点：`httpUrl` 字段里历史遗留的 `local-image://` 等本地路径**不是**公网地址，
 * 必须走校验（isPublicHttpUrl）后才会被复用，否则一律重新转码/上传。
 */

import { readImageAsBase64 } from '@/lib/image-storage';

/** 素材类型：图片走内联转码，音频/视频优先图床（视频即 MP4 续拍，云端经 ref_audio_N 接收） */
export type H3AssetKind = 'image' | 'audio' | 'video';

/** 最终采用的取值来源 */
export type H3AssetSource = 'http' | 'upload' | 'base64';

export interface H3AssetLike {
  /** data: URL / local-image:// / 本地路径 / 公网 URL */
  dataUrl?: string | null;
  /** 之前上传图床或云端返回的公网地址（可能为空、也可能是本地路径等脏数据） */
  httpUrl?: string | null;
}

export interface H3AssetResolverDeps {
  /** 本地文件 → base64 data URL */
  readLocalAsBase64: (path: string) => Promise<string | null>;
  /** 素材 → 公网 URL（图床） */
  uploadToHttpUrl: (source: string, uploadName?: string) => Promise<string>;
}

export interface ResolveH3AssetOptions {
  kind?: H3AssetKind;
  /** 图床上传命名用（不含扩展名时由上传实现按 MIME 补） */
  uploadName?: string;
  /**
   * 是否优先上传图床再回退 base64。
   * 默认：音频/视频 true，图片 false（图片直接内联，无需图床）。
   */
  preferUpload?: boolean;
  /** 测试注入口 */
  deps?: Partial<H3AssetResolverDeps>;
}

export interface ResolvedH3Asset {
  /** 可直接提交给工作流的取值：公网 http(s) URL 或 base64 data URL */
  value: string;
  source: H3AssetSource;
}

const DEFAULT_DEPS: H3AssetResolverDeps = {
  readLocalAsBase64: (path) => readImageAsBase64(path),
  // 动态引入：图床上传实现依赖 director 板块，避免本模块在非渲染环境（如单测）加载整条组件依赖链
  uploadToHttpUrl: async (source, uploadName) => {
    const { convertToHttpUrl } = await import('@/components/panels/director/use-video-generation');
    return convertToHttpUrl(source, { uploadName });
  },
};

/** 是否是可直接提交的公网 http(s) 地址（local-image:// 等本地路径不算） */
export function isPublicHttpUrl(value?: string | null): boolean {
  return /^https?:\/\//i.test((value || '').trim());
}

/** 是否已是内联数据（data: URL） */
export function isInlineDataUrl(value?: string | null): boolean {
  return /^data:/i.test((value || '').trim());
}

/**
 * 官方接口对视频/音频参考参数的 MIME 要求（URL 或 base64，值范围）：
 *   [audio/mpeg, audio/wav, audio/mp4, audio/flac]
 * 视频（MP4）必须用 audio/mp4（不是 video/mp4），否则接口报"参数值非法"。
 * 将 data URL 的 MIME 收敛到上述集合；http(s) URL 或已合规的 MIME 原样返回。
 */
export function normalizeAudioDataUrl(value: string): string {
  const text = (value || '').trim();
  if (!text.startsWith('data:')) return text;
  const commaIndex = text.indexOf(',');
  if (commaIndex <= 0) return text;
  const header = text.slice(0, commaIndex);
  const payload = text.slice(commaIndex + 1);
  const mime = (header.match(/^data:([^;,]+)/i)?.[1] || '').toLowerCase();
  let target: string | null = null;
  if (mime === 'video/mp4' || mime === 'audio/mp4' || mime === 'video/x-m4v' || mime === 'application/mp4' || mime === 'audio/mp4a-latm') {
    target = 'audio/mp4';
  } else if (mime === 'audio/mpeg' || mime === 'audio/mp3' || mime === 'audio/mpeg3') {
    target = 'audio/mpeg';
  } else if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave' || mime === 'audio/vnd.wave') {
    target = 'audio/wav';
  } else if (mime === 'audio/flac' || mime === 'audio/x-flac') {
    target = 'audio/flac';
  }
  if (!target) return text;
  return `data:${target};base64,${payload}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : String(error);
}

/** 本地/内联素材 → base64 data URL；公网 URL 返回 null（交由 http 分支处理） */
async function toInlineSource(
  raw: string,
  deps: H3AssetResolverDeps
): Promise<string | null> {
  const value = (raw || '').trim();
  if (!value) return null;
  if (isInlineDataUrl(value)) return value;
  if (isPublicHttpUrl(value)) return null;

  try {
    const base64 = await deps.readLocalAsBase64(value);
    return base64 || null;
  } catch (error) {
    console.warn('[H3] 本地素材转 base64 失败:', errorMessage(error));
    return null;
  }
}

/**
 * 解析单个素材为工作流可直接使用的取值。
 * 三种可用来源都不可得时抛错（含素材描述，便于定位是第几张图/第几段音频）。
 * 音频/视频素材的 data URL 会统一规范化 MIME 到官方允许集合（audio/mpeg|wav|mp4|flac）。
 */
export async function resolveH3AssetSource(
  asset: H3AssetLike,
  options: ResolveH3AssetOptions = {}
): Promise<ResolvedH3Asset> {
  const result = await resolveH3AssetSourceRaw(asset, options);
  const isAudioLike = options.kind === 'audio' || options.kind === 'video';
  if (isAudioLike && result.value.startsWith('data:')) {
    return { ...result, value: normalizeAudioDataUrl(result.value) };
  }
  return result;
}

async function resolveH3AssetSourceRaw(
  asset: H3AssetLike,
  options: ResolveH3AssetOptions = {}
): Promise<ResolvedH3Asset> {
  const deps: H3AssetResolverDeps = { ...DEFAULT_DEPS, ...options.deps };
  const dataUrl = (asset.dataUrl || '').trim();
  const httpUrl = (asset.httpUrl || '').trim();
  const preferUpload = options.preferUpload ?? (options.kind === 'audio' || options.kind === 'video');

  // 1. 已有公网地址：直接复用（注意 local-image:// 等本地路径会被排除）
  if (isPublicHttpUrl(httpUrl)) return { value: httpUrl, source: 'http' };
  if (isPublicHttpUrl(dataUrl)) return { value: dataUrl, source: 'http' };

  // 2. 本地素材转 base64（图片默认就走这条，不碰图床）
  const inline = await toInlineSource(dataUrl, deps);
  if (inline && !preferUpload) return { value: inline, source: 'base64' };

  // 3. 音频/视频：先尝试图床，失败则回退 base64
  if (preferUpload) {
    const uploadSource = inline || dataUrl;
    if (uploadSource) {
      try {
        const uploaded = await deps.uploadToHttpUrl(uploadSource, options.uploadName);
        if (isPublicHttpUrl(uploaded)) return { value: uploaded, source: 'upload' };
        console.warn('[H3] 图床返回的地址不是公网 URL，改用 base64 内联:', uploaded);
      } catch (error) {
        if (!inline) {
          throw new Error(`素材上传图床失败，且没有可内联的本地数据: ${errorMessage(error)}`);
        }
        console.warn('[H3] 图床不可用，改用 base64 内联:', errorMessage(error));
      }
    }
  }

  if (inline) return { value: inline, source: 'base64' };

  throw new Error('素材缺少可用数据（既没有本地文件，也没有公网 URL）');
}

/** 解析结果是否可以安全回写进 shot 的 httpUrl 字段（base64 不回写，避免持久化膨胀） */
export function toPersistableHttpUrl(resolved: ResolvedH3Asset): string | null {
  return resolved.source === 'base64' ? null : resolved.value;
}
