// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/**
 * Image-only ComfyUI adapter. The implementation delegates transport and
 * workflow handling to the existing adapter, while keeping the backend
 * identity separate from video ComfyUI jobs.
 */
import type { AssetRecord, GenerationJob } from '@/lib/render/types';
import type { JobStatusResult, RenderBackendAdapter, RenderRequest, SubmitResult } from './provider-adapter';
import { ComfyUIAdapter } from './comfyui-adapter';
import { useWorkflowStore } from '@/stores/workflow-store';

export class ComfyUIImageAdapter implements RenderBackendAdapter {
  private readonly delegate = new ComfyUIAdapter();

  private assertImageRequest(input: RenderRequest): void {
    if (!['image', 'character', 'scene'].includes(input.type)) {
      throw new Error(`comfyui_image backend does not support ${input.type} jobs`);
    }
    const template = input.workflowId ? useWorkflowStore.getState().getTemplate(input.workflowId) : undefined;
    const outputs = template?.binding.outputs ?? [];
    if (outputs.length !== 1 || outputs[0].role !== 'image_result' || outputs[0].kind !== 'image') {
      throw new Error('comfyui_image backend requires exactly one image_result output');
    }
  }

  async validate(input: RenderRequest): Promise<void> {
    this.assertImageRequest(input);
    await this.delegate.validate(input);
  }

  async submit(input: RenderRequest): Promise<SubmitResult> {
    this.assertImageRequest(input);
    return this.delegate.submit(input);
  }

  async getStatus(job: GenerationJob): Promise<JobStatusResult> {
    if (!['image', 'character', 'scene'].includes(job.type)) {
      throw new Error(`comfyui_image backend does not support ${job.type} jobs`);
    }
    return this.delegate.getStatus(job);
  }

  async cancel(job: GenerationJob): Promise<void> {
    return this.delegate.cancel?.(job);
  }

  async downloadOutputs(job: GenerationJob): Promise<AssetRecord[]> {
    return this.delegate.downloadOutputs?.(job) ?? [];
  }
}
