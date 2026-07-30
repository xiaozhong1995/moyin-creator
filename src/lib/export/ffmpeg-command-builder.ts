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
 * Uses concat demuxer for simple cut transitions, filter_complex for fades/dissolves.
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
    // Build filter_complex for transitions
    const filterParts: string[] = [];
    let prevLabel = '';

    for (let i = 0; i < spec.segments.length; i++) {
      const seg = spec.segments[i];
      const inputLabel = `[${i}:v]`;
      const scaledLabel = `[v${i}]`;

      // Scale and pad each input to target resolution
      filterParts.push(`${inputLabel}scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}${scaledLabel}`);

      if (i === 0) {
        prevLabel = scaledLabel;
        continue;
      }

      const transition = seg.transition ?? 'cut';
      const duration = 0.5; // Transition duration in seconds
      const outLabel = `[vout${i}]`;

      if (transition === 'fade' || transition === 'dissolve') {
        filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=fade:duration=${duration}:offset=${(seg.startMs - duration * 1000) / 1000}${outLabel}`);
      } else if (transition === 'wipeleft') {
        filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=wipeleft:duration=${duration}:offset=${(seg.startMs - duration * 1000) / 1000}${outLabel}`);
      } else if (transition === 'wiperight') {
        filterParts.push(`${prevLabel}${scaledLabel}xfade=transition=wiperight:duration=${duration}:offset=${(seg.startMs - duration * 1000) / 1000}${outLabel}`);
      } else {
        // 'cut' — just concat
        filterParts.push(`${prevLabel}${scaledLabel}concat=n=2:v=1:a=0${outLabel}`);
      }

      prevLabel = outLabel;
    }

    args.push('-filter_complex', filterParts.join(';'));
    args.push('-map', prevLabel);
  } else {
    // Simple concat (all cuts) — use concat demuxer via filter_complex
    const concatInputs = spec.segments.map((_, i) => `[${i}:v]`).join('');
    const scaleFilters = spec.segments.map((_, i) =>
      `[${i}:v]scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}[v${i}]`
    ).join(';');
    const concatFilter = spec.segments.map((_, i) => `[v${i}]`).join('') + `concat=n=${spec.segments.length}:v=1:a=0[vout]`;

    args.push('-filter_complex', `${scaleFilters};${concatFilter}`);
    args.push('-map', '[vout]');
  }

  // Map audio (if present)
  if (audioInputIndex >= 0) {
    args.push('-map', `${audioInputIndex}:a`);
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
