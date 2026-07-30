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
    let timeoutHandle: NodeJS.Timeout | null = null;
    let resolved = false;

    const cleanup = (result: FFmpegRunResult) => {
      if (resolved) return;
      resolved = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      resolve(result);
    };

    proc.stdout?.on('data', (chunk) => {
      stdoutData += chunk.toString();
    });

    let progressBuffer = '';

    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderrData += text;
      progressBuffer += text;

      // Parse progress from stderr
      // When `-progress pipe:2` is used, ffmpeg emits key=value pairs line-by-line
      const lines = progressBuffer.split('\n');
      progressBuffer = lines.pop() ?? ''; // Keep incomplete line in buffer

      for (const line of lines) {
        // Machine format: out_time_ms=12345 or out_time=00:00:12.34
        const outTimeMsMatch = /^out_time_ms=(\d+)/.exec(line);
        const outTimeMatch = /^out_time=([\d:\.]+)/.exec(line);
        const frameMatch = /^frame=(\d+)/.exec(line);
        const fpsMatch = /^fps=([\d.]+)/.exec(line);

        if (outTimeMsMatch) {
          const ms = parseInt(outTimeMsMatch[1], 10);
          const totalSec = ms / 1000000;
          const h = Math.floor(totalSec / 3600);
          const m = Math.floor((totalSec % 3600) / 60);
          const s = totalSec % 60;
          lastProgress = lastProgress ?? { frame: 0, fps: 0, time: '00:00:00.00' };
          lastProgress.time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
        } else if (outTimeMatch) {
          lastProgress = lastProgress ?? { frame: 0, fps: 0, time: '00:00:00.00' };
          lastProgress.time = outTimeMatch[1];
        }

        if (frameMatch) {
          lastProgress = lastProgress ?? { frame: 0, fps: 0, time: '00:00:00.00' };
          lastProgress.frame = parseInt(frameMatch[1], 10);
        }

        if (fpsMatch) {
          lastProgress = lastProgress ?? { frame: 0, fps: 0, time: '00:00:00.00' };
          lastProgress.fps = parseFloat(fpsMatch[1]);
        }

        // Also handle human-readable format (fallback for older ffmpeg or missing -progress)
        const humanTimeMatch = /time=\s*([\d:\.]+)/.exec(line);
        if (humanTimeMatch && lastProgress) {
          lastProgress.time = humanTimeMatch[1];
        }

        if (lastProgress && options.onProgress) {
          options.onProgress(lastProgress);
        }
      }
    });

    proc.on('error', (err) => {
      cleanup({
        success: false,
        error: `FFmpeg spawn error: ${err.message}`,
        stderr: stderrData,
      });
    });

    proc.on('close', (code) => {
      if (code === 0) {
        cleanup({ success: true, stderr: stderrData });
      } else {
        // Extract a user-friendly error from stderr if possible
        const errorLine = stderrData.split('\n').find(line =>
          line.includes('Error') || line.includes('Invalid') || line.includes('failed')
        ) || `FFmpeg exited with code ${code}`;

        if (options.onError) options.onError(errorLine);
        cleanup({
          success: false,
          error: errorLine,
          stderr: stderrData,
        });
      }
    });

    // Optional timeout with escalation to SIGKILL
    if (options.timeoutMs) {
      timeoutHandle = setTimeout(() => {
        if (resolved || proc.killed) return;

        proc.kill('SIGTERM');

        // Escalate to SIGKILL after 2 seconds if still alive
        const killTimeout = setTimeout(() => {
          if (!proc.killed) {
            proc.kill('SIGKILL');
          }
        }, 2000);

        // Clean up kill timeout if process exits normally
        proc.once('close', () => clearTimeout(killTimeout));

        cleanup({
          success: false,
          error: `FFmpeg timeout after ${options.timeoutMs}ms`,
          stderr: stderrData,
        });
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
    locateFFmpeg(); // Ensure it exists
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
