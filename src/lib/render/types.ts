// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Unified Render Protocol — T01
 *
 * These types are independent of React, Zustand, Electron, and ComfyUI.
 * They form the stable contract between all layers of the rendering pipeline.
 */

// ─────────────────────────────────────────────
// Schema version
// ─────────────────────────────────────────────

export const RENDER_SCHEMA_VERSION = 1 as const;

// ─────────────────────────────────────────────
// Asset types
// ─────────────────────────────────────────────

export type AssetKind = 'image' | 'video' | 'audio' | 'subtitle' | 'workflow_output';

export type AssetRole =
  | 'main_image'
  | 'start_frame'
  | 'end_frame'
  | 'scene_reference'
  | 'location_reference'
  | 'character_reference'
  | 'video_result'
  | 'audio_track'
  | 'subtitle_file'
  | 'custom';

export type AssetStatus = 'available' | 'missing' | 'archived' | 'deleted';

export interface AssetRecord {
  id: string;
  projectId: string;
  kind: AssetKind;
  role: AssetRole;
  name: string;
  /** local-image://, absolute path, or file:// */
  localUri?: string;
  /** http(s):// remote URL */
  remoteUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** The generation job that produced this asset */
  sourceJobId?: string;
  /** Provider output filename used for idempotent archive retries. */
  sourceOutputName?: string;
  /** Assets used as inputs to produce this asset */
  sourceAssetIds?: string[];
  /** SHA-256 or other content hash for deduplication */
  hash?: string;
  status: AssetStatus;
  createdAt: number;
  updatedAt: number;
}

// ─────────────────────────────────────────────
// Unified Shot
// ─────────────────────────────────────────────

export type ContinuityMode = 'independent' | 'shared_boundary';

export type ShotStatus = 'draft' | 'ready' | 'stale' | 'failed';

export interface UnifiedShot {
  id: string;
  projectId: string;
  episodeId?: string;
  order: number;
  title: string;
  storyPrompt: string;
  imagePrompt: string;
  endFramePrompt?: string;
  motionPrompt: string;
  dialogue?: string;
  ambientSound?: string;
  soundEffects?: string[];
  durationMs: number;
  aspectRatio?: string;
  characterIds: string[];
  sceneId?: string;
  assetIds: string[];
  startFrameAssetId?: string;
  endFrameAssetId?: string;
  mainImageAssetId?: string;
  videoAssetId?: string;
  continuityMode: ContinuityMode;
  locked: boolean;
  visualBibleVersion?: number;
  contentVersion: number;
  renderVersion: number;
  status: ShotStatus;
  /** Preserved for backward compatibility during migration */
  legacySource?: LegacySourceRef;
  createdAt: number;
  updatedAt: number;
}

export interface LegacySourceRef {
  source: 'moyin-split-scene';
  sourceId: string;
  sourceProjectId: string;
  migratedAt: number;
}

// ─────────────────────────────────────────────
// Generation Job
// ─────────────────────────────────────────────

export type RenderBackend = 'provider_api' | 'comfyui' | 'comfyui_image' | 'local_canvas';

export type GenerationJobStatus =
  | 'queued'
  | 'uploading'
  | 'submitted'
  | 'running'
  | 'succeeded'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'archive_failed'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export type GenerationJobType =
  | 'script'
  | 'image'
  | 'video'
  | 'character'
  | 'scene'
  | 'data_story';

export interface GenerationJob {
  id: string;
  projectId: string;
  shotId?: string;
  type: GenerationJobType;
  backend: RenderBackend;
  providerId?: string;
  modelId?: string;
  workflowId?: string;
  remoteTaskId?: string;
  instanceId?: string;
  inputAssetIds: string[];
  outputAssetIds: string[];
  /** Remote output descriptors retained for restart-safe archive retries. */
  remoteOutputs?: Array<{
    nodeId?: string;
    filename: string;
    subfolder?: string;
    type?: string;
    viewUrl: string;
    role?: AssetRole;
  }>;
  prompt?: string;
  negativePrompt?: string;
  parameters: Record<string, unknown>;
  status: GenerationJobStatus;
  progress: number;
  retryCount: number;
  errorCode?: string;
  errorMessage?: string;
  /**
   * True when the job was submitted but the outcome is unknown
   * (e.g. network timeout after submission). Must not be automatically
   * retried — requires manual reconciliation.
   */
  unknownOutcome: boolean;
  createdAt: number;
  submittedAt?: number;
  completedAt?: number;
  updatedAt: number;
}

// ─────────────────────────────────────────────
// Timeline types
// ─────────────────────────────────────────────

export interface AudioTrack {
  id: string;
  projectId: string;
  assetId: string;
  /** Resolved local path or local-image:// URI for the audio file; used by export. */
  localUri?: string;
  durationMs: number;
  sampleRate?: number;
  channels?: number;
}

export type SubtitleValidationStatus = 'valid' | 'overlap' | 'out_of_range' | 'invalid';

export interface SubtitleCue {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  validationStatus: SubtitleValidationStatus;
}

export type TimelineTransition = 'cut' | 'fade' | 'dissolve' | 'wipeleft' | 'wiperight';

export interface TimelineSegment {
  id: string;
  shotId: string;
  assetId: string;
  /** Resolved local path or local-image:// URI for the video file; used by export. */
  localUri?: string;
  startMs: number;
  endMs: number;
  transition?: TimelineTransition;
  locked: boolean;
}

export type TimelineExportStatus = 'idle' | 'validating' | 'exporting' | 'completed' | 'failed';

export interface TimelineProject {
  projectId: string;
  audioTrack?: AudioTrack;
  subtitles: SubtitleCue[];
  segments: TimelineSegment[];
  fps: number;
  width: number;
  height: number;
  exportStatus: TimelineExportStatus;
  exportError?: string;
}

// ─────────────────────────────────────────────
// Render error
// ─────────────────────────────────────────────

export type RenderErrorCode =
  | 'COMFY_UNREACHABLE'
  | 'COMFY_HEALTH_FAILED'
  | 'COMFY_WORKFLOW_INVALID'
  | 'COMFY_UPLOAD_FAILED'
  | 'COMFY_SUBMIT_FAILED'
  | 'COMFY_TASK_FAILED'
  | 'COMFY_OUTPUT_MISSING'
  | 'COMFY_DOWNLOAD_FAILED'
  | 'COMFY_UNKNOWN'
  | 'PROVIDER_ERROR'
  | 'ASSET_MISSING'
  | 'VALIDATION_ERROR'
  | 'UNKNOWN_ERROR';

export interface RenderError {
  code: RenderErrorCode;
  message: string;
  retryable: boolean;
  unknownOutcome: boolean;
  providerStatus?: number;
  details?: Record<string, unknown>;
}

// ─────────────────────────────────────────────
// State machine helpers (pure functions)
// ─────────────────────────────────────────────

/** Terminal states — no further automatic transitions */
export const TERMINAL_JOB_STATUSES: ReadonlySet<GenerationJobStatus> = new Set([
  'imported',
  'archive_failed',
  'failed',
  'cancelled',
]);

/** States that may still receive remote updates */
export const ACTIVE_JOB_STATUSES: ReadonlySet<GenerationJobStatus> = new Set([
  'queued',
  'uploading',
  'submitted',
  'running',
  'unknown',
  'downloading',
  'importing',
]);

export function isTerminalStatus(status: GenerationJobStatus): boolean {
  return TERMINAL_JOB_STATUSES.has(status);
}

export function isActiveStatus(status: GenerationJobStatus): boolean {
  return ACTIVE_JOB_STATUSES.has(status);
}

/** Returns true when a job needs manual reconciliation (submitted but outcome unclear) */
export function needsReconciliation(job: Pick<GenerationJob, 'status' | 'unknownOutcome'>): boolean {
  return job.status === 'unknown' || job.unknownOutcome;
}

/** Derives a shot status from the most recent relevant job */
export function deriveShotStatus(
  shot: Pick<UnifiedShot, 'locked' | 'contentVersion' | 'renderVersion' | 'visualBibleVersion'>,
  latestJob: Pick<GenerationJob, 'status'> | null,
  currentVisualBibleVersion: number,
): ShotStatus {
  if (shot.locked) return 'ready';
  if (shot.visualBibleVersion !== undefined && shot.visualBibleVersion < currentVisualBibleVersion) {
    return 'stale';
  }
  if (!latestJob) return 'draft';
  switch (latestJob.status) {
    case 'succeeded': return 'ready';
    case 'failed': return 'failed';
    default: return 'draft';
  }
}

/** Creates a minimal error from an unknown thrown value */
export function normalizeRenderError(err: unknown): RenderError {
  if (err && typeof err === 'object' && 'code' in err) {
    return err as RenderError;
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: 'UNKNOWN_ERROR',
    message,
    retryable: false,
    unknownOutcome: false,
  };
}

/** Updates a job with a render error */
export function applyErrorToJob(
  job: GenerationJob,
  error: RenderError,
): Partial<GenerationJob> {
  return {
    status: error.unknownOutcome ? 'unknown' : 'failed',
    unknownOutcome: error.unknownOutcome,
    errorCode: error.code,
    errorMessage: error.message,
    updatedAt: Date.now(),
  };
}
