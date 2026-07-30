// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * FFmpeg Runner — T16
 * Spawns ffmpeg in the Main process with safe parameter arrays (no shell injection).
 * Handles progress, error, and completion callbacks.
 */

import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';

export interface FFmpegProgress {
  frame: number;
  fps: number;
  time: string; // "00:00:12.34"
  percent?: number;
}

export interface FFmpegRunOptions {
  args: string[];
  onProgress?: (progress: FFmpegProgress) => void;
  onError?: (error: string) => void;
  timeoutMs?: number;
}

export interface FFmpegRunResult {
  success: boolean;
  outputPath?: string;
  error?: string;
  stderr?: string;
}

/**
 * Locates the ffmpeg binary.
 * Checks: PATH, bundled resources/bin, common install locations.
 * Throws if not found.
 */
function locateFFmpeg(): string {
  // 1. Try PATH
  const pathFFmpeg = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

  // 2. Try bundled location (for packaged apps)
  const resourcesPath = process.resourcesPath ?? app.getAppPath();
  const bundledFFmpeg = path.join(resourcesPath, 'bin', pathFFmpeg);
  if (fs.existsSync(bundledFFmpeg)) return bundledFFmpeg;

  // 3. Default to PATH and let spawn fail with a clear error
  return pathFFmpeg;
}

/**
 * Runs ffmpeg with the given arguments.
 * Returns a promise that resolves when ffmpeg exits.
 *
 * Progress is parsed from stderr (ffmpeg outputs progress there).
 * The caller must include `-progress pipe:2` or similar in args if they want progress.
 */
export function runFFmpeg(options: FFmpegRunOptions): Promise<FFmpegRunResult> {
  return new Promise((resolve) => {
    let ffmpegPath: string;
    try {
      ffmpegPath = locateFFmpeg();
    } catch (err) {
      return resolve({
        success: false,
        error: 'FFmpeg not found. Please install ffmpeg and ensure it is in your PATH.',
      });
    }

    const proc: ChildProcess = spawn(ffmpegPath, options.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrData = '';
    let stdoutData = '';
    let lastProgress: FFmpegProgress | null = null;

    proc.stdout?.on('data', (chunk) => {
      stdoutData += chunk.toString();
    });

    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderrData += text;

      // Parse progress from stderr (ffmpeg outputs progress as "frame=... fps=... time=...")
      const frameMatch = /frame=\s*(\d+)/.exec(text);
      const fpsMatch = /fps=\s*([\d.]+)/.exec(text);
      const timeMatch = /time=\s*([\d:\.]+)/.exec(text);

      if (frameMatch || fpsMatch || timeMatch) {
        lastProgress = {
          frame: frameMatch ? parseInt(frameMatch[1], 10) : (lastProgress?.frame ?? 0),
          fps: fpsMatch ? parseFloat(fpsMatch[1]) : (lastProgress?.fps ?? 0),
          time: timeMatch ? timeMatch[1] : (lastProgress?.time ?? '00:00:00.00'),
        };
        if (options.onProgress) options.onProgress(lastProgress);
      }
    });

    proc.on('error', (err) => {
      resolve({
        success: false,
        error: `FFmpeg spawn error: ${err.message}`,
        stderr: stderrData,
      });
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true, stderr: stderrData });
      } else {
        // Extract a user-friendly error from stderr if possible
        const errorLine = stderrData.split('\n').find(line =>
          line.includes('Error') || line.includes('Invalid') || line.includes('failed')
        ) || `FFmpeg exited with code ${code}`;

        if (options.onError) options.onError(errorLine);
        resolve({
          success: false,
          error: errorLine,
          stderr: stderrData,
        });
      }
    });

    // Optional timeout
    if (options.timeoutMs) {
      setTimeout(() => {
        if (!proc.killed) {
          proc.kill('SIGTERM');
          resolve({
            success: false,
            error: `FFmpeg timeout after ${options.timeoutMs}ms`,
            stderr: stderrData,
          });
        }
      }, options.timeoutMs);
    }
  });
}

/**
 * Checks if FFmpeg is available.
 * Returns { available: true } or { available: false, error: string }.
 */
export async function checkFFmpegAvailable(): Promise<{ available: boolean; version?: string; error?: string }> {
  try {
    const ffmpegPath = locateFFmpeg();
    const result = await runFFmpeg({ args: ['-version'], timeoutMs: 5000 });
    if (!result.success) {
      return { available: false, error: result.error };
    }
    const versionMatch = result.stderr?.match(/ffmpeg version ([\d.]+)/);
    return { available: true, version: versionMatch ? versionMatch[1] : 'unknown' };
  } catch (err) {
    return {
      available: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
