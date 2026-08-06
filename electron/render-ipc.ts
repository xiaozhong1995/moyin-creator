// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Render IPC Handlers — T05
 * Registers all render-related IPC handlers.
 * Import and call registerRenderIpc(ipcMain) from electron/main.ts.
 */

import { ipcMain } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { ComfyClient, ComfyClientError } from './comfy-client';
import { getCredentialStore } from './credential-store';
import type { CredentialKey } from './credential-store';
import { XgcClient, XgcClientError } from './xgc-client';
import type { XgcAction, XgcDeployInput } from './xgc-client';
import { getStorageBasePath, isSubdirectory } from './main';

const ALLOWED_OUTPUT_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'gif', 'png', 'jpg', 'jpeg', 'webp']);
const ALLOWED_WORKFLOW_FILES = new Set([
  'minimax-h3-production-t2v-i2v.json',
  'minimax-h3-production-t2v-i2v-binding.json',
  'minimax-h3-production-reference-t2v-upscale-canvas.json',
  'minimax-h3-production-reference-t2v-upscale-dynamic-binding.json',
  'ltx23-two-step.json',
  'ltx23-two-step-binding.json',
  'comfy-image-text-to-image.json',
  'comfy-image-text-to-image-binding.json',
  'comfy-image-reference.json',
  'comfy-image-reference-binding.json',
]);

// ─────────────────────────────────────────────
// Error serialization
// ─────────────────────────────────────────────

interface SerializedRenderError {
  code: string;
  message: string;
  retryable: boolean;
  unknownOutcome: boolean;
  httpStatus?: number;
}

function serializeError(err: unknown): SerializedRenderError {
  if (err instanceof ComfyClientError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      unknownOutcome: err.unknownOutcome,
      httpStatus: err.httpStatus,
    };
  }
  if (err instanceof XgcClientError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      unknownOutcome: err.unknownOutcome,
      httpStatus: err.httpStatus,
    };
  }
  return {
    code: 'UNKNOWN_ERROR',
    message: err instanceof Error ? err.message : String(err),
    retryable: false,
    unknownOutcome: false,
  };
}

// ─────────────────────────────────────────────
// Input validation helpers
// ─────────────────────────────────────────────

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new ComfyClientError('VALIDATION_ERROR', `Missing required field: ${key}`, false, false);
  }
  return val.trim();
}

function requireUrl(obj: Record<string, unknown>, key: string): string {
  const val = requireString(obj, key);
  try {
    const url = new URL(val);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error();
    return val;
  } catch {
    throw new ComfyClientError('VALIDATION_ERROR', `Invalid URL for field: ${key}`, false, false);
  }
}

function requireLocalPath(obj: Record<string, unknown>, key: string): string {
  const val = requireString(obj, key);
  const resolved = path.resolve(val);
  const allowedRoot = path.resolve(getStorageBasePath());
  if (resolved !== allowedRoot && !isSubdirectory(allowedRoot, resolved)) {
    throw new ComfyClientError(
      'VALIDATION_ERROR',
      `Path escapes allowed storage root for field: ${key}`,
      false,
      false,
    );
  }
  return resolved;
}

function requireSafePathSegment(obj: Record<string, unknown>, key: string): string {
  const val = requireString(obj, key);
  if (val.includes('..') || val.includes('/') || val.includes('\\')) {
    throw new ComfyClientError('VALIDATION_ERROR', `Invalid path segment for field: ${key}`, false, false);
  }
  return val;
}

function requireAllowedExtension(obj: Record<string, unknown>, key: string): string {
  const val = requireString(obj, key).toLowerCase().replace(/^\./, '');
  if (!ALLOWED_OUTPUT_EXTENSIONS.has(val)) {
    throw new ComfyClientError('VALIDATION_ERROR', `Extension not allowed for field: ${key}`, false, false);
  }
  return val;
}

function getClient(input: Record<string, unknown>): ComfyClient {
  const instanceUrl = requireUrl(input, 'instanceUrl');
  return new ComfyClient({ baseUrl: instanceUrl });
}

// ─────────────────────────────────────────────
// IPC registration
// ─────────────────────────────────────────────

export function registerRenderIpc(): void {
  ipcMain.handle('render-read-builtin-workflow', async (_event, input: Record<string, unknown>) => {
    try {
      const filename = requireString(input, 'filename');
      if (!ALLOWED_WORKFLOW_FILES.has(filename)) {
        throw new ComfyClientError('VALIDATION_ERROR', 'Unknown builtin workflow file', false, false);
      }
      const publicRoot = process.env.VITE_PUBLIC;
      if (!publicRoot) throw new ComfyClientError('VALIDATION_ERROR', 'Builtin workflow directory is unavailable', false, false);
      const workflowDir = path.resolve(publicRoot, 'workflows');
      const filePath = path.resolve(workflowDir, filename);
      if (path.dirname(filePath) !== workflowDir) {
        throw new ComfyClientError('VALIDATION_ERROR', 'Invalid builtin workflow path', false, false);
      }
      const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8')) as Record<string, unknown>;
      return { success: true, data: parsed };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });
  // ── ComfyUI health ───────────────────────────
  ipcMain.handle('render-comfy-health', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      return { success: true, data: await client.checkHealth() };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Upload image ─────────────────────────────
  ipcMain.handle('render-comfy-upload-image', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      const localPath = requireLocalPath(input, 'localPath');
      return { success: true, data: await client.uploadImage(localPath) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Submit workflow ───────────────────────────
  ipcMain.handle('render-comfy-submit-workflow', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      const workflowJson = input.workflowJson as Record<string, unknown> | undefined;
      if (!workflowJson || typeof workflowJson !== 'object') {
        throw new ComfyClientError('VALIDATION_ERROR', 'workflowJson is required', false, false);
      }
      return { success: true, data: await client.submitWorkflow(workflowJson) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Get task status ───────────────────────────
  ipcMain.handle('render-comfy-get-task-status', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      const promptId = requireString(input, 'promptId');
      return { success: true, data: await client.getTaskStatus(promptId) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Download output ───────────────────────────
  ipcMain.handle('render-comfy-download-output', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      const viewUrl = requireString(input, 'viewUrl');
      const projectId = requireSafePathSegment(input, 'projectId');
      const jobId = requireSafePathSegment(input, 'jobId');
      const ext = requireAllowedExtension(input, 'ext');

      const destDir = path.join(getStorageBasePath(), 'media', projectId);
      fs.mkdirSync(destDir, { recursive: true });
      const destFilename = `${jobId}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
      const destPath = path.join(destDir, destFilename);

      return { success: true, data: await client.downloadOutput(viewUrl, destPath) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Cancel task ───────────────────────────────
  ipcMain.handle('render-cancel-task', async (_event, input: Record<string, unknown>) => {
    try {
      const client = getClient(input);
      const promptId = requireString(input, 'promptId');
      await client.cancelTask(promptId);
      return { success: true };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Export timeline (T16) ────────────────────
  ipcMain.handle('render-export-timeline', async (_event, input: Record<string, unknown>) => {
    try {
      const { runFFmpeg } = await import('./ffmpeg-runner');
      const { buildExportCommand, validateSegmentPaths } = await import('../src/lib/export/ffmpeg-command-builder');

      // Validate top-level shape
      if (!input.segments || !Array.isArray(input.segments)) {
        throw new Error('segments array is required');
      }
      if ((input.segments as unknown[]).length === 0) {
        throw new Error('segments array must not be empty');
      }
      if (typeof input.outputPath !== 'string') {
        throw new Error('outputPath is required');
      }
      if (typeof input.assetPathMap !== 'object' || !input.assetPathMap) {
        throw new Error('assetPathMap is required');
      }

      interface SegmentInput {
        id: string;
        assetId: string;
        startMs: number;
        endMs: number;
        transition?: string;
        shotId: string;
        locked: boolean;
        localUri?: string;
      }

      interface AudioTrackInput {
        id: string;
        projectId: string;
        assetId: string;
        localUri?: string;
        durationMs: number;
      }

      const rawSegments = input.segments as SegmentInput[];

      // Validate audio track shape if present
      let audioTrack: AudioTrackInput | undefined;
      if (input.audioTrack != null) {
        if (typeof input.audioTrack !== 'object' || Array.isArray(input.audioTrack)) {
          throw new Error('audioTrack must be an object');
        }
        const at = input.audioTrack as Record<string, unknown>;
        if (typeof at.assetId !== 'string' || !at.assetId) {
          throw new Error('audioTrack.assetId is required');
        }
        if (typeof at.durationMs !== 'number' || !Number.isFinite(at.durationMs) || at.durationMs < 0) {
          throw new Error('audioTrack.durationMs must be a finite non-negative number');
        }
        audioTrack = input.audioTrack as AudioTrackInput;
      }

      // Validate each segment shape
      for (let i = 0; i < rawSegments.length; i++) {
        const seg = rawSegments[i];
        if (!seg || typeof seg !== 'object') {
          throw new Error(`Segment ${i}: not an object`);
        }
        if (typeof seg.id !== 'string' || !seg.id) {
          throw new Error(`Segment ${i}: missing id`);
        }
        if (typeof seg.assetId !== 'string' || !seg.assetId) {
          throw new Error(`Segment ${i}: missing assetId`);
        }
        if (typeof seg.startMs !== 'number' || !Number.isFinite(seg.startMs) || seg.startMs < 0) {
          throw new Error(`Segment ${i}: startMs must be a finite non-negative number`);
        }
        if (typeof seg.endMs !== 'number' || !Number.isFinite(seg.endMs) || seg.endMs <= seg.startMs) {
          throw new Error(`Segment ${i}: endMs must be finite and greater than startMs`);
        }
        if (seg.transition !== undefined && typeof seg.transition !== 'string') {
          throw new Error(`Segment ${i}: transition must be a string if present`);
        }
      }

      // Narrow to typed segments after validation
      type ValidatedSegment = Omit<SegmentInput, 'transition'> & { transition?: import('../src/lib/render/types').TimelineTransition };
      const segments = rawSegments as ValidatedSegment[];

      // Validate dimensions and fps (finite positive)
      const width = typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0 ? input.width : 1920;
      const height = typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0 ? input.height : 1080;
      const fps = typeof input.fps === 'number' && Number.isFinite(input.fps) && input.fps > 0 ? input.fps : 30;

      // The user-selected output path may be anywhere on disk.
      // Render to a temporary file inside the storage root, then copy to the user destination.
      const userOutputPath = input.outputPath as string;
      const ext = (userOutputPath.split('.').pop() ?? '').toLowerCase();
      if (!['mp4', 'mov', 'avi', 'mkv'].includes(ext)) {
        throw new Error(`Invalid output extension: .${ext}. Must be .mp4, .mov, .avi, or .mkv`);
      }

      const tmpDir = path.join(getStorageBasePath(), 'tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpOutput = path.join(tmpDir, `export-${crypto.randomBytes(8).toString('hex')}.${ext}`);

      // Convert assetPathMap and validate all paths against storage root
      const assetPathMap = new Map<string, string>();
      const allowedRoot = fs.realpathSync(path.resolve(getStorageBasePath()));
      for (const [assetId, assetPath] of Object.entries(input.assetPathMap as Record<string, string>)) {
        if (typeof assetPath !== 'string') {
          throw new ComfyClientError('VALIDATION_ERROR', `Invalid asset path for ${assetId}`, false, false);
        }
        const lexical = path.resolve(assetPath);
        if (!fs.existsSync(lexical)) {
          throw new ComfyClientError('VALIDATION_ERROR', `Asset file not found: ${assetId} at ${assetPath}`, false, false);
        }
        let realPath: string;
        try {
          realPath = fs.realpathSync(lexical);
        } catch {
          throw new ComfyClientError('VALIDATION_ERROR', `Cannot resolve real path for asset: ${assetId}`, false, false);
        }
        if (realPath !== allowedRoot && !isSubdirectory(allowedRoot, realPath)) {
          throw new ComfyClientError('VALIDATION_ERROR', `Asset path escapes storage root: ${assetId}`, false, false);
        }
        assetPathMap.set(assetId, realPath);
      }

      validateSegmentPaths(segments, assetPathMap);

      // Validate audio track asset if present
      if (audioTrack) {
        if (!assetPathMap.has(audioTrack.assetId)) {
          throw new Error(`Audio track references missing asset: ${audioTrack.assetId}`);
        }
      }

      const args = buildExportCommand({
        segments,
        audioTrack,
        outputPath: tmpOutput,
        width,
        height,
        fps,
        assetPathMap,
      });

      const result = await runFFmpeg({
        args,
        onProgress: (progress) => {
          console.log(`[ffmpeg] frame=${progress.frame} fps=${progress.fps} time=${progress.time}`);
        },
        timeoutMs: 600000, // 10 minutes
      });

      if (!result.success) {
        fs.rmSync(tmpOutput, { force: true });
        return { success: false, error: { code: 'FFMPEG_FAILED', message: result.error ?? 'Export failed', retryable: false, unknownOutcome: false } };
      }

      // Copy from tmp to user-selected destination (no storage-root restriction on output)
      try {
        fs.mkdirSync(path.dirname(userOutputPath), { recursive: true });
        fs.copyFileSync(tmpOutput, userOutputPath);
      } finally {
        fs.rmSync(tmpOutput, { force: true });
      }

      return { success: true, data: { outputPath: userOutputPath } };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Resolve local URI (T17) ───────────────────
  ipcMain.handle('render-resolve-local-uri', async (_event, uri: string) => {
    try {
      const { resolveLocalUri } = await import('./uri-resolver');
      const resolved = resolveLocalUri(uri);
      if (!resolved) {
        return { success: false, error: { code: 'URI_RESOLVE_FAILED', message: `Cannot resolve URI: ${uri}`, retryable: false, unknownOutcome: false } };
      }
      return { success: true, data: resolved };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Credential IPC ────────────────────────────
  const store = getCredentialStore();
  const xgcClient = new XgcClient(() => store.load('xgc:token'));

  // ── XGC workstation management ─────────────────
  ipcMain.handle('xgc-connect', async (_event, token: unknown) => {
    try {
      if (typeof token !== 'string') throw new XgcClientError('VALIDATION_FAILED', '访问令牌不能为空');
      const account = await new XgcClient(async () => token).connect(token);
      await store.save('xgc:token', token);
      return { success: true, data: account };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-disconnect', async () => {
    try {
      await store.delete('xgc:token');
      return { success: true };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-account', async () => {
    try {
      const token = await store.load('xgc:token');
      if (!token) throw new XgcClientError('PROVIDER_AUTH_FAILED', '请先连接仙宫云账户');
      const account = await new XgcClient(async () => token).connect(token);
      return { success: true, data: account };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-list-instances', async () => {
    try {
      return { success: true, data: await xgcClient.listInstances() };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-deploy', async (_event, input: unknown) => {
    try {
      if (!input || typeof input !== 'object') throw new XgcClientError('VALIDATION_FAILED', '部署参数无效');
      return { success: true, data: await xgcClient.deploy(input as XgcDeployInput) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-instance-action', async (_event, input: unknown) => {
    try {
      if (!input || typeof input !== 'object') throw new XgcClientError('VALIDATION_FAILED', '实例操作参数无效');
      const value = input as { id?: unknown; action?: unknown; gpuModel?: unknown; gpuCount?: unknown };
      if (typeof value.id !== 'string' || typeof value.action !== 'string') {
        throw new XgcClientError('VALIDATION_FAILED', '缺少实例 ID 或操作类型');
      }
      return {
        success: true,
        data: await xgcClient.action(value.id, value.action as XgcAction, {
          gpuModel: typeof value.gpuModel === 'string' ? value.gpuModel : undefined,
          gpuCount: typeof value.gpuCount === 'number' ? value.gpuCount : undefined,
        }),
      };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('xgc-check-comfy', async (_event, instanceId: unknown) => {
    try {
      if (typeof instanceId !== 'string') throw new XgcClientError('VALIDATION_FAILED', '缺少实例 ID');
      return { success: true, data: await xgcClient.checkComfy(instanceId) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('credential-status', async (_event, key: string) => {
    try {
      return { success: true, data: await store.status(key as CredentialKey) };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('credential-save', async (_event, key: string, value: string) => {
    try {
      if (typeof key !== 'string' || typeof value !== 'string') {
        throw new Error('Invalid credential arguments');
      }
      await store.save(key as CredentialKey, value);
      return { success: true };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  ipcMain.handle('credential-delete', async (_event, key: string) => {
    try {
      await store.delete(key as CredentialKey);
      return { success: true };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });
}
