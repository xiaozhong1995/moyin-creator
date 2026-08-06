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
  | 'character_reference';

export type DirectorImageSource =
  | 'explicit'
  | 'previous_shot'
  | 'manual'
  | 'fallback'
  | 'missing';

export interface DirectorImageInput {
  role: DirectorImageRole;
  uri: string;
  sourceId?: string;
  label?: string;
  required?: boolean;
  source: DirectorImageSource;
  sourceVersion?: string;
  fallback?: boolean;
}

export interface DirectorReferenceMedia {
  uri: string;
  kind: 'picture' | 'video' | 'audio';
  name?: string;
  source?: 'explicit' | 'media_library' | 'manual';
  hasAudio?: boolean;
  audioMode?: 'paired' | 'standalone' | 'off';
}

export interface DirectorRenderInputs {
  main?: DirectorImageInput;
  startFrame?: DirectorImageInput;
  endFrame?: DirectorImageInput;
  sceneReferences: DirectorImageInput[];
  locationReferences: DirectorImageInput[];
  characterReferences: DirectorImageInput[];
  referenceMedia?: DirectorReferenceMedia[];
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
