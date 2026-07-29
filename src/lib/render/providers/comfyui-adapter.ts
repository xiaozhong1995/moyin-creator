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
import { app } from '@/lib/utils';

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

    // Build the workflow with injected parameters
    const buildResult = buildComfyWorkflow(template, {
      mainImageFilename: input.parameters.mainImageFilename as string | undefined,
      startFrameFilename: input.parameters.startFrameFilename as string | undefined,
      endFrameFilename: input.parameters.endFrameFilename as string | undefined,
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
      const ext = output.filename.split('.').pop() ?? 'mp4';
      const destFilename = `${job.projectId}-${job.id}-${nanoid(6)}.${ext}`;
      const destPath = `${job.parameters.mediaDir ?? '/tmp'}/${destFilename}`;

      const downloadResult = await api.downloadComfyOutput({ instanceUrl, viewUrl: output.viewUrl, destPath });
      if (!downloadResult.success || !downloadResult.data) continue;

      const kind = ext === 'mp4' || ext === 'webm' || ext === 'mov' ? 'video' : 'image';
      const asset = createAssetRecord({
        id: nanoid(),
        projectId: job.projectId,
        kind,
        role: 'video_result',
        name: destFilename,
        uri: downloadResult.data.localPath,
        sourceJobId: job.id,
      });
      assets.push(asset);
    }

    return assets;
  }
}
