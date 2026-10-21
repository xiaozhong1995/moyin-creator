// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * MiniMax 海螺 H3 云端 API 客户端
 *
 * 协议（AutoDL 云上开放 ComfyUI 工作流，官方文档 https://autodl.art/docs/comfyui_api/，
 * 区别于 MiniMax 官方 /minimax/v1/* 接口）：
 * - 鉴权：Authorization 头为「裸 Token」（AutoDL ComfyUI 令牌，分组选 ComfyUI），
 *   不带 Bearer 前缀；见 令牌管理 https://autodl.art/large-model/tokens
 * - 全能参考模式（按 duration 自动路由）：
 *   · ≤10s → minimax_h3_image_audio_to_video_v2
 *     参数: prompt(≤10000) / duration(1-10) / resolution(480p竖|768p竖|480p横|768p横|480p(1:1)|768p(1:1)) /
 *           seed / ref_image_0(必填)..8 / ref_audio_0..2
 *   · 11-15s → minimax_h3_image_audio_to_video_v2_15s
 *     参数: prompt(≤20000) / duration(1-15) / resolution(480p竖|768p竖|480p横|768p横，无 1:1) /
 *           seed / ref_image_0(选填)..8 / ref_audio_0..2
 *   说明: ref_audio_0..2 支持 URL 或 base64，官方 MIME 值范围 [audio/mpeg, audio/wav, audio/mp4, audio/flac]；
 *         MP4 视频续拍必须用 audio/mp4（不是 video/mp4），客户端已统一内联并规范化 MIME
 *         （见 normalizeAudioDataUrl）；视频经 ref_audio_N 通道上传并在提示词中标注 <Video N>。
 * - 首尾帧模式:   POST {base}/api/v1/comfyui/comfyui_workflow/minimax_h3_lightx2v
 *   参数: prompt / duration(1-15) / resolution / first_frame / last_frame
 * - 提交返回: { code:"Success", data:{ task_id, status:"QUEUED", ... }, msg, request_id }
 * - 结果轮询: GET  {base}/api/v1/comfyui/comfyui_workflow/result/{task_id}
 *   返回: { data:{ status:"QUEUED"|"RUNNING"|"SUCCESS"|"FAILED"（部分工作流为 completed）,
 *           results:[{url,type:"video",file_type:"mp4"}] } }
 * - 结果 URL 有效期较短，拿到后须立即落盘（调用方 saveVideoToLocal）
 */

import { getFeatureConfig, getFeatureNotConfiguredMessage } from '@/lib/ai/feature-router';
import { retryOperation } from '@/lib/utils/retry';
import { H3_LIMITS, type H3Mode } from '@/stores/h3-store';

/** 工作流名（即接口路径最后一段） */
export const H3_WORKFLOWS = {
  frames: 'minimax_h3_lightx2v',
  omni: 'minimax_h3_image_audio_to_video_v2',
  /** 全能参考 15s 版：时长 1-15s、prompt ≤20000、分辨率仅 竖/横（无 1:1）、ref_image_0 选填 */
  omni15: 'minimax_h3_image_audio_to_video_v2_15s',
} as const;

/**
 * 全能参考工作流路由：时长 ≤10s 用基础版（支持 1:1 分辨率），11-15s 用 _15s 版（不支持 1:1）。
 * 基础版接口对 duration>10 直接报错（"参数: duration 的值: 15 大于最大值 10"）。
 */
export function resolveOmniWorkflow(duration?: number): string {
  return (duration ?? 5) > 10 ? H3_WORKFLOWS.omni15 : H3_WORKFLOWS.omni;
}

export const H3_API_BASE_PATH = '/api/v1/comfyui/comfyui_workflow';
export const H3_RESULT_PATH = '/api/v1/comfyui/comfyui_workflow/result';

/** 轮询配置 */
const POLL_INTERVAL = 3000;
const POLL_MAX_ATTEMPTS = 400; // 3s × 400 = 20 分钟

/** KeyManager 接口（与 director 板块一致，支持多 key 轮换） */
export interface H3KeyManager {
  getCurrentKey?: () => string | null;
  handleError: (status: number, errorText?: string) => boolean;
  getAvailableKeyCount: () => number;
  getTotalKeyCount: () => number;
}

export interface GenerateH3VideoParams {
  mode: H3Mode;
  /** H3 英文提示词（1-10000 字符） */
  prompt: string;
  duration?: number;
  resolution?: string;
  seed?: number | null;
  /** 首尾帧模式：首帧（公网 URL 或 base64 data URL，必填） */
  firstFrameUrl?: string | null;
  /** 首尾帧模式：尾帧（公网 URL 或 base64 data URL，必填） */
  lastFrameUrl?: string | null;
  /** 全能参考模式：参考图（≤9，公网 URL 或 base64 data URL） */
  refImageUrls?: string[];
  /** 全能参考模式：参考音频/MP4（≤3，公网 URL 或 base64 data URL） */
  refAudioUrls?: string[];
}

export interface GenerateH3VideoOptions {
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  /** 提交成功后立即回调任务 ID（调用方应立刻持久化，供重启后恢复检测使用） */
  onTaskId?: (taskId: string) => void;
  /** 传入则使用该供应商配置，否则读 h3_video 功能绑定 */
  config?: { baseUrl: string; apiKey: string; keyManager?: H3KeyManager };
}

export interface H3GenerateResult {
  url: string;
  taskId: string;
  /** 提交发生参数降级时的说明（如 15s 工作流拒绝参考音频 → 已去掉） */
  notice?: string;
}

// ==================== 内部工具 ====================

function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('用户已取消'));
    const tid = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(tid); reject(new Error('用户已取消')); }, { once: true });
  });
}

/** 从域名根拼接绝对路径（去掉 baseUrl 末尾斜杠与 /v1 之类的版本前缀） */
function getRootBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v\d+$/, '');
}

/**
 * AutoDL ComfyUI API 鉴权头使用裸 Token（官方文档：{"Authorization": <token>}，无 Bearer 前缀）。
 * 兼容用户误填 "Bearer xxx" 的情况：去掉前缀后原样发送。
 */
function normalizeAuthToken(key: string): string {
  return key.replace(/^Bearer\s+/i, '').trim();
}

/** 校验云 API 响应信封 {code, msg, data, request_id} */
function assertH3Envelope(data: any, context: string): any {
  if (data && typeof data === 'object' && data.code && data.code !== 'Success') {
    throw new Error(`${context}失败: ${data.msg || data.code}${data.request_id ? ` (request_id: ${data.request_id})` : ''}`);
  }
  return data;
}

export function validateH3Params(params: GenerateH3VideoParams): void {
  const prompt = (params.prompt || '').trim();
  if (!prompt) throw new Error('提示词不能为空');

  if (params.mode === 'frames') {
    if (prompt.length > 10000) throw new Error('提示词超过 10000 字符上限');
    if (!params.firstFrameUrl) throw new Error('首尾帧模式需要先帧图片');
    if (!params.lastFrameUrl) throw new Error('首尾帧模式需要尾帧图片');
    const d = params.duration ?? 5;
    if (d < H3_LIMITS.framesDuration.min || d > H3_LIMITS.framesDuration.max) {
      throw new Error(`首尾帧模式时长需在 ${H3_LIMITS.framesDuration.min}-${H3_LIMITS.framesDuration.max} 秒`);
    }
  } else {
    const d = params.duration ?? 5;
    const images = params.refImageUrls || [];
    const audios = params.refAudioUrls || [];
    if (images.length === 0) {
      throw new Error('全能参考模式至少需要 1 张参考图（接口 ref_image_0 必填）');
    }
    if (images.length > H3_LIMITS.maxRefImages) {
      throw new Error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
    }
    if (audios.length > H3_LIMITS.maxRefAudios) {
      throw new Error(`参考音频/视频最多 ${H3_LIMITS.maxRefAudios} 个`);
    }
    if (d < H3_LIMITS.omniDuration.min || d > H3_LIMITS.omniDuration.max) {
      throw new Error(`全能参考模式时长需在 ${H3_LIMITS.omniDuration.min}-${H3_LIMITS.omniDuration.max} 秒（≤10s 用基础工作流，11-15s 用 15s 工作流）`);
    }
    // 两个全能工作流的分辨率枚举一致：仅 竖/横 四档（1:1 已被接口证实不受支持 → 参数值非法）
    const res = params.resolution || '768p竖';
    if (!OMNI_RESOLUTIONS.includes(res as (typeof OMNI_RESOLUTIONS)[number])) {
      throw new Error(`分辨率「${params.resolution}」不受支持（可选：${OMNI_RESOLUTIONS.join('、')}）`);
    }
    if (d > 10) {
      // _15s 工作流：prompt ≤20000
      if (prompt.length > 20000) {
        throw new Error('提示词超过 20000 字符上限（15s 工作流）');
      }
    } else if (prompt.length > 10000) {
      throw new Error('提示词超过 10000 字符上限');
    }
  }
}

/** 全能参考模式合法分辨率（两个工作流通用，接口不支持的 1:1 已移除） */
const OMNI_RESOLUTIONS = ['480p竖', '768p竖', '480p横', '768p横'] as const;

/** 构建 H3 扁平参数请求体 */
export function buildH3RequestBody(params: GenerateH3VideoParams): Record<string, unknown> {
  const body: Record<string, unknown> = {
    prompt: (params.prompt || '').trim(),
    duration: params.duration ?? 5,
  };
  if (params.resolution) body.resolution = params.resolution;
  // seed 仅接受非负整数（接口拒绝非法 seed 会返回"参数值非法"）
  if (params.seed !== null && params.seed !== undefined && Number.isInteger(params.seed) && params.seed >= 0) {
    body.seed = params.seed;
  }

  if (params.mode === 'frames') {
    body.first_frame = params.firstFrameUrl;
    body.last_frame = params.lastFrameUrl;
  } else {
    (params.refImageUrls || []).forEach((url, i) => {
      if (url) body[`ref_image_${i}`] = url;
    });
    (params.refAudioUrls || []).forEach((url, i) => {
      if (url) body[`ref_audio_${i}`] = url;
    });
  }
  return body;
}

/**
 * 构造降级后的全能参考请求体：按需去掉 ref_audio_* / ref_image_* 参数
 * （部分工作流实际部署契约与文档不符，收到"参数值非法"时逐级降级重试）。
 */
export function buildDegradedOmniBody(
  body: Record<string, unknown>,
  dropAudio: boolean,
  dropImages: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (dropAudio && k.startsWith('ref_audio_')) continue;
    if (dropImages && k.startsWith('ref_image_')) continue;
    out[k] = v;
  }
  return out;
}

/**
 * 是否为笼统的"参数值非法"（未点名具体参数）。
 * 点名错误（含"参数: xxx"，如 duration 超限）保留原样抛出，不做降级以免掩盖真实原因。
 */
export function isGenericParamValueError(message: string): boolean {
  return /参数值非法|invalid param/i.test(message) && !/参数\s*[:：]/i.test(message);
}

/** 从提交/轮询响应中提取任务 ID */
function extractTaskId(data: any): string | null {
  const id =
    data?.data?.task_id ||
    data?.task_id ||
    data?.data?.id ||
    data?.id ||
    data?.request_id ||
    data?.result?.task_id ||
    data?.response?.task_id;
  return id ? String(id) : null;
}

/** 从轮询结果中提取视频 URL（优先 type==='video'） */
function extractVideoFromResults(data: any): string | null {
  const results = data?.data?.results || data?.results;
  if (!Array.isArray(results)) return null;
  const video = results.find((r: any) => r?.type === 'video' || r?.file_type === 'mp4') || results.find((r: any) => r?.url);
  const url = video?.url;
  return typeof url === 'string' && url ? url : null;
}

export interface PollH3TaskOptions {
  baseUrl: string;
  apiKey: string;
  keyManager?: H3KeyManager;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface PollH3TaskResult {
  status: 'completed' | 'failed' | 'timeout' | 'missing';
  url: string | null;
  error?: string;
}

/**
 * 轮询 H3 任务直到终态（不抛错，返回结构化结果）。
 * 生成流程与「重启/切页后恢复卡住任务」共用同一套进度检测。
 */
export async function pollH3TaskResult(
  taskId: string,
  options: PollH3TaskOptions,
): Promise<PollH3TaskResult> {
  const rootBase = getRootBaseUrl(options.baseUrl);
  const pollUrl = `${rootBase}${H3_RESULT_PATH}/${taskId}`;
  const maxAttempts = POLL_MAX_ATTEMPTS;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    options.onProgress?.(Math.min(5 + Math.floor((attempt / maxAttempts) * 94), 99));
    await sleepOrAbort(POLL_INTERVAL, options.signal);

    let pollData: any = null;
    let taskMissing = false;
    try {
      const currentKey = options.keyManager?.getCurrentKey?.() || options.apiKey;
      const resp = await fetch(pollUrl, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          'Authorization': normalizeAuthToken(currentKey),
        },
        signal: options.signal,
      });
      if (!resp.ok) {
        // 单次轮询失败容忍（网络抖动），但 404/410 视为任务丢失
        if (resp.status === 404 || resp.status === 410) {
          taskMissing = true;
        }
      } else {
        pollData = await resp.json().catch(() => null);
      }
    } catch (e: any) {
      if (e?.message === '用户已取消' || e?.name === 'AbortError') throw e;
      console.warn(`[H3] Poll attempt ${attempt + 1} failed:`, e?.message);
      continue;
    }

    if (taskMissing) {
      return { status: 'missing', url: null, error: `H3 任务不存在或已被清理: ${taskId}` };
    }
    if (!pollData) continue;

    const status = String(pollData?.data?.status ?? pollData?.status ?? '').toLowerCase();
    if (attempt % 5 === 0) {
      console.log(`[H3] Task ${taskId} poll #${attempt + 1}: ${status || '(unknown)'}`);
    }

    if (status === 'completed' || status === 'succeeded' || status === 'success') {
      pollData = assertH3Envelope(pollData, 'H3 结果查询');
      const videoUrl = extractVideoFromResults(pollData);
      options.onProgress?.(100);
      return {
        status: 'completed',
        url: videoUrl,
        error: videoUrl ? undefined : 'H3 任务完成但没有返回视频 URL',
      };
    }

    if (status === 'failed' || status === 'error' || status === 'cancelled' || status === 'canceled') {
      const errMsg =
        pollData?.data?.message ||
        pollData?.data?.error?.message ||
        pollData?.msg ||
        pollData?.error?.message ||
        'H3 视频生成失败';
      return { status: 'failed', url: null, error: typeof errMsg === 'string' ? errMsg : JSON.stringify(errMsg) };
    }
    // queued / running / 未知状态 → 继续轮询
  }

  return { status: 'timeout', url: null, error: 'H3 视频生成超时（超过 20 分钟）' };
}

// ==================== 主流程 ====================

/**
 * 提交 H3 生成任务并轮询直至完成，返回视频 URL。
 * 素材入参支持公网 http(s) URL，也支持 base64 内联数据（data URL）；
 * 具体选用哪种由调用方经 h3-asset-source 解析后传入。
 */
export async function generateH3Video(
  params: GenerateH3VideoParams,
  options?: GenerateH3VideoOptions,
): Promise<H3GenerateResult> {
  validateH3Params(params);

  // 解析供应商配置（baseUrl + key + 多 key 轮换）
  let baseUrl: string;
  let apiKey: string;
  let keyManager: H3KeyManager | undefined;
  if (options?.config) {
    baseUrl = options.config.baseUrl;
    apiKey = options.config.apiKey;
    keyManager = options.config.keyManager;
  } else {
    const featureConfig = getFeatureConfig('h3_video');
    if (!featureConfig) {
      throw new Error(getFeatureNotConfiguredMessage('h3_video'));
    }
    baseUrl = featureConfig.baseUrl;
    apiKey = featureConfig.apiKey;
    keyManager = featureConfig.keyManager as H3KeyManager | undefined;
  }
  if (!baseUrl) throw new Error('H3 服务未配置 baseUrl');
  if (!apiKey) throw new Error('H3 服务未配置 API Key');

  const workflow = params.mode === 'frames' ? H3_WORKFLOWS.frames : resolveOmniWorkflow(params.duration);
  const rootBase = getRootBaseUrl(baseUrl);
  const submitUrl = `${rootBase}${H3_API_BASE_PATH}/${workflow}`;
  const body = buildH3RequestBody(params);

  const submitLog = {
    duration: body.duration,
    resolution: body.resolution,
    hasFirstFrame: !!body.first_frame,
    refImages: Object.keys(body).filter((k) => k.startsWith('ref_image_')).length,
    refAudios: Object.keys(body).filter((k) => k.startsWith('ref_audio_')).length,
  };
  console.log(`[H3] Submit ${params.mode} workflow → POST ${submitUrl}`, submitLog);

  /** 提交参数摘要：接口报"参数值非法"等笼统错误时，拼进错误信息便于定位是哪个参数 */
  const buildParamSummary = (currentBody: Record<string, unknown>): string => {
    const refKeys = Object.keys(currentBody).filter((k) => k.startsWith('ref_image_') || k.startsWith('ref_audio_') || k === 'first_frame' || k === 'last_frame');
    const inlineRefs = refKeys.filter((k) => typeof currentBody[k] === 'string' && (currentBody[k] as string).startsWith('data:')).length;
    return ` [duration=${currentBody.duration}, resolution=${currentBody.resolution ?? '-'}, seed=${typeof currentBody.seed === 'number' ? currentBody.seed : '-'}, refImages=${Object.keys(currentBody).filter((k) => k.startsWith('ref_image_')).length}, refAudios=${Object.keys(currentBody).filter((k) => k.startsWith('ref_audio_')).length}, promptLen=${String(currentBody.prompt).length}, inlineRefs=${inlineRefs}/${refKeys.length}, workflow=${workflow}]`;
  };

  /** 提交一次（429/5xx 自动重试 + key 轮换），返回 task_id */
  const submitOnce = (currentBody: Record<string, unknown>): Promise<string> =>
    retryOperation(async () => {
      if (options?.signal?.aborted) throw new Error('用户已取消');
      const currentKey = keyManager?.getCurrentKey?.() || apiKey;
      const resp = await fetch(submitUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authorization': normalizeAuthToken(currentKey),
        },
        body: JSON.stringify(currentBody),
        signal: options?.signal,
      });
      if (!resp.ok) {
        const errorText = await resp.text().catch(() => '');
        if (keyManager?.handleError(resp.status, errorText)) {
          console.warn(`[H3] Key rotated due to ${resp.status}`);
        }
        const err = new Error(`H3 任务提交失败 (${resp.status}): ${errorText.substring(0, 300)}${buildParamSummary(currentBody)}`);
        (err as any).status = resp.status;
        throw err;
      }
      const data = assertH3Envelope(await resp.json().catch(() => null), `H3 任务提交${buildParamSummary(currentBody)}`);
      const id = extractTaskId(data);
      if (!id) {
        throw new Error(`H3 提交响应中没有 task_id: ${JSON.stringify(data).substring(0, 300)}`);
      }
      return id;
    }, {
      maxRetries: 3,
      baseDelay: 3000,
      retryOn429: true,
    });

  // ===== 参数降级：部分工作流（如 minimax_h3_image_audio_to_video_v2_15s）实际部署契约与文档
  // 不符，会笼统报"参数值非法"；按 完整参考 → 去参考音频 → 去参考图片 → 仅提示词 逐级重试，
  // 取第一份被接受的参数（保留"点名参数"的错误原样抛出，不降级以免掩盖真实原因）
  const levelLabels = ['完整参考', '去参考音频', '去参考图片', '仅提示词'];
  let usedLevel = 0;
  let taskId: string | null = null;
  if (params.mode === 'omni') {
    const levels = [
      body,
      buildDegradedOmniBody(body, true, false),
      buildDegradedOmniBody(body, false, true),
      buildDegradedOmniBody(body, true, true),
    ];
    let lastGenericError: Error | null = null;
    for (let level = 0; level < levels.length; level++) {
      try {
        taskId = await submitOnce(levels[level]);
        usedLevel = level;
        break;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        if (isGenericParamValueError(err.message) && level < levels.length - 1) {
          lastGenericError = err;
          console.warn(`[H3] 参数被拒（${levelLabels[level]}），降级重试: ${err.message.substring(0, 200)}`);
          continue;
        }
        throw err;
      }
    }
    if (!taskId && lastGenericError) throw lastGenericError;
  } else {
    taskId = await submitOnce(body);
  }
  if (!taskId) throw new Error('H3 任务提交失败');

  const degradationNotice = usedLevel > 0
    ? `该工作流不接受「${levelLabels[0]}」的参考参数，已改用「${levelLabels[usedLevel]}」提交生成${usedLevel === 3 ? '（未带任何参考素材，仅按提示词生成）' : ''}`
    : undefined;
  console.log(`[H3] Task submitted: ${taskId}${usedLevel > 0 ? ` (degraded: ${levelLabels[usedLevel]})` : ''}`);
  // 立刻把任务 ID 交给调用方持久化：重启/切页后靠它恢复进度检测
  options?.onTaskId?.(taskId);

  // 轮询结果（与"重启后恢复任务"共用同一检测实现）
  const pollResult = await pollH3TaskResult(taskId, {
    baseUrl,
    apiKey,
    keyManager,
    onProgress: options?.onProgress,
    signal: options?.signal,
  });
  if (pollResult.status === 'completed' && pollResult.url) {
    return { url: pollResult.url, taskId, notice: degradationNotice };
  }
  throw new Error(pollResult.error || 'H3 视频生成失败');
}
