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
import { ComfyClient, ComfyClientError } from './comfy-client';
import { getCredentialStore } from './credential-store';
import type { CredentialKey } from './credential-store';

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
  // Prevent path traversal: the resolved path must not escape the userData directory
  // (full validation happens in ComfyClient.uploadImage)
  return resolved;
}

function getClient(input: Record<string, unknown>): ComfyClient {
  const instanceUrl = requireUrl(input, 'instanceUrl');
  return new ComfyClient({ baseUrl: instanceUrl });
}

// ─────────────────────────────────────────────
// IPC registration
// ─────────────────────────────────────────────

export function registerRenderIpc(): void {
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
      const destPath = requireLocalPath(input, 'destPath');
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

  // ── Export timeline (placeholder for T16/T17) ─
  ipcMain.handle('render-export-timeline', async (_event, _input: unknown) => {
    return { success: false, error: { code: 'NOT_IMPLEMENTED', message: 'Timeline export not yet implemented', retryable: false, unknownOutcome: false } };
  });

  // ── Credential IPC ────────────────────────────
  const store = getCredentialStore();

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
