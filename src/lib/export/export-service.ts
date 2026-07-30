// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Export service — T17
 * Validates timeline and exports final video via FFmpeg runner.
 * Uses localUri embedded in TimelineSegment/AudioTrack (no separate asset store needed).
 */

import type { TimelineProject } from '@/lib/render/types';
import type { TimelineValidationError } from '@/lib/timeline/timeline-builder';
import { validateTimeline } from '@/lib/timeline/timeline-builder';

export interface TimelineExportInput {
  timeline: TimelineProject;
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
 * Checks: segments present, each segment has a localUri, audio track has localUri if present.
 */
export function validateTimelineForExport(
  timeline: TimelineProject,
): TimelineValidationError[] {
  const errors: TimelineValidationError[] = [];

  // Check basic segment validity (non-empty, positive durations, known assetIds)
  errors.push(...validateTimeline(timeline, new Set(timeline.segments.map((s) => s.assetId))));

  // Check each segment has a resolvable localUri
  for (const seg of timeline.segments) {
    if (!seg.localUri || !seg.localUri.trim()) {
      errors.push({
        type: 'missing_asset',
        message: `Segment "${seg.id}": video file not available (no local URI). Re-generate or re-link the video.`,
        segmentId: seg.id,
      });
    }
  }

  // Check audio track has a resolvable localUri if present
  if (timeline.audioTrack && (!timeline.audioTrack.localUri || !timeline.audioTrack.localUri.trim())) {
    errors.push({
      type: 'missing_asset',
      message: 'Audio track has no local URI. Re-import the audio file.',
    });
  }

  return errors;
}

/**
 * Exports a timeline to a video file via the Main process FFmpeg runner.
 * Resolves local-image://, local-video://, and absolute URIs through IPC.
 */
export async function exportTimelineVideo(
  input: TimelineExportInput,
): Promise<TimelineExportResult> {
  if (typeof window === 'undefined' || !window.renderAPI) {
    return { success: false, error: 'renderAPI not available' };
  }

  const { timeline, outputPath } = input;

  // Resolve all segment asset URIs to absolute paths
  const assetPathMap: Record<string, string> = {};
  for (const seg of timeline.segments) {
    if (!seg.localUri) {
      return { success: false, error: `Segment "${seg.id}" has no localUri` };
    }
    const resolvedPath = await window.renderAPI.resolveLocalUri(seg.localUri);
    if (!resolvedPath.success || !resolvedPath.data) {
      return { success: false, error: `Failed to resolve video URI for segment "${seg.id}": ${seg.localUri}` };
    }
    assetPathMap[seg.assetId] = resolvedPath.data;
  }

  // Resolve audio track URI if present
  if (timeline.audioTrack) {
    if (!timeline.audioTrack.localUri) {
      return { success: false, error: 'Audio track has no localUri' };
    }
    const resolvedPath = await window.renderAPI.resolveLocalUri(timeline.audioTrack.localUri);
    if (!resolvedPath.success || !resolvedPath.data) {
      return { success: false, error: `Failed to resolve audio URI: ${timeline.audioTrack.localUri}` };
    }
    assetPathMap[timeline.audioTrack.assetId] = resolvedPath.data;
  }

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
