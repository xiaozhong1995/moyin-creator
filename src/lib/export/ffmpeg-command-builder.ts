// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * FFmpeg command builder — T16
 * Builds safe ffmpeg parameter arrays for timeline export.
 * Handles: normalization, concat, transitions, audio mixing.
 */

import type { TimelineSegment, TimelineTransition, AudioTrack } from '@/lib/render/types';

export interface ExportSpec {
  segments: TimelineSegment[];
  audioTrack?: AudioTrack;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  /** Map assetId → local file path */
  assetPathMap: Map<string, string>;
}

/**
 * Build ffmpeg args for exporting a timeline.
 * Uses concat demuxer for simple cut transitions, filter_complex for fades/dissolves/wipes.
 */
export function buildExportCommand(spec: ExportSpec): string[] {
  const args: string[] = [];

  // Input video segments
  for (const seg of spec.segments) {
    const videoPath = spec.assetPathMap.get(seg.assetId);
    if (!videoPath) {
      throw new Error(`Asset path not found for assetId: ${seg.assetId}`);
    }
    args.push('-i', videoPath);
  }

  // Input audio track (if present)
  let audioInputIndex = -1;
  if (spec.audioTrack) {
    const audioPath = spec.assetPathMap.get(spec.audioTrack.assetId);
    if (audioPath) {
      args.push('-i', audioPath);
      audioInputIndex = spec.segments.length;
    }
  }

  // Determine if we need filter_complex (for transitions beyond 'cut')
  const needsFilterComplex = spec.segments.some(s => s.transition && s.transition !== 'cut');

  if (needsFilterComplex) {
    // Build filter_complex for transitions with accurate offset tracking
    const filterParts: string[] = [];
    let prevLabel = '';
    let accumulatedDuration = 0; // Track output duration after transitions

    for (let i = 0; i < spec.segments.length; i++) {
      const seg = spec.segments[i];
      const inputLabel = `[${i}:v]`;
      const scaledLabel = `[v${i}]`;
      const segDurationSec = (seg.endMs - seg.startMs) / 1000;

      // Scale and pad each input to target resolution
      filterParts.push(`${inputLabel}scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}${scaledLabel}`);

      if (i === 0) {
        prevLabel = scaledLabel;
        accumulatedDuration = segDurationSec;
        continue;
      }

      const transition = seg.transition ?? 'cut';
      const outLabel = `[vout${i}]`;

      // Validate transition type
      const supportedTransitions = ['cut', 'fade', 'dissolve', 'wipeleft', 'wiperight'];
      if (!supportedTransitions.includes(transition)) {
        throw new Error(`Unsupported transition type: ${transition}. Supported: ${supportedTransitions.join(', ')}`);
      }

      if (transition === 'cut') {
        // No overlap for cut transitions - simple concat
        filterParts.push(`${prevLabel}${scaledLabel}concat=n=2:v=1:a=0${outLabel}`);
        accumulatedDuration += segDurationSec; // No overlap
      } else {
        // Xfade transitions have overlap - clamp duration to avoid negative offsets
        const maxTransitionDur = Math.min(0.5, segDurationSec * 0.9, accumulatedDuration * 0.9);
        const duration = maxTransitionDur;
        const offset = accumulatedDuration - duration;

        if (transition === 'fade') {
          filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=fade:duration=${duration}:offset=${offset}${outLabel}`);
        } else if (transition === 'dissolve') {
          filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=dissolve:duration=${duration}:offset=${offset}${outLabel}`);
        } else if (transition === 'wipeleft') {
          filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=wipeleft:duration=${duration}:offset=${offset}${outLabel}`);
        } else if (transition === 'wiperight') {
          filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=wiperight:duration=${duration}:offset=${offset}${outLabel}`);
        }

        // Update accumulated duration: previous + new segment - overlap
        accumulatedDuration += segDurationSec - duration;
      }

      prevLabel = outLabel;
    }

    args.push('-filter_complex', filterParts.join(';'));
    args.push('-map', prevLabel);
  } else {
    // Simple concat (all cuts) — use concat demuxer via filter_complex
    const scaleFilters = spec.segments.map((_, i) =>
      `[${i}:v]scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}[v${i}]`
    ).join(';');
    const concatFilter = spec.segments.map((_, i) => `[v${i}]`).join('') + `concat=n=${spec.segments.length}:v=1:a=0[vout]`;

    args.push('-filter_complex', `${scaleFilters};${concatFilter}`);
    args.push('-map', '[vout]');
  }

  // Map audio (if present) and apply -shortest to trim to video timeline duration
  if (audioInputIndex >= 0) {
    args.push('-map', `${audioInputIndex}:a`);
    args.push('-shortest'); // Trim audio to video duration
  }

  // Output settings
  args.push(
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '23',
    '-pix_fmt', 'yuv420p',
  );

  if (audioInputIndex >= 0) {
    args.push('-c:a', 'aac', '-b:a', '192k');
  }

  // Progress output to stderr
  args.push('-progress', 'pipe:2');

  // Overwrite output
  args.push('-y');

  // Output file
  args.push(spec.outputPath);

  return args;
}

/**
 * Validates that all segment asset paths exist.
 * Throws if any are missing.
 */
export function validateSegmentPaths(segments: TimelineSegment[], assetPathMap: Map<string, string>): void {
  for (const seg of segments) {
    if (!assetPathMap.has(seg.assetId)) {
      throw new Error(`Missing asset path for segment ${seg.id} (assetId: ${seg.assetId})`);
    }
  }
}
