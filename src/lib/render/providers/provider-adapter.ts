// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render backend adapter interface — T07
 * All render backends implement this interface.
 */

import type { GenerationJob, AssetRecord, RenderError } from '@/lib/render/types';
import type { DirectorReferenceMedia } from '@/lib/render/director-render-input';

export interface RenderRequest {
  projectId: string;
  shotId?: string;
  type: GenerationJob['type'];
  backend: GenerationJob['backend'];
  providerId?: string;
  modelId?: string;
  workflowId?: string;
  inputAssetIds: string[];
  prompt?: string;
  negativePrompt?: string;
  parameters: Record<string, unknown>;
}

export type RenderReferenceMedia = DirectorReferenceMedia;

export interface SubmitResult {
  remoteTaskId: string;
  instanceId?: string;
  /** Submission-time artifacts that must be persisted for retry/reconciliation. */
  parameters?: Record<string, unknown>;
}

export interface JobStatusResult {
  status: GenerationJob['status'];
  progress?: number;
  outputAssetIds?: string[];
  errorCode?: string;
  errorMessage?: string;
  unknownOutcome?: boolean;
  remoteOutputs?: GenerationJob['remoteOutputs'];
}

export interface RenderBackendAdapter {
  validate(input: RenderRequest): Promise<void>;
  submit(input: RenderRequest): Promise<SubmitResult>;
  getStatus(job: GenerationJob): Promise<JobStatusResult>;
  cancel?(job: GenerationJob): Promise<void>;
  downloadOutputs?(job: GenerationJob): Promise<AssetRecord[]>;
}
