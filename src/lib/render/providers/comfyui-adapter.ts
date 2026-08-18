// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * ComfyUI backend adapter — T07
 * Bridges the RenderBackendAdapter interface to the Electron renderAPI.
 */

import { nanoid } from 'nanoid';
import type { GenerationJob, AssetRecord, AssetRole } from '@/lib/render/types';
import type { RenderBackendAdapter, RenderRequest, SubmitResult, JobStatusResult } from './provider-adapter';
import { useWorkflowStore } from '@/stores/workflow-store';
import { buildComfyWorkflow, getVideoDimensions, normalizeComfyWorkflowCompatibility, preflightWorkflow } from '@/lib/render/comfy-workflow-builder';
import { createAssetRecord } from '@/lib/render/asset-resolver';
import { getAbsoluteImagePath, saveImageToLocal } from '@/lib/image-storage';
import type { DirectorImageInput, DirectorReferenceMedia } from '@/lib/render/director-render-input';
import { buildH3DynamicMediaPrompt, buildH3MediaManifest, buildH3ReferenceManifest, buildH3Ref2VAPrompt, ensureH3ReferenceTags, getH3PromptReferences, hasSameH3ReferenceInputs, isH3DynamicMediaWorkflow, isH3Ref2VAWorkflow, isH3TemporalWorkflow, orderH3ReferenceCandidates, validateH3ReferenceManifest } from '@/lib/render/minimax-h3-reference';
import type { H3ReferenceManifest } from '@/lib/render/minimax-h3-reference';
import type { WorkflowTemplate } from '@/lib/render/workflow-template';
import { normalizeXgcComfyUrl } from '@/lib/render/xgc-types';

function getRenderAPI() {
  if (typeof window === 'undefined' || !window.renderAPI) {
    throw new Error('renderAPI is not available — must run in Electron Renderer');
  }
  return window.renderAPI;
}

function getInstanceUrl(parameters: Record<string, unknown>): string {
  const url = parameters.instanceUrl as string | undefined;
  if (!url) throw new Error('instanceUrl is required in job parameters for ComfyUI backend');
  return normalizeXgcComfyUrl(url);
}

function getJobInstanceUrl(job: GenerationJob): string | undefined {
  const url = job.parameters.instanceUrl as string | undefined;
  if (url) return normalizeXgcComfyUrl(url);
  // Older jobs persisted the URL itself in instanceId. Keep those jobs
  // pollable and archivable after upgrading to instance IDs.
  return job.instanceId?.startsWith('http://') || job.instanceId?.startsWith('https://')
    ? normalizeXgcComfyUrl(job.instanceId)
    : undefined;
}

function supportedImageParameters(
  template: WorkflowTemplate,
  parameters: Record<string, unknown>,
): {
  mainImage?: string;
  startFrame?: string;
  endFrame?: string;
  characterReferences: string[];
  sceneReferences: string[];
  locationReferences: string[];
} {
  const values = {
    mainImage: parameters.mainImageUri ?? parameters.mainImageFilename,
    startFrame: parameters.startFrameUri ?? parameters.startFrameFilename,
    endFrame: parameters.endFrameUri ?? parameters.endFrameFilename,
  };
  const primaryImage = !template.binding.startFrame
    ? (values.startFrame ?? values.mainImage)
    : values.mainImage;
  return {
    mainImage: template.capabilities.mainImage && template.binding.mainImage ? primaryImage as string | undefined : undefined,
    startFrame: template.capabilities.startFrame && template.binding.startFrame ? values.startFrame as string | undefined : undefined,
    endFrame: template.capabilities.endFrame && template.binding.endFrame ? values.endFrame as string | undefined : undefined,
    characterReferences: template.capabilities.characterReference
      ? ((parameters.characterReferenceUris as string[] | undefined) ?? (parameters.characterReferenceFilenames as string[] | undefined) ?? []).slice(0, template.binding.characterReferences?.length ?? 0)
      : [],
    sceneReferences: template.capabilities.sceneReference
      ? ((parameters.sceneReferenceUris as string[] | undefined) ?? (parameters.sceneReferenceFilenames as string[] | undefined) ?? []).slice(0, template.binding.sceneReferences?.length ?? 0)
      : [],
    locationReferences: template.capabilities.locationReference
      ? ((parameters.locationReferenceUris as string[] | undefined) ?? (parameters.locationReferenceFilenames as string[] | undefined) ?? []).slice(0, template.binding.locationReferences?.length ?? 0)
      : [],
  };
}

function supportedRequiredImageRoles(
  template: WorkflowTemplate,
  parameters: Record<string, unknown>,
): Array<'main' | 'startFrame' | 'endFrame'> {
  return [
    ...(template.capabilities.mainImage && template.capabilities.mainImageRequired !== false && template.binding.mainImage ? ['main' as const] : []),
    ...(template.capabilities.startFrame && template.binding.startFrame && parameters.startFrameRequired ? ['startFrame' as const] : []),
    ...(template.capabilities.endFrame && template.binding.endFrame && parameters.endFrameRequired ? ['endFrame' as const] : []),
  ];
}

const ALLOWED_OUTPUT_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'gif', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'm4a', 'aac', 'srt', 'vtt']);

/**
 * Comfy LoadImage reads the server's input folder. Resolve every browser/local
 * URI to a local file before upload; only a bare Comfy filename bypasses upload.
 */
async function resolveComfyImageFilename(
  api: ReturnType<typeof getRenderAPI>,
  instanceUrl: string,
  value: string | undefined,
): Promise<string | undefined> {
  if (!value) return undefined;
  // Comfy filenames may contain subfolders (for example `shots/foo.png`).
  // Only explicit URI/path forms are local resources; a bare Comfy filename
  // must pass through unchanged.
  if (!/^(data:|https?:\/\/|file:\/\/|local-image:\/\/)/i.test(value)
    && !value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) return value;

  let localPath = value;
  if (/^(data:|https?:\/\/)/i.test(value)) {
    localPath = await saveImageToLocal(value, 'shots', `render-input-${Date.now()}.png`);
  }
  if (localPath.startsWith('local-image://')) {
    localPath = await getAbsoluteImagePath(localPath) ?? localPath;
  } else if (localPath.startsWith('file://')) {
    localPath = decodeURIComponent(localPath.slice(7));
  }
  if (/^(https?:\/\/|data:)/i.test(localPath)) {
    throw Object.assign(new Error('Image URI could not be persisted locally for ComfyUI upload'), {
      code: 'COMFY_UPLOAD_FAILED', retryable: true, unknownOutcome: false,
    });
  }

  const result = await api.uploadComfyImage({ instanceUrl, localPath });
  if (!result.success || !result.data) {
    const err = result.error;
    throw Object.assign(new Error(err?.message ?? 'Image upload failed'), {
      code: err?.code ?? 'COMFY_UPLOAD_FAILED',
      retryable: err?.retryable ?? false,
      unknownOutcome: err?.unknownOutcome ?? false,
    });
  }
  console.info('[comfyui-adapter] image uploaded', { instanceUrl, localPath, filename: result.data.filename });
  return result.data.filename;
}

const uploadCache = new Map<string, string | Promise<string | undefined>>();

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, worker));
  return results;
}

async function resolveCachedComfyImageFilename(
  api: ReturnType<typeof getRenderAPI>,
  instanceUrl: string,
  value: string | undefined,
): Promise<string | undefined> {
  if (!value) return undefined;
  const key = `${instanceUrl}|${value}`;
  const cached = uploadCache.get(key);
  if (typeof cached === 'string') return cached;
  if (cached) return cached;

  const pending = resolveComfyImageFilename(api, instanceUrl, value);
  uploadCache.set(key, pending);
  try {
    const filename = await pending;
    if (filename) uploadCache.set(key, filename);
    else uploadCache.delete(key);
    return filename;
  } catch (error) {
    // Failed uploads must be retryable rather than poisoning the cache.
    if (uploadCache.get(key) === pending) uploadCache.delete(key);
    throw error;
  }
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
    const supported = supportedImageParameters(template, input.parameters);
    const preflight = preflightWorkflow(template, {
      mainImageFilename: supported.mainImage,
      startFrameFilename: supported.startFrame,
      endFrameFilename: supported.endFrame,
      sceneReferenceFilenames: supported.sceneReferences,
      locationReferenceFilenames: supported.locationReferences,
      characterReferenceFilenames: supported.characterReferences,
      requiredImageRoles: supportedRequiredImageRoles(template, input.parameters),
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
    const supported = supportedImageParameters(template, input.parameters);
    const referenceMode = isH3TemporalWorkflow(input.workflowId) ? 'continuity' as const : 'multimodal' as const;
    const referenceMedia = (referenceMode === 'multimodal' && (template.capabilities.referenceMedia || isH3Ref2VAWorkflow(input.workflowId) || isH3DynamicMediaWorkflow(input.workflowId)))
      ? ((input.parameters.referenceMedia as DirectorReferenceMedia[] | undefined) ?? [])
      : [];
    const mainInput = referenceMode === 'continuity' ? supported.mainImage : undefined;
    const startInput = undefined;
    const endInput = referenceMode === 'continuity' ? supported.endFrame : undefined;
    const characterReferenceInputs: DirectorImageInput[] = [];
    const effectiveCharacterInputs: string[] = [];
    const sceneInputs: string[] = [];
    const locationInputs: string[] = [];
    const mediaFiles = referenceMedia.map((item) => item.uri);
    const allInputs = referenceMode === 'continuity' ? [mainInput, endInput].filter((value): value is string => Boolean(value)) : mediaFiles;
    const allFilenames = await mapWithConcurrency(allInputs, 4, (value) => resolveCachedComfyImageFilename(api, instanceUrl, value));
    let inputOffset = 0;
    const mainImageFilename = referenceMode === 'continuity' ? allFilenames[inputOffset++] : undefined;
    const startFrameFilename = undefined;
    const endFrameFilename = referenceMode === 'continuity' ? allFilenames[inputOffset++] : undefined;
    const characterReferenceFilenames: Array<string | undefined> = [];
    const sceneReferenceFilenames: Array<string | undefined> = [];
    const locationReferenceFilenames: Array<string | undefined> = [];
    const referenceMediaFiles = referenceMode === 'continuity' ? [] : allFilenames;
    const effectiveReferenceMedia = referenceMedia;
    const effectiveReferenceMediaFiles = referenceMediaFiles;

    const effectiveMainImageFilename = mainImageFilename;

    const h3Candidates: Array<{ input: DirectorImageInput; comfyFilename?: string }> = [];
    if (referenceMode === 'multimodal') {
      referenceMedia.filter((item) => item.kind === 'picture').forEach((item, index) => {
        const mediaIndex = referenceMedia.findIndex((candidate) => candidate === item);
        h3Candidates.push({
          input: { role: 'reference_media', uri: item.uri, source: 'explicit', label: item.name, description: item.description },
          comfyFilename: referenceMediaFiles[mediaIndex],
        });
      });
    }
    const persistedH3Manifest = isH3Ref2VAWorkflow(input.workflowId)
      ? input.parameters.h3ReferenceManifest as H3ReferenceManifest | undefined
      : undefined;
    const validPersistedH3Manifest = persistedH3Manifest && validateH3ReferenceManifest(persistedH3Manifest).length === 0
      ? persistedH3Manifest
      : undefined;
    const orderedH3Candidates = validPersistedH3Manifest
      ? orderH3ReferenceCandidates(h3Candidates, validPersistedH3Manifest)
      : h3Candidates;
    const h3Manifest = isH3DynamicMediaWorkflow(input.workflowId)
      ? buildH3MediaManifest(referenceMedia.map((item, index) => ({ input: { ...item, slotIndex: item.slotIndex ?? index }, comfyFilename: referenceMediaFiles[index] })))
      : isH3Ref2VAWorkflow(input.workflowId) ? buildH3ReferenceManifest(orderedH3Candidates) : undefined;
    if (h3Manifest) {
      const manifestErrors = validateH3ReferenceManifest(h3Manifest);
      if (manifestErrors.length) throw new Error(manifestErrors.join('；'));
    }
    const canReusePersistedPrompt = Boolean(
      h3Manifest &&
      typeof input.parameters.finalPrompt === 'string' &&
      input.parameters.finalPromptFormat === 'h3' &&
      (!validPersistedH3Manifest || hasSameH3ReferenceInputs(validPersistedH3Manifest, h3Candidates)),
    );
    const requestedPrompt = typeof input.parameters.finalPrompt === 'string'
      ? input.parameters.finalPrompt
      : typeof input.parameters.originalPrompt === 'string'
        ? input.parameters.originalPrompt
        : input.prompt ?? '';
    const persistedFinalPrompt = input.parameters.finalPromptFormat === 'h3' && typeof input.parameters.finalPrompt === 'string'
      ? input.parameters.finalPrompt
      : undefined;
    const h3FinalPrompt = h3Manifest
      ? persistedFinalPrompt && canReusePersistedPrompt
        ? ensureH3ReferenceTags(persistedFinalPrompt, getH3PromptReferences(h3Manifest))
        : isH3DynamicMediaWorkflow(input.workflowId)
          ? buildH3DynamicMediaPrompt(requestedPrompt, h3Manifest)
          : buildH3Ref2VAPrompt(requestedPrompt, h3Manifest)
      : undefined;
    if (!h3Manifest && referenceMedia.length > 0) throw new Error('当前工作流不支持多模态 media manifest');

    const dimensions = getVideoDimensions(
      String(input.parameters.aspectRatio ?? '16:9'),
      String(input.parameters.videoResolution ?? '480p'),
    );

    // Build the workflow with injected parameters
    const buildResult = buildComfyWorkflow(template, {
      mainImageFilename: effectiveMainImageFilename,
      startFrameFilename,
      endFrameFilename,
      characterReferenceFilenames,
      sceneReferenceFilenames,
      locationReferenceFilenames,
      referenceMedia: effectiveReferenceMedia,
      referenceMediaFiles: effectiveReferenceMediaFiles,
      h3ReferenceManifest: h3Manifest,
      h3FinalPrompt,
      requiredImageRoles: supportedRequiredImageRoles(template, input.parameters),
      motionPrompt: requestedPrompt,
      positivePrompt: requestedPrompt,
      durationSeconds: input.parameters.durationSeconds as number | undefined,
      width: dimensions.width,
      height: dimensions.height,
    });

    if (!buildResult.validation.valid || buildResult.report.errors.length > 0) {
      throw Object.assign(new Error(`Workflow input validation failed: ${[...buildResult.validation.errors.map((e) => e.message), ...buildResult.report.errors].join(', ')}`), {
        code: 'COMFY_WORKFLOW_INVALID', retryable: false, unknownOutcome: false,
      });
    }

    const workflowJson = normalizeComfyWorkflowCompatibility(buildResult.workflowJson);
    console.info('[comfyui-adapter] submitting workflow', {
      instanceUrl,
      workflowId: input.workflowId,
      imageCount: allFilenames.filter(Boolean).length,
      resolution: input.parameters.videoResolution ?? '480p',
      dimensions,
    });
    const result = await api.submitComfyWorkflow({ instanceUrl, workflowJson });
    if (!result.success || !result.data) {
      const err = result.error;
      throw Object.assign(new Error(err?.message ?? 'Submission failed'), {
        code: err?.code ?? 'COMFY_SUBMIT_FAILED',
        retryable: err?.retryable ?? false,
        unknownOutcome: err?.unknownOutcome ?? false,
      });
    }

    return {
      remoteTaskId: result.data.promptId,
      instanceId: instanceUrl,
      parameters: {
        referenceMode,
        mode: referenceMode,
        originalPrompt: input.parameters.originalPrompt ?? input.prompt,
        renderPromptSnapshot: input.parameters.renderPromptSnapshot,
        h3ReferenceManifest: h3Manifest,
        finalPrompt: h3FinalPrompt ?? requestedPrompt,
        finalPromptFormat: h3FinalPrompt ? 'h3' : 'original',
        ignoredInputs: input.parameters.ignoredInputs,
        directorImageInputsSnapshot: {
          main: mainInput,
          startFrame: startInput,
          endFrame: endInput,
          characterReferences: characterReferenceInputs,
          sceneReferences: sceneInputs,
          locationReferences: locationInputs,
          referenceMedia,
        },
      },
    };
  }

  async getStatus(job: GenerationJob): Promise<JobStatusResult> {
    if (!job.remoteTaskId) return { status: 'unknown', unknownOutcome: true };

    const api = getRenderAPI();
    const instanceUrl = getJobInstanceUrl(job);
    if (!instanceUrl) return { status: 'unknown', unknownOutcome: true };

    const result = await api.getComfyTaskStatus({ instanceUrl, promptId: job.remoteTaskId });
    if (!result.success || !result.data) {
      if (job.remoteOutputs?.length) {
        return { status: 'succeeded', progress: 100, outputAssetIds: [], remoteOutputs: job.remoteOutputs };
      }
      return { status: 'unknown', unknownOutcome: true };
    }

    const data = result.data;
    // A successful reconciliation may be followed by a ComfyUI history
    // response with an empty output list (or a transiently misclassified
    // state). Prefer the persisted remote descriptors so restart/retry can
    // continue archiving without treating an already-produced output as lost.
    if (job.remoteOutputs?.length && data.outputs.length === 0 && data.state !== 'failed') {
      return { status: 'succeeded', progress: 100, outputAssetIds: [], remoteOutputs: job.remoteOutputs };
    }
    switch (data.state) {
      case 'running': return { status: 'running' };
      case 'succeeded': return {
        status: 'succeeded',
        progress: 100,
        outputAssetIds: [], // caller downloads and creates assets
        remoteOutputs: (data.outputs.length ? data.outputs : (job.remoteOutputs ?? [])).map((output) => ({
          nodeId: output.nodeId,
          filename: output.filename,
          subfolder: output.subfolder,
          type: output.type,
          viewUrl: output.viewUrl,
          role: (() => {
            const bindingRole = templateOutputBindings(job.workflowId).find((binding) => binding.nodeId === output.nodeId)?.role;
            if (bindingRole) return bindingRole;
            if (job.type === 'image' || job.type === 'character' || job.type === 'scene') return 'image_result';
            return output.type === 'video' || /\.(mp4|webm|mov|gif)$/i.test(output.filename) ? 'video_result' : 'custom';
          })() as AssetRole,
        })),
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
    const instanceUrl = getJobInstanceUrl(job);
    if (!instanceUrl) return;
    await api.cancelRenderJob({ instanceUrl, promptId: job.remoteTaskId });
  }

  async downloadOutputs(job: GenerationJob): Promise<AssetRecord[]> {
    if (!job.remoteTaskId) return [];
    const api = getRenderAPI();
    const instanceUrl = getJobInstanceUrl(job);
    if (!instanceUrl) return [];

    const statusResult = await api.getComfyTaskStatus({ instanceUrl, promptId: job.remoteTaskId });
    if (statusResult.success && statusResult.data?.state === 'failed') {
      throw Object.assign(new Error(statusResult.data.errorMessage ?? 'ComfyUI task failed before output archive'), {
        code: 'COMFY_TASK_FAILED', retryable: false, unknownOutcome: false,
      });
    }
    const outputs = statusResult.success && statusResult.data?.outputs?.length
      ? statusResult.data.outputs
      : (job.remoteOutputs ?? []).map((output) => ({
          nodeId: output.nodeId ?? '',
          filename: output.filename,
          subfolder: output.subfolder ?? '',
          type: output.type ?? 'output',
          viewUrl: output.viewUrl,
        }));
    if (outputs.length === 0) {
      if (job.type === 'video') {
        throw Object.assign(new Error('ComfyUI did not return any declared outputs'), {
          code: 'COMFY_OUTPUT_MISSING', retryable: false, unknownOutcome: false,
        });
      }
      return [];
    }
    const assets: AssetRecord[] = [];
    const outputBindings = templateOutputBindings(job.workflowId);
    const declaredOutputs = outputBindings.length > 0
      ? outputs.filter((output) => outputBindings.some((binding) => binding.nodeId === output.nodeId))
      : outputs;
    const videoOutputs = declaredOutputs.filter((output) => {
      const binding = outputBindings.find((candidate) => candidate.nodeId === output.nodeId);
      return binding
        ? binding.role === 'video_result'
        : output.type === 'video' || /\.(mp4|webm|mov|gif)$/i.test(output.filename);
    });
    for (const binding of outputBindings) {
      if (!outputs.some((output) => output.nodeId === binding.nodeId)) {
        throw Object.assign(new Error(`ComfyUI declared output node is missing: ${binding.nodeId}`), {
          code: 'COMFY_OUTPUT_MISSING', retryable: false, unknownOutcome: false,
        });
      }
    }
    const imageOutputs = declaredOutputs.filter((output) => {
      const binding = outputBindings.find((candidate) => candidate.nodeId === output.nodeId);
      return binding
        ? binding.role === 'image_result'
        : /\.(png|jpg|jpeg|webp)$/i.test(output.filename);
    });
    if (job.type === 'video' && videoOutputs.length !== 1) {
      throw Object.assign(new Error(`ComfyUI video output contract violated: expected exactly one video_result, got ${videoOutputs.length}`), {
        code: 'COMFY_OUTPUT_MISSING', retryable: false, unknownOutcome: false,
      });
    }
    if (['image', 'character', 'scene'].includes(job.type) && imageOutputs.length !== 1) {
      throw Object.assign(new Error(`ComfyUI image output contract violated: expected exactly one image_result, got ${imageOutputs.length}`), {
        code: 'COMFY_OUTPUT_MISSING', retryable: false, unknownOutcome: false,
      });
    }

    for (const output of declaredOutputs) {
      const ext = (output.filename.split('.').pop() ?? '').toLowerCase();
      if (!ALLOWED_OUTPUT_EXTENSIONS.has(ext)) {
        throw Object.assign(new Error(`ComfyUI declared output has unsupported extension: ${output.filename}`), {
          code: 'COMFY_DOWNLOAD_FAILED', retryable: false, unknownOutcome: false,
        });
      }

      const downloadResult = await api.downloadComfyOutput({
        instanceUrl,
        viewUrl: output.viewUrl,
        projectId: job.projectId,
        jobId: job.id,
        ext,
      });
      if (!downloadResult.success || !downloadResult.data) {
        throw Object.assign(new Error(`ComfyUI output download failed: ${output.filename}`), {
          code: 'COMFY_DOWNLOAD_FAILED', retryable: true, unknownOutcome: false,
        });
      }

      const binding = outputBindings.find((candidate) => candidate.nodeId === output.nodeId);
      // The IPC downloader returns an absolute path under media/<projectId>.
      // Convert it to the app's supported local-image protocol so both <video>
      // previews and the persisted media library can resolve the output after
      // restart. local-image:// is MIME-aware and also serves video files.
      const localUri = `local-image://${encodeURIComponent(job.projectId)}/${encodeURIComponent(downloadResult.data.filename)}`;
      const kind = binding?.kind === 'custom'
        ? (ext === 'mp4' || ext === 'webm' || ext === 'mov' || ext === 'gif' ? 'video' : ['mp3', 'wav', 'm4a', 'aac'].includes(ext) ? 'audio' : 'image')
        : binding?.kind ?? (ext === 'mp4' || ext === 'webm' || ext === 'mov' || ext === 'gif'
          ? 'video'
          : ['mp3', 'wav', 'm4a', 'aac'].includes(ext) ? 'audio' : 'image');
      const asset = createAssetRecord({
        id: nanoid(),
        projectId: job.projectId,
        kind,
        role: binding?.role === 'image_result'
          ? (job.type === 'character' ? 'character_reference' : job.type === 'scene' ? 'scene_reference' : 'main_image')
          : (binding?.role as AssetRole | undefined) ?? (imageOutputs.includes(output) ? 'main_image' : videoOutputs.includes(output) ? 'video_result' : 'custom'),
        name: downloadResult.data.filename,
        uri: localUri,
        sourceJobId: job.id,
        sourceOutputName: output.filename,
      });
      assets.push(asset);
    }

    return assets;
  }
}

function templateOutputBindings(workflowId: string | undefined): Array<{ nodeId: string; role: string; kind: 'video' | 'image' | 'audio' | 'custom' }> {
  if (!workflowId) return [];
  return (useWorkflowStore.getState().getTemplate(workflowId)?.binding.outputs ?? []).map((binding) => ({
    nodeId: binding.nodeId,
    role: binding.role,
    kind: binding.kind,
  }));
}
