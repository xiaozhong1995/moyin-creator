// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * SRT parser and subtitle validator — T14
 * Pure functions, no DOM / React / Electron dependencies.
 * Migrated from AniFlow SRT parsing capability.
 */

import type { SubtitleCue, SubtitleValidationStatus } from '@/lib/render/types';
import { nanoid } from 'nanoid';

// ─────────────────────────────────────────────
// SRT time parsing
// ─────────────────────────────────────────────

const SRT_TIMESTAMP_PATTERN = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/;

/**
 * Parses a SRT timestamp string to milliseconds.
 * Accepts both comma (standard) and dot (common variant) as decimal separator.
 * Returns null if the format is invalid.
 */
export function parseSrtTimestamp(ts: string): number | null {
  const m = ts.trim().match(SRT_TIMESTAMP_PATTERN);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const ms = parseInt(m[4], 10);
  if (min >= 60 || sec >= 60) return null;
  return h * 3_600_000 + min * 60_000 + sec * 1_000 + ms;
}

export function formatSrtTimestamp(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const min = Math.floor((ms % 3_600_000) / 60_000);
  const sec = Math.floor((ms % 60_000) / 1_000);
  const rest = ms % 1_000;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(rest).padStart(3, '0')}`;
}

// ─────────────────────────────────────────────
// SRT parsing
// ─────────────────────────────────────────────

export interface SrtParseError {
  lineNumber: number;
  message: string;
}

export interface SrtParseResult {
  cues: SubtitleCue[];
  errors: SrtParseError[];
}

/**
 * Parses a UTF-8 SRT string (or Buffer) into subtitle cues.
 * Handles BOM, CRLF/LF, empty blocks, and multi-line text.
 * Does not validate overlap or out-of-range — use validateSubtitles for that.
 */
export function parseSrt(input: string | Uint8Array): SrtParseResult {
  const errors: SrtParseError[] = [];
  const cues: SubtitleCue[] = [];

  // Strip UTF-8 BOM if present
  let text: string;
  if (input instanceof Uint8Array) {
    const decoder = new TextDecoder('utf-8');
    text = decoder.decode(input);
  } else {
    text = input;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  // Normalize line endings
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Split into blocks separated by blank lines
  const blocks = text.split(/\n\n+/);
  let lineOffset = 1;

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) { lineOffset += block.split('\n').length + 1; continue; }

    const lines = trimmed.split('\n');
    const blockStartLine = lineOffset;
    lineOffset += lines.length + 1;

    if (lines.length < 2) {
      errors.push({ lineNumber: blockStartLine, message: `Block too short (need index + timestamp + text)` });
      continue;
    }

    // Line 0: sequence number (we ignore it, just validate it's numeric)
    const seqLine = lines[0].trim();
    if (!/^\d+$/.test(seqLine)) {
      errors.push({ lineNumber: blockStartLine, message: `Expected sequence number, got: ${seqLine}` });
      continue;
    }

    // Line 1: timestamps
    const timeLine = lines[1].trim();
    const arrowIdx = timeLine.indexOf('-->');
    if (arrowIdx === -1) {
      errors.push({ lineNumber: blockStartLine + 1, message: `Missing --> in timestamp line: ${timeLine}` });
      continue;
    }

    const startStr = timeLine.slice(0, arrowIdx).trim();
    const endStr = timeLine.slice(arrowIdx + 3).trim().split(/\s/)[0]; // ignore positioning tokens

    const startMs = parseSrtTimestamp(startStr);
    const endMs = parseSrtTimestamp(endStr);

    if (startMs === null) {
      errors.push({ lineNumber: blockStartLine + 1, message: `Invalid start timestamp: ${startStr}` });
      continue;
    }
    if (endMs === null) {
      errors.push({ lineNumber: blockStartLine + 1, message: `Invalid end timestamp: ${endStr}` });
      continue;
    }

    // Lines 2+: text content (may be multi-line)
    const text = lines.slice(2).join('\n').trim();

    let validationStatus: SubtitleValidationStatus = 'valid';
    if (endMs <= startMs) {
      validationStatus = 'invalid';
      errors.push({ lineNumber: blockStartLine + 1, message: `End time ${endStr} <= start time ${startStr}` });
    }

    cues.push({
      id: nanoid(),
      startMs,
      endMs,
      text,
      validationStatus,
    });
  }

  return { cues, errors };
}

// ─────────────────────────────────────────────
// Subtitle validation
// ─────────────────────────────────────────────

export interface SubtitleValidationOptions {
  audioDurationMs?: number;
  allowGaps?: boolean;
}

/**
 * Validates subtitle cues for overlap, out-of-range, and empty text.
 * Mutates the validationStatus field of each cue in-place.
 * Returns validation error messages.
 */
export function validateSubtitles(
  cues: SubtitleCue[],
  options: SubtitleValidationOptions = {},
): string[] {
  const { audioDurationMs } = options;
  const errors: string[] = [];

  // Sort by start time for overlap detection
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);

  for (let i = 0; i < sorted.length; i++) {
    const cue = sorted[i];
    // Reset to valid first
    cue.validationStatus = 'valid';

    if (!cue.text.trim()) {
      cue.validationStatus = 'invalid';
      errors.push(`Cue ${i + 1}: empty text`);
    }

    if (cue.endMs <= cue.startMs) {
      cue.validationStatus = 'invalid';
      errors.push(`Cue ${i + 1}: end time (${formatSrtTimestamp(cue.endMs)}) is not after start time (${formatSrtTimestamp(cue.startMs)})`);
    }

    if (audioDurationMs !== undefined && cue.endMs > audioDurationMs) {
      cue.validationStatus = 'out_of_range';
      errors.push(`Cue ${i + 1}: extends beyond audio duration (${formatSrtTimestamp(cue.endMs)} > ${formatSrtTimestamp(audioDurationMs)})`);
    }

    // Check overlap with previous cue
    if (i > 0) {
      const prev = sorted[i - 1];
      if (cue.startMs < prev.endMs) {
        cue.validationStatus = 'overlap';
        if (prev.validationStatus === 'valid') prev.validationStatus = 'overlap';
        errors.push(`Cue ${i + 1} overlaps with cue ${i}: [${formatSrtTimestamp(prev.startMs)}-${formatSrtTimestamp(prev.endMs)}] overlaps [${formatSrtTimestamp(cue.startMs)}-${formatSrtTimestamp(cue.endMs)}]`);
      }
    }
  }

  return errors;
}

// ─────────────────────────────────────────────
// Shot matching
// ─────────────────────────────────────────────

export interface ShotTimeRange {
  shotId: string;
  startMs: number;
  endMs: number;
}

/**
 * Matches subtitle cues to shots based on temporal overlap.
 * Returns a map of shotId → cues that overlap with that shot's time range.
 * Pure function — does not modify Store or timeline.
 */
export function matchCuesToShots(
  cues: SubtitleCue[],
  shots: ShotTimeRange[],
): Map<string, SubtitleCue[]> {
  const result = new Map<string, SubtitleCue[]>();

  for (const shot of shots) {
    const matching = cues.filter(
      (c) => c.startMs < shot.endMs && c.endMs > shot.startMs,
    );
    if (matching.length > 0) {
      result.set(shot.shotId, matching);
    }
  }

  return result;
}
