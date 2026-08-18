// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Shot adapter — T02
 * Converts moyin-creator SplitScene → UnifiedShot without modifying any Store.
 * All conversions are pure functions; callers decide when to persist the result.
 */

import { nanoid } from 'nanoid';
import type { UnifiedShot, AssetRecord, GenerationJobStatus } from './types';
import { createAssetRecord, findExistingAsset, classifyUri } from './asset-resolver';

// ─────────────────────────────────────────────
// Minimal SplitScene interface (structural typing)
// We intentionally avoid importing director-store to keep this module decoupled.
// ─────────────────────────────────────────────

export interface SplitSceneSnapshot {
  id: number | string;
  sceneName?: string;
  imagePrompt?: string;
  imageDataUrl?: string | null;
  imageHttpUrl?: string | null;
  endFramePrompt?: string;
  endFrameImageUrl?: string | null;
  endFrameHttpUrl?: string | null;
  videoPrompt?: string;
  videoUrl?: string | null;
  videoMediaId?: string | null;
  characterIds?: string[];
  sceneLibraryId?: string;
  duration?: number | string;
  videoStatus?: string;
  row?: number;
  col?: number;
}

// ─────────────────────────────────────────────
// Duration conversion
// ─────────────────────────────────────────────

function toDurationMs(duration: number | string | undefined): number {
  if (typeof duration === 'number') return duration < 100 ? duration * 1000 : duration;
  if (typeof duration === 'string') {
    const n = parseFloat(duration);
    if (!isNaN(n)) return n < 100 ? n * 1000 : n;
  }
  return 5000; // default 5 s; generated shots use a 4-15 s range
}

// ─────────────────────────────────────────────
// Video status mapping
// ─────────────────────────────────────────────

function mapVideoStatus(status: string | undefined): GenerationJobStatus | undefined {
  switch (status) {
    case 'completed': return 'succeeded';
    case 'failed': return 'failed';
    case 'generating': return 'running';
    case 'uploading': return 'uploading';
    case 'idle': return undefined;
    default: return undefined;
  }
}

// ─────────────────────────────────────────────
// Shot conversion
// ─────────────────────────────────────────────

export interface ShotAdapterResult {
  shot: UnifiedShot;
  /** New AssetRecords created during this conversion (caller should persist) */
  newAssets: AssetRecord[];
  /** Fields that had unresolvable URIs */
  missingFields: string[];
}

/**
 * Converts a SplitScene snapshot to a UnifiedShot.
 * @param scene - The SplitScene to convert
 * @param projectId - The target project ID
 * @param existingAssets - Already-known assets for deduplication
 */
export function splitSceneToUnifiedShot(
  scene: SplitSceneSnapshot,
  projectId: string,
  existingAssets: AssetRecord[] = [],
): ShotAdapterResult {
  const now = Date.now();
  const newAssets: AssetRecord[] = [];
  const missingFields: string[] = [];
  const allAssets = [...existingAssets];

  function resolveAsset(
    uri: string | null | undefined,
    field: string,
    role: AssetRecord['role'],
    kind: AssetRecord['kind'],
    name: string,
  ): string | undefined {
    if (!uri || classifyUri(uri) === 'empty') return undefined;
    const existing = findExistingAsset(allAssets, uri);
    if (existing) return existing.id;

    // Data URLs must be persisted by the caller; mark as missing for now
    if (classifyUri(uri) === 'data-url') {
      missingFields.push(`${field} (data URL — must be persisted before use)`);
      const asset = createAssetRecord({
        id: nanoid(),
        projectId,
        kind,
        role,
        name,
        uri, // status will be 'missing' from createAssetRecord
      });
      newAssets.push(asset);
      allAssets.push(asset);
      return asset.id;
    }

    const asset = createAssetRecord({
      id: nanoid(),
      projectId,
      kind,
      role,
      name,
      uri,
    });

    if (asset.status === 'missing') {
      missingFields.push(field);
    }

    newAssets.push(asset);
    allAssets.push(asset);
    return asset.id;
  }

  const sceneId = String(scene.id);

  const mainImageAssetId = resolveAsset(
    scene.imageHttpUrl ?? scene.imageDataUrl,
    'imageHttpUrl/imageDataUrl',
    'main_image',
    'image',
    `shot-${sceneId}-main`,
  );

  const endFrameAssetId = resolveAsset(
    scene.endFrameHttpUrl ?? scene.endFrameImageUrl,
    'endFrameHttpUrl/endFrameImageUrl',
    'end_frame',
    'image',
    `shot-${sceneId}-endframe`,
  );

  const videoAssetId = resolveAsset(
    scene.videoUrl,
    'videoUrl',
    'video_result',
    'video',
    `shot-${sceneId}-video`,
  );

  const assetIds = [mainImageAssetId, endFrameAssetId, videoAssetId].filter(Boolean) as string[];

  const shot: UnifiedShot = {
    id: `shot-${sceneId}`,
    projectId,
    order: typeof scene.row === 'number' ? scene.row * 100 + (scene.col ?? 0) : 0,
    title: scene.sceneName ?? `Shot ${sceneId}`,
    storyPrompt: '',
    imagePrompt: scene.imagePrompt ?? '',
    endFramePrompt: scene.endFramePrompt,
    motionPrompt: scene.videoPrompt ?? '',
    durationMs: toDurationMs(scene.duration),
    characterIds: scene.characterIds ?? [],
    sceneId: scene.sceneLibraryId,
    assetIds,
    mainImageAssetId,
    endFrameAssetId,
    videoAssetId,
    continuityMode: 'independent',
    locked: false,
    contentVersion: 1,
    renderVersion: 1,
    status: mainImageAssetId ? 'ready' : 'draft',
    legacySource: {
      source: 'moyin-split-scene',
      sourceId: sceneId,
      sourceProjectId: projectId,
      migratedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  };

  return { shot, newAssets, missingFields };
}

/**
 * Batch-converts SplitScenes, automatically deduplicating shared assets.
 */
export function splitScenesToUnifiedShots(
  scenes: SplitSceneSnapshot[],
  projectId: string,
  existingAssets: AssetRecord[] = [],
): { shots: UnifiedShot[]; allNewAssets: AssetRecord[]; missingFields: string[] } {
  const shots: UnifiedShot[] = [];
  const allNewAssets: AssetRecord[] = [];
  const missingFields: string[] = [];

  let running = [...existingAssets];

  for (const scene of scenes) {
    const result = splitSceneToUnifiedShot(scene, projectId, running);
    shots.push(result.shot);
    allNewAssets.push(...result.newAssets);
    missingFields.push(...result.missingFields);
    running = running.concat(result.newAssets);
  }

  return { shots, allNewAssets, missingFields };
}
