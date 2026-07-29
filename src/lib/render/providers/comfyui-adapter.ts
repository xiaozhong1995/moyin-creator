// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * ComfyUI backend adapter — T07
 * Bridges the RenderBackendAdapter interface to the Electron renderAPI.
 */

import { nanoid } from 'nanoid';
import type { GenerationJob, AssetRecord } from '@/lib/render/types';
import type { RenderBackendAdapter, RenderRequest, SubmitResult, JobStatusResult } from './provider-adapter';
import { useWorkflowStore } from '@/stores/workflow-store';
import { buildComfyWorkflow, preflightWorkflow } from '@/lib/render/comfy-workflow-builder';
import { createAssetRecord } from '@/lib/render/asset-resolver';
import { normalizeRenderError } from '@/lib/render/types';

function getRenderAPI() {
  if (typeof window === 'undefined' || !window.renderAPI) {
    throw new Error('renderAPI is not available — must run in Electron Renderer');
  }
  return window.renderAPI;
}

function getInstanceUrl(parameters: Record<string, unknown>): string {
  const url = parameters.instanceUrl as string | undefined;
  if (!url) throw new Error('instanceUrl is required in job parameters for ComfyUI backend');
  return url;
}

const ALLOWED_OUTPUT_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'gif', 'png', 'jpg', 'jpeg']);

/**
 * If `value` looks like a local filesystem path, uploads it to the ComfyUI
 * instance and returns the resulting server-side filename. HTTP(S) URLs and
 * bare filenames (already-uploaded Comfy filenames) pass through unchanged.
 */
async function resolveComfyImageFilename(
  api: ReturnType<typeof getRenderAPI>,
  instanceUrl: string,
  value: string | undefined,
): Promise<string | undefined> {
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value)) return value;
  if (!value.includes('/') && !value.includes('\\')) return value;

  const result = await api.uploadComfyImage({ instanceUrl, localPath: value });
  if (!result.success || !result.data) {
    const err = result.error;
    throw Object.assign(new Error(err?.message ?? 'Image upload failed'), {
      code: err?.code ?? 'COMFY_UPLOAD_FAILED',
      retryable: err?.retryable ?? false,
      unknownOutcome: err?.unknownOutcome ?? false,
    });
  }
  return result.data.filename;
}

export class ComfyUIAdapter implements RenderBackendAdapter {
  async validate(input: RenderRequest): Promise<void> {
    if (!input.workflowId) {
      throw new Error('workflowId is required for ComfyUI backend');
    }
    const template = useWorkflowStore.getState().getTemplate(input.workflowId);
    if (!template) {
      throw new Error(`Workflow template "${input.workflowId}" not found`);
    }
    const preflight = preflightWorkflow(template, {
      mainImageFilename: input.parameters.mainImageFilename as string | undefined,
    });
    if (!preflight.ok) {
      throw new Error(`Workflow validation failed: ${preflight.errors.join(', ')}`);
    }
  }

  async submit(input: RenderRequest): Promise<SubmitResult> {
    const api = getRenderAPI();
    const instanceUrl = getInstanceUrl(input.parameters);

    if (!input.workflowId) throw new Error('workflowId is required');
    const template = useWorkflowStore.getState().getTemplate(input.workflowId);
    if (!template) throw new Error(`Workflow template "${input.workflowId}" not found`);

    // Upload any local image files to the ComfyUI instance before building the workflow —
    // LoadImage nodes reference filenames already present in Comfy's input folder.
    const [mainImageFilename, startFrameFilename, endFrameFilename] = await Promise.all([
      resolveComfyImageFilename(api, instanceUrl, input.parameters.mainImageFilename as string | undefined),
      resolveComfyImageFilename(api, instanceUrl, input.parameters.startFrameFilename as string | undefined),
      resolveComfyImageFilename(api, instanceUrl, input.parameters.endFrameFilename as string | undefined),
    ]);

    // Build the workflow with injected parameters
    const buildResult = buildComfyWorkflow(template, {
      mainImageFilename,
      startFrameFilename,
      endFrameFilename,
      seed: input.parameters.seed as number | undefined,
      motionPrompt: input.prompt,
      durationSeconds: input.parameters.durationSeconds as number | undefined,
    });

    const result = await api.submitComfyWorkflow({ instanceUrl, workflowJson: buildResult.workflowJson });
    if (!result.success || !result.data) {
      const err = result.error;
      throw Object.assign(new Error(err?.message ?? 'Submission failed'), {
        code: err?.code ?? 'COMFY_SUBMIT_FAILED',
        retryable: err?.retryable ?? false,
        unknownOutcome: err?.unknownOutcome ?? false,
      });
    }

    return { remoteTaskId: result.data.promptId, instanceId: instanceUrl };
  }

  async getStatus(job: GenerationJob): Promise<JobStatusResult> {
    if (!job.remoteTaskId) return { status: 'unknown', unknownOutcome: true };

    const api = getRenderAPI();
    const instanceUrl = job.instanceId ?? (job.parameters.instanceUrl as string);
    if (!instanceUrl) return { status: 'unknown', unknownOutcome: true };

    const result = await api.getComfyTaskStatus({ instanceUrl, promptId: job.remoteTaskId });
    if (!result.success || !result.data) {
      return { status: 'unknown', unknownOutcome: true };
    }

    const data = result.data;
    switch (data.state) {
      case 'running': return { status: 'running' };
      case 'succeeded': return {
        status: 'succeeded',
        progress: 100,
        outputAssetIds: [], // caller downloads and creates assets
      };
      case 'failed': return {
        status: 'failed',
        errorCode: 'COMFY_TASK_FAILED',
        errorMessage: data.errorMessage,
      };
      default: return { status: 'unknown', unknownOutcome: true };
    }
  }

  async cancel(job: GenerationJob): Promise<void> {
    if (!job.remoteTaskId) return;
    const api = getRenderAPI();
    const instanceUrl = job.instanceId ?? (job.parameters.instanceUrl as string);
    if (!instanceUrl) return;
    await api.cancelRenderJob({ instanceUrl, promptId: job.remoteTaskId });
  }

  async downloadOutputs(job: GenerationJob): Promise<AssetRecord[]> {
    if (!job.remoteTaskId) return [];
    const api = getRenderAPI();
    const instanceUrl = job.instanceId ?? (job.parameters.instanceUrl as string);
    if (!instanceUrl) return [];

    const statusResult = await api.getComfyTaskStatus({ instanceUrl, promptId: job.remoteTaskId });
    if (!statusResult.success || !statusResult.data) return [];

    const outputs = statusResult.data.outputs ?? [];
    const assets: AssetRecord[] = [];

    for (const output of outputs) {
      const ext = (output.filename.split('.').pop() ?? '').toLowerCase();
      if (!ALLOWED_OUTPUT_EXTENSIONS.has(ext)) {
        console.warn(`[comfyui-adapter] Skipping output with disallowed extension: ${output.filename}`);
        continue;
      }

      const downloadResult = await api.downloadComfyOutput({
        instanceUrl,
        viewUrl: output.viewUrl,
        projectId: job.projectId,
        jobId: job.id,
        ext,
      });
      if (!downloadResult.success || !downloadResult.data) continue;

      const kind = ext === 'mp4' || ext === 'webm' || ext === 'mov' ? 'video' : 'image';
      const asset = createAssetRecord({
        id: nanoid(),
        projectId: job.projectId,
        kind,
        role: 'video_result',
        name: downloadResult.data.filename,
        uri: downloadResult.data.localPath,
        sourceJobId: job.id,
      });
      assets.push(asset);
    }

    return assets;
  }
}
