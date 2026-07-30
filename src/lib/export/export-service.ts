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
 */
export function validateTimelineForExport(
  timeline: TimelineProject,
  assets: Map<string, AssetRecord>,
): TimelineValidationError[] {
  const assetIds = new Set(assets.keys());
  return validateTimeline(timeline, assetIds);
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
    assetPathMap[seg.assetId] = asset.localUri;
  }

  // Include audio asset if present
  if (timeline.audioTrack) {
    const audioAsset = assets.get(timeline.audioTrack.assetId);
    if (audioAsset && audioAsset.localUri) {
      assetPathMap[timeline.audioTrack.assetId] = audioAsset.localUri;
    }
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
