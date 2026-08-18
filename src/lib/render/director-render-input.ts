// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/**
 * Domain input for a director shot. This module deliberately contains no
 * Zustand, Electron, network, or workflow concerns.
 */

export type DirectorImageRole =
  | 'main'
  | 'start_frame'
  | 'end_frame'
  | 'scene'
  | 'location'
  | 'character_reference'
  | 'reference_media';

export type DirectorImageSource =
  | 'explicit'
  | 'previous_shot'
  | 'manual'
  | 'fallback'
  | 'missing';

export type RenderReferenceMode = 'continuity' | 'multimodal';
export type RenderMediaKind = 'picture' | 'video' | 'audio';
export type RenderMediaSlotStatus = 'empty' | 'reading' | 'ready' | 'uploading' | 'uploaded' | 'error';

export interface ReferenceDescription {
  text: string;
  source: 'upstream' | 'manual' | 'generated' | 'fallback';
  status: 'ready' | 'needs_review' | 'missing';
  language?: 'en' | 'zh' | 'mixed';
  updatedAt: number;
}

export interface RenderMediaSlot {
  slotIndex: number;
  kind: RenderMediaKind;
  uri?: string;
  name?: string;
  description?: ReferenceDescription;
  upstreamDescription?: string;
  descriptionSource?: ReferenceDescription['source'];
  mimeType?: string;
  size?: number;
  status: RenderMediaSlotStatus;
  error?: string;
}

export interface SplitSceneRenderReferences {
  mode: RenderReferenceMode;
  continuity: { startFrame?: RenderMediaSlot; endFrame?: RenderMediaSlot };
  multimodal: {
    pictures: Array<RenderMediaSlot | null>;
    videos: Array<RenderMediaSlot | null>;
    audios: Array<RenderMediaSlot | null>;
  };
}

export interface RenderPromptState {
  originalPrompt: string;
  adjustedPrompt?: string;
  adjustedPromptStatus?: 'empty' | 'generating' | 'ready' | 'error' | 'stale';
  adjustedPromptModel?: string;
  adjustedPromptConfigId?: string;
  adjustedPromptGeneratedAt?: number;
  adjustedPromptInputFingerprint?: string;
}

export interface DirectorImageInput {
  role: DirectorImageRole;
  uri: string;
  sourceId?: string;
  label?: string;
  required?: boolean;
  source: DirectorImageSource;
  sourceVersion?: string;
  fallback?: boolean;
  description?: ReferenceDescription;
}

export interface DirectorReferenceMedia {
  uri: string;
  kind: 'picture' | 'video' | 'audio';
  name?: string;
  source?: 'explicit' | 'media_library' | 'manual' | 'upstream';
  slotIndex?: number;
  description?: ReferenceDescription;
  upstreamDescription?: string;
  descriptionSource?: ReferenceDescription['source'];
  mimeType?: string;
  size?: number;
  hasAudio?: boolean;
  audioMode?: 'paired' | 'standalone' | 'off';
}

export type ReferencePriority = 'required' | 'preferred' | 'optional' | 'avoid';

export type ReferenceContinuityPriority = 'identity' | 'environment' | 'composition' | 'temporal_transition';

export interface ReferenceIntentSuggestion {
  version: 1;
  useMainImage: boolean;
  useSceneReference: boolean;
  useLocationReference: boolean;
  useStartFrame: boolean;
  useEndFrame: boolean;
  characterPriorities: Array<{ characterId: string; priority: ReferencePriority; reason: string }>;
  continuityPriority?: ReferenceContinuityPriority;
  rationale?: string;
  confidence: number;
  reviewStatus: 'pending' | 'auto_accepted' | 'manually_confirmed' | 'manually_overridden';
  generatedAt: number;
}

/**
 * AI output is only a semantic recommendation. Strip unknown IDs and any
 * untrusted shape before it reaches a persisted Shot or render job.
 */
export function sanitizeReferenceIntentSuggestion(
  value: unknown,
  allowedCharacterIds: readonly string[],
): ReferenceIntentSuggestion | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  const semanticText = (value: unknown, limit: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const sanitized = value
      .replace(/<\s*picture\s+\d+\s*>/gi, 'reference image')
      .replace(/(?:data:|https?:\/\/|file:\/\/|local-image:\/\/)[^\s,，；;]*/gi, 'reference image')
      .trim()
      .slice(0, limit);
    return sanitized || undefined;
  };
  const readBoolean = (key: string) => typeof candidate[key] === 'boolean' ? candidate[key] : undefined;
  const priorities = Array.isArray(candidate.characterPriorities)
    ? candidate.characterPriorities.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const item = entry as Record<string, unknown>;
      const characterId = typeof item.characterId === 'string' ? item.characterId : '';
      const priority = item.priority;
      if (!allowedCharacterIds.includes(characterId) || !['required', 'preferred', 'optional', 'avoid'].includes(String(priority))) return [];
      return [{
        characterId,
        priority: priority as ReferencePriority,
        reason: semanticText(item.reason, 500) ?? '',
      }];
    })
    : [];
  const confidence = typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence)
    ? Math.max(0, Math.min(1, candidate.confidence))
    : 0;
  const continuityPriority = ['identity', 'environment', 'composition', 'temporal_transition'].includes(String(candidate.continuityPriority))
    ? candidate.continuityPriority as ReferenceContinuityPriority
    : undefined;
  return {
    version: 1,
    useMainImage: readBoolean('useMainImage') ?? true,
    useSceneReference: readBoolean('useSceneReference') ?? false,
    useLocationReference: readBoolean('useLocationReference') ?? false,
    useStartFrame: readBoolean('useStartFrame') ?? false,
    useEndFrame: readBoolean('useEndFrame') ?? false,
    characterPriorities: priorities,
    continuityPriority,
    rationale: semanticText(candidate.rationale, 1000),
    confidence,
    reviewStatus: 'pending',
    generatedAt: Date.now(),
  };
}

export type ReferenceConflictChoice = 'prefer_continuity' | 'prefer_multimodal' | 'cancel';

export interface IgnoredRenderInput {
  role: DirectorImageRole | 'reference_media';
  uri?: string;
  sourceId?: string;
  label?: string;
  reason: string;
}

export interface DirectorRenderInputs {
  mode: RenderReferenceMode;
  main?: DirectorImageInput;
  startFrame?: DirectorImageInput;
  endFrame?: DirectorImageInput;
  sceneReferences: DirectorImageInput[];
  locationReferences: DirectorImageInput[];
  characterReferences: DirectorImageInput[];
  referenceMedia?: DirectorReferenceMedia[];
  multimodal?: {
    pictures: Array<DirectorReferenceMedia & { slotIndex: number }>;
    videos: Array<DirectorReferenceMedia & { slotIndex: number }>;
    audios: Array<DirectorReferenceMedia & { slotIndex: number }>;
  };
  originalPrompt?: string;
  adjustedPrompt?: string;
  adjustedPromptStatus?: RenderPromptState['adjustedPromptStatus'];
}

export interface InputResolutionNote {
  role: DirectorImageRole;
  source: DirectorImageSource;
  sourceId?: string;
  sourceVersion?: string;
  message: string;
}

export interface DirectorInputResolutionReport {
  notes: InputResolutionNote[];
  warnings: string[];
  errors: string[];
  ignoredInputs?: IgnoredRenderInput[];
}

export interface DirectorRenderRequest {
  projectId: string;
  sceneId: number;
  backend: 'provider_api' | 'comfyui';
  workflowId?: string;
  instanceUrl?: string;
  prompt: string;
  negativePrompt?: string;
  durationSeconds: number;
  aspectRatio?: string;
  inputs: DirectorRenderInputs;
  parameters?: Record<string, unknown>;
}

export interface ContinuitySuggestion {
  mode: 'independent' | 'shared_boundary';
  confidence: number;
  reason: string;
}

export type ReviewStatus =
  | 'pending'
  | 'auto_accepted'
  | 'manually_confirmed'
  | 'manually_overridden'
  | 'stale';

export interface CharacterReferenceSelection {
  selectedCharacterIds: string[];
  candidates: Array<{ characterId: string; rank: number; reason: string }>;
  confidence: number;
  reviewStatus: ReviewStatus;
}

export interface WorkflowSelection {
  recommendedWorkflowId: string;
  selectedWorkflowId: string;
  selectionReason: string;
  manuallyOverridden: boolean;
  inputFingerprint?: string;
  status: 'ready' | 'stale';
  referenceConflictChoice?: ReferenceConflictChoice;
  ignoredInputs?: IgnoredRenderInput[];
}

export interface WorkflowInputReport {
  injected: Array<{ field: string; nodeId: string; filename: string }>;
  fallback: Array<{ field: string; from: string; to: string }>;
  skipped: Array<{ field: string; reason: string }>;
  warnings: string[];
  errors: string[];
}

export function stableRenderFingerprint(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, normalize(item)]),
      );
    }
    return input;
  };

  const text = JSON.stringify(normalize(value));
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function allDirectorImageInputs(inputs: DirectorRenderInputs): DirectorImageInput[] {
  return [
    inputs.main,
    inputs.startFrame,
    inputs.endFrame,
    ...inputs.sceneReferences,
    ...inputs.locationReferences,
    ...inputs.characterReferences,
  ].filter((item): item is DirectorImageInput => Boolean(item?.uri));
}
