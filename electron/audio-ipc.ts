// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Audio IPC Handlers — T13
 * Handles audio file import: validate, copy to project media directory,
 * return an asset descriptor. Duration is supplied by the renderer
 * (read via HTMLAudioElement) and stored as-is.
 */

import { ipcMain, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { getStorageBasePath, isSubdirectory } from './main';

const ALLOWED_AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'aac', 'm4a', 'flac', 'opus']);

function serializeError(err: unknown): { code: string; message: string } {
  return {
    code: err instanceof Error && 'code' in err ? String((err as NodeJS.ErrnoException).code) : 'UNKNOWN_ERROR',
    message: err instanceof Error ? err.message : String(err),
  };
}

function validateAudioPath(localPath: string): string {
  const resolved = path.resolve(localPath);
  const allowed = path.resolve(getStorageBasePath());
  // Also allow paths that point to the user's home dir when importing — we only
  // validate the destination, not the source. Just ensure the source looks sane.
  if (!fs.existsSync(resolved)) {
    throw new Error(`Audio file not found: ${resolved}`);
  }
  const ext = (resolved.split('.').pop() ?? '').toLowerCase();
  if (!ALLOWED_AUDIO_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported audio extension: .${ext}`);
  }
  return resolved;
}

export function registerAudioIpc(): void {
  // ── Open file dialog to pick an audio file ───────────────────────────────
  ipcMain.handle('audio-open-dialog', async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: '选择音频文件',
        filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'aac', 'm4a', 'flac', 'opus'] }],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, data: null };
      }
      return { success: true, data: { filePath: result.filePaths[0] } };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Import (copy) an audio file into project media storage ───────────────
  ipcMain.handle('audio-import-file', async (
    _event,
    input: Record<string, unknown>,
  ) => {
    try {
      const localPath = typeof input.localPath === 'string' ? input.localPath : '';
      const projectId = typeof input.projectId === 'string' ? input.projectId : '';
      if (!localPath || !projectId) {
        throw new Error('localPath and projectId are required');
      }
      if (projectId.includes('..') || projectId.includes('/') || projectId.includes('\\')) {
        throw new Error('Invalid projectId');
      }

      const srcPath = validateAudioPath(localPath);
      const ext = (srcPath.split('.').pop() ?? '').toLowerCase();
      const destDir = path.join(getStorageBasePath(), 'media', projectId, 'audio');
      fs.mkdirSync(destDir, { recursive: true });

      const rand = crypto.randomBytes(6).toString('hex');
      const destFilename = `${Date.now()}-${rand}.${ext}`;
      const destPath = path.join(destDir, destFilename);

      // Guard against path traversal even after join
      if (!isSubdirectory(path.resolve(getStorageBasePath()), destPath)) {
        throw new Error('Computed destination path escapes storage root');
      }

      // If the source file is already inside the storage root, skip copying
      const srcInStorage = isSubdirectory(path.resolve(getStorageBasePath()), srcPath);
      if (!srcInStorage) {
        fs.copyFileSync(srcPath, destPath);
      }

      const finalPath = srcInStorage ? srcPath : destPath;
      const { size } = fs.statSync(finalPath);

      return {
        success: true,
        data: {
          localPath: finalPath,
          filename: path.basename(finalPath),
          sizeBytes: size,
          ext,
        },
      };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });

  // ── Validate that a previously-imported file is still present ────────────
  ipcMain.handle('audio-validate-file', async (_event, localPath: string) => {
    try {
      if (typeof localPath !== 'string') throw new Error('localPath must be a string');
      const resolved = path.resolve(localPath);
      const exists = fs.existsSync(resolved);
      return { success: true, data: { exists, resolvedPath: resolved } };
    } catch (err) {
      return { success: false, error: serializeError(err) };
    }
  });
}
