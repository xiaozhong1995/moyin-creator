// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Timeline builder — T15
 * Assembles shots, audio, and subtitles into a unified TimelineProject.
 */

import type { TimelineProject, TimelineSegment, AudioTrack, SubtitleCue } from '@/lib/render/types';
import { nanoid } from 'nanoid';

export interface ShotForTimeline {
  shotId: string;
  videoAssetId: string | undefined;
  /** Resolved local URI for the video file. */
  videoLocalUri?: string;
  durationMs: number;
  locked: boolean;
  transition?: TimelineSegment['transition'];
}

/**
 * Builds timeline segments from shots, placing them end-to-end.
 * Shots without a video asset are excluded (caller decides whether to block export).
 */
export function buildSegmentsFromShots(shots: ShotForTimeline[]): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  let cursor = 0;

  for (const shot of shots) {
    if (!shot.videoAssetId) { cursor += shot.durationMs; continue; }
    segments.push({
      id: nanoid(),
      shotId: shot.shotId,
      assetId: shot.videoAssetId,
      localUri: shot.videoLocalUri,
      startMs: cursor,
      endMs: cursor + shot.durationMs,
      transition: shot.transition,
      locked: shot.locked,
    });
    cursor += shot.durationMs;
  }

  return segments;
}

/**
 * Creates an empty TimelineProject for a project.
 */
export function createEmptyTimeline(projectId: string): TimelineProject {
  return {
    projectId,
    subtitles: [],
    segments: [],
    fps: 30,
    width: 1920,
    height: 1080,
    exportStatus: 'idle',
  };
}

// ─────────────────────────────────────────────
// Timeline validation
// ─────────────────────────────────────────────

export interface TimelineValidationError {
  type: 'overlap' | 'missing_asset' | 'out_of_range' | 'empty' | 'stale_subtitle';
  segmentId?: string;
  message: string;
}

/**
 * Validates a timeline before export.
 * Returns blocking errors that prevent export.
 */
export function validateTimeline(
  timeline: TimelineProject,
  assetIds: Set<string>,
): TimelineValidationError[] {
  const errors: TimelineValidationError[] = [];
  const { segments, subtitles, audioTrack } = timeline;
  const audioDuration = audioTrack?.durationMs;

  if (segments.length === 0) {
    errors.push({ type: 'empty', message: 'Timeline has no video segments' });
    return errors;
  }

  // Check for missing assets
  for (const seg of segments) {
    if (!assetIds.has(seg.assetId)) {
      errors.push({ type: 'missing_asset', segmentId: seg.id, message: `Segment "${seg.id}" references missing asset "${seg.assetId}"` });
    }
  }

  // Check for segment overlap
  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.startMs < prev.endMs) {
      errors.push({ type: 'overlap', segmentId: curr.id, message: `Segment "${curr.id}" overlaps with "${prev.id}"` });
    }
  }

  // Check out-of-range vs audio track
  if (audioDuration !== undefined) {
    for (const seg of segments) {
      if (seg.endMs > audioDuration) {
        errors.push({ type: 'out_of_range', segmentId: seg.id, message: `Segment "${seg.id}" extends beyond audio track (${seg.endMs}ms > ${audioDuration}ms)` });
      }
    }
    for (const cue of subtitles) {
      if (cue.endMs > audioDuration) {
        errors.push({ type: 'stale_subtitle', message: `Subtitle at ${cue.startMs}ms extends beyond audio track` });
      }
    }
  }

  return errors;
}
