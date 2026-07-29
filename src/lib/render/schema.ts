// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render schema validation helpers — T01
 */

import { RENDER_SCHEMA_VERSION } from './types';
import type { AssetRecord, UnifiedShot, GenerationJob, TimelineProject } from './types';

export { RENDER_SCHEMA_VERSION };

export interface VersionedRecord {
  schemaVersion?: number;
}

export function isCurrentSchemaVersion(record: VersionedRecord): boolean {
  return record.schemaVersion === RENDER_SCHEMA_VERSION;
}

/** Minimal runtime check that an object looks like an AssetRecord */
export function isAssetRecord(val: unknown): val is AssetRecord {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.projectId === 'string' &&
    typeof r.kind === 'string' &&
    typeof r.role === 'string' &&
    typeof r.name === 'string' &&
    typeof r.status === 'string'
  );
}

/** Minimal runtime check that an object looks like a GenerationJob */
export function isGenerationJob(val: unknown): val is GenerationJob {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.projectId === 'string' &&
    typeof r.type === 'string' &&
    typeof r.backend === 'string' &&
    typeof r.status === 'string'
  );
}

/** Minimal runtime check that an object looks like a UnifiedShot */
export function isUnifiedShot(val: unknown): val is UnifiedShot {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.projectId === 'string' &&
    typeof r.order === 'number' &&
    typeof r.status === 'string'
  );
}

/** Minimal runtime check that an object looks like a TimelineProject */
export function isTimelineProject(val: unknown): val is TimelineProject {
  if (!val || typeof val !== 'object') return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.projectId === 'string' &&
    Array.isArray(r.segments) &&
    Array.isArray(r.subtitles)
  );
}

/** Protocol fixture for testing and validation */
export const RENDER_PROTOCOL_FIXTURE = {
  schemaVersion: RENDER_SCHEMA_VERSION,
  asset: {
    id: 'asset-fixture-001',
    projectId: 'project-fixture-001',
    kind: 'image',
    role: 'main_image',
    name: 'test-image.png',
    status: 'available',
    createdAt: 0,
    updatedAt: 0,
  } satisfies Omit<AssetRecord, 'localUri' | 'remoteUrl' | 'mimeType' | 'width' | 'height' | 'durationMs' | 'sourceJobId' | 'sourceAssetIds' | 'hash'>,
  shot: {
    id: 'shot-fixture-001',
    projectId: 'project-fixture-001',
    order: 0,
    title: 'Test Shot',
    storyPrompt: '',
    imagePrompt: '',
    motionPrompt: '',
    durationMs: 3000,
    characterIds: [],
    assetIds: [],
    continuityMode: 'independent',
    locked: false,
    contentVersion: 1,
    renderVersion: 1,
    status: 'draft',
    createdAt: 0,
    updatedAt: 0,
  } satisfies UnifiedShot,
  job: {
    id: 'job-fixture-001',
    projectId: 'project-fixture-001',
    type: 'video',
    backend: 'comfyui',
    inputAssetIds: [],
    outputAssetIds: [],
    parameters: {},
    status: 'queued',
    progress: 0,
    retryCount: 0,
    unknownOutcome: false,
    createdAt: 0,
    updatedAt: 0,
  } satisfies GenerationJob,
};
