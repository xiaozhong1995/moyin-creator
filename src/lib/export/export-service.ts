// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Export service — T17
 * Validates timeline and exports final video via FFmpeg runner.
 */

import type { TimelineProject, AssetRecord } from '@/lib/render/types';
import type { TimelineValidationError } from '@/lib/timeline/timeline-builder';
import { validateTimeline } from '@/lib/timeline/timeline-builder';

export interface TimelineExportInput {
  timeline: TimelineProject;
  /** Map assetId → AssetRecord for resolving local paths */
  assets: Map<string, AssetRecord>;
  /** Desired output path */
  outputPath: string;
}

export interface TimelineExportResult {
  success: boolean;
  outputPath?: string;
  error?: string;
}

/**
 * Validates a timeline before export.
 * Returns errors that block export, or an empty array if valid.
 * Checks: segment asset IDs exist, asset records have valid localUri, audio asset if present.
 */
export function validateTimelineForExport(
  timeline: TimelineProject,
  assets: Map<string, AssetRecord>,
): TimelineValidationError[] {
  const errors: TimelineValidationError[] = [];

  // First check asset IDs are registered
  const assetIds = new Set(assets.keys());
  errors.push(...validateTimeline(timeline, assetIds));

  // Then validate that each asset record has a usable localUri
  for (const seg of timeline.segments) {
    const asset = assets.get(seg.assetId);
    if (!asset) {
      errors.push({
        type: 'missing_asset',
        message: `Segment ${seg.id}: asset ${seg.assetId} not found in asset map`,
        segmentId: seg.id,
      });
    } else if (!asset.localUri || typeof asset.localUri !== 'string' || !asset.localUri.trim()) {
      errors.push({
        type: 'missing_asset',
        message: `Segment ${seg.id}: asset ${seg.assetId} has no valid localUri`,
        segmentId: seg.id,
      });
    }
  }

  // Validate audio track asset if present
  if (timeline.audioTrack) {
    const audioAsset = assets.get(timeline.audioTrack.assetId);
    if (!audioAsset) {
      errors.push({
        type: 'missing_asset',
        message: `Audio track: asset ${timeline.audioTrack.assetId} not found in asset map`,
      });
    } else if (!audioAsset.localUri || typeof audioAsset.localUri !== 'string' || !audioAsset.localUri.trim()) {
      errors.push({
        type: 'missing_asset',
        message: `Audio track: asset ${timeline.audioTrack.assetId} has no valid localUri`,
      });
    }
  }

  return errors;
}

/**
 * Exports a timeline to a video file via the Main process FFmpeg runner.
 * Assumes validation has already passed.
 */
export async function exportTimelineVideo(
  input: TimelineExportInput,
): Promise<TimelineExportResult> {
  if (typeof window === 'undefined' || !window.renderAPI) {
    return { success: false, error: 'renderAPI not available' };
  }

  const { timeline, assets, outputPath } = input;

  // Build assetPathMap for FFmpeg
  const assetPathMap: Record<string, string> = {};
  for (const seg of timeline.segments) {
    const asset = assets.get(seg.assetId);
    if (!asset || !asset.localUri) {
      return { success: false, error: `Asset not found or has no localUri: ${seg.assetId}` };
    }
    // Resolve local-image://, local-video://, file:// URIs to absolute paths via IPC
    const resolvedPath = await window.renderAPI.resolveLocalUri(asset.localUri);
    if (!resolvedPath.success || !resolvedPath.data) {
      return { success: false, error: `Failed to resolve asset URI: ${asset.localUri}` };
    }
    assetPathMap[seg.assetId] = resolvedPath.data;
  }

  // Include audio asset if present
  if (timeline.audioTrack) {
    const audioAsset = assets.get(timeline.audioTrack.assetId);
    if (!audioAsset || !audioAsset.localUri) {
      return { success: false, error: `Audio track asset not found or has no localUri: ${timeline.audioTrack.assetId}` };
    }
    const resolvedPath = await window.renderAPI.resolveLocalUri(audioAsset.localUri);
    if (!resolvedPath.success || !resolvedPath.data) {
      return { success: false, error: `Failed to resolve audio asset URI: ${audioAsset.localUri}` };
    }
    assetPathMap[timeline.audioTrack.assetId] = resolvedPath.data;
  }

  // Call IPC
  const result = await window.renderAPI.exportTimeline({
    segments: timeline.segments,
    audioTrack: timeline.audioTrack,
    outputPath,
    width: timeline.width,
    height: timeline.height,
    fps: timeline.fps,
    assetPathMap,
  });

  if (!result.success || !result.data) {
    return {
      success: false,
      error: result.error?.message ?? 'Export failed',
    };
  }

  return {
    success: true,
    outputPath: result.data.outputPath,
  };
}
