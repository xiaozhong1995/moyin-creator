// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/**
 * Adapter for the existing cloud video API.
 *
 * The provider module owns vendor-specific request and polling formats. This
 * adapter only translates the director's first/last-frame contract into that
 * module and exposes its in-flight result through the unified job protocol.
 */

import { nanoid } from 'nanoid';
import type { AssetRecord, GenerationJob } from '@/lib/render/types';
import { createAssetRecord } from '@/lib/render/asset-resolver';
import { saveVideoToLocal } from '@/lib/image-storage';
import {
  buildImageWithRoles,
  callVideoGenerationApi,
  getVideoApiConfig,
} from '@/components/panels/director/use-video-generation';
import type { RenderBackendAdapter, RenderRequest, SubmitResult, JobStatusResult } from './provider-adapter';

interface ProviderTask {
  controller: AbortController;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress: number;
  outputUrl?: string;
  errorMessage?: string;
  promise: Promise<void>;
}

const providerTasks = new Map<string, ProviderTask>();

function getStringParameter(input: RenderRequest, key: string): string | undefined {
  const value = input.parameters[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getNumberParameter(input: RenderRequest, key: string, fallback: number): number {
  const value = input.parameters[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function getBooleanParameter(input: RenderRequest, key: string): boolean {
  return input.parameters[key] === true || input.parameters[key] === 'true';
}

function validateProviderInputs(input: RenderRequest): void {
  if (input.type !== 'video') {
    throw new Error('云端视频 adapter 仅支持视频任务');
  }
  if (!input.prompt?.trim()) {
    throw new Error('云端视频生成缺少动作提示词');
  }
  if (!getStringParameter(input, 'startFrameUri') && !getStringParameter(input, 'mainImageUri')) {
    throw new Error('云端视频生成缺少首帧/主图');
  }
  if (getBooleanParameter(input, 'startFrameRequired') && !getStringParameter(input, 'startFrameUri')) {
    throw new Error('云端视频生成要求首帧，但首帧输入缺失');
  }
  if (getBooleanParameter(input, 'endFrameRequired') && !getStringParameter(input, 'endFrameUri')) {
    throw new Error('云端视频生成要求尾帧，但尾帧输入缺失');
  }
  const unsupportedRoles = [
    ['sceneReferenceUris', '场景参考'],
    ['locationReferenceUris', '位置参考'],
    ['characterReferenceUris', '角色参考'],
  ] as const;
  for (const [key, label] of unsupportedRoles) {
    const value = input.parameters[key];
    if (Array.isArray(value) && value.length > 0) {
      throw new Error(`云端视频 API 不支持${label}，请切换 ComfyUI/AniFlow 或移除该输入`);
    }
  }
  const config = getVideoApiConfig();
  if (!config?.apiKey || !config.model || !config.videoBaseUrl) {
    throw new Error('请先在设置中配置视频生成 API、模型和 API Key');
  }
}

function outputName(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const name = pathname.split('/').pop();
    if (name) return decodeURIComponent(name);
  } catch {
    // Keep a stable fallback for non-standard provider URLs.
  }
  let hash = 2166136261;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `provider-video-${(hash >>> 0).toString(16)}.mp4`;
}

export class ProviderVideoAdapter implements RenderBackendAdapter {
  async validate(input: RenderRequest): Promise<void> {
    validateProviderInputs(input);
  }

  async submit(input: RenderRequest): Promise<SubmitResult> {
    validateProviderInputs(input);
    const config = getVideoApiConfig();
    if (!config) throw new Error('视频生成 API 配置不可用');

    const taskId = `provider-${nanoid()}`;
    const controller = new AbortController();
    const firstFrame = getStringParameter(input, 'startFrameUri') ?? getStringParameter(input, 'mainImageUri');
    const lastFrame = getStringParameter(input, 'endFrameUri');
    const task: ProviderTask = {
      controller,
      status: 'running',
      progress: 5,
      promise: Promise.resolve(),
    };

    task.promise = (async () => {
      try {
        const imageWithRoles = await buildImageWithRoles(firstFrame, lastFrame);
        if (!imageWithRoles.some((image) => image.role === 'first_frame')) {
          throw new Error('无法为云端视频 API 准备首帧图片');
        }
        const outputUrl = await callVideoGenerationApi(
          config.apiKey,
          input.prompt ?? '',
          getNumberParameter(input, 'durationSeconds', 5),
          getStringParameter(input, 'aspectRatio') ?? '16:9',
          imageWithRoles,
          (progress) => {
            task.progress = Math.max(5, Math.min(99, progress));
          },
          config.keyManager,
          config.platform,
          getStringParameter(input, 'videoResolution') as '480p' | '720p' | '1080p' | undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          controller.signal,
        );
        task.outputUrl = outputUrl;
        task.progress = 100;
        task.status = 'succeeded';
      } catch (error) {
        if (controller.signal.aborted) {
          task.status = 'cancelled';
          task.errorMessage = '已取消';
        } else {
          task.status = 'failed';
          task.errorMessage = error instanceof Error ? error.message : String(error);
        }
      }
    })();
    providerTasks.set(taskId, task);
    return { remoteTaskId: taskId, instanceId: config.videoBaseUrl };
  }

  async getStatus(job: GenerationJob): Promise<JobStatusResult> {
    const task = job.remoteTaskId ? providerTasks.get(job.remoteTaskId) : undefined;
    if (!task) {
      if (job.remoteOutputs?.some((output) => output.role === 'video_result')) {
        return { status: 'succeeded', progress: 100, remoteOutputs: job.remoteOutputs };
      }
      return { status: 'unknown', unknownOutcome: true, errorMessage: '云端任务状态在当前会话中不可恢复，请人工对账' };
    }
    if (task.status === 'running') return { status: 'running', progress: task.progress };
    if (task.status === 'cancelled') return { status: 'failed', errorMessage: '已取消' };
    if (task.status === 'failed') return { status: 'failed', errorCode: 'PROVIDER_ERROR', errorMessage: task.errorMessage };
    const url = task.outputUrl;
    if (!url) return { status: 'unknown', unknownOutcome: true, errorMessage: '云端任务完成但未返回视频 URL' };
    return {
      status: 'succeeded',
      progress: 100,
      remoteOutputs: [{ filename: outputName(url), viewUrl: url, type: 'video', role: 'video_result' }],
    };
  }

  async cancel(job: GenerationJob): Promise<void> {
    const task = job.remoteTaskId ? providerTasks.get(job.remoteTaskId) : undefined;
    task?.controller.abort();
  }

  async downloadOutputs(job: GenerationJob): Promise<AssetRecord[]> {
    const task = job.remoteTaskId ? providerTasks.get(job.remoteTaskId) : undefined;
    const output = task?.outputUrl ?? job.remoteOutputs?.find((item) => item.role === 'video_result')?.viewUrl;
    if (!output) return [];
    const localUri = await saveVideoToLocal(output, `render-${job.shotId ?? job.id}.mp4`);
    return [createAssetRecord({
      id: nanoid(),
      projectId: job.projectId,
      kind: 'video',
      role: 'video_result',
      name: outputName(output),
      uri: localUri,
      sourceJobId: job.id,
      sourceOutputName: outputName(output),
    })];
  }
}
