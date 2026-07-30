// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Audio service — T13
 * Imports audio into the project, reads duration in the renderer via
 * HTMLAudioElement (avoids Object URL persistence), and archives the file
 * through the Main-process IPC.
 */

import { nanoid } from 'nanoid';
import type { AudioTrack } from '@/lib/render/types';
import type { AssetRecord } from '@/lib/render/types';
import { createAssetRecord } from '@/lib/render/asset-resolver';
import { useTimelineProjectStore } from '@/stores/timeline-project-store';

interface AudioImportResult {
  track: AudioTrack;
  asset: AssetRecord;
}

/**
 * Read the duration of a File using HTMLAudioElement.
 * Returns 0 on failure; never throws.
 */
async function readDurationMs(file: File): Promise<number> {
  return new Promise<number>((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const cleanup = () => URL.revokeObjectURL(url);

    audio.addEventListener('loadedmetadata', () => {
      const ms = isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0;
      cleanup();
      resolve(ms);
    }, { once: true });

    audio.addEventListener('error', () => {
      cleanup();
      resolve(0);
    }, { once: true });

    audio.src = url;
    audio.load();
  });
}

function requireAudioAPI(): NonNullable<Window['audioAPI']> {
  if (typeof window === 'undefined' || !window.audioAPI) {
    throw new Error('audioAPI is not available — must run in Electron Renderer');
  }
  return window.audioAPI;
}

/**
 * Import an audio file for the given project.
 *
 * Steps:
 *  1. Open a file-picker dialog (if no File is provided).
 *  2. Read duration via HTMLAudioElement.
 *  3. Copy the file to project media via IPC.
 *  4. Create an AssetRecord and an AudioTrack.
 *  5. Store the track in the timeline store.
 *
 * @returns The created track + asset, or null if the user cancelled.
 */
export async function importAudioFile(
  projectId: string,
  file?: File,
): Promise<AudioImportResult | null> {
  const api = requireAudioAPI();

  // If no file is given, prompt via the native dialog
  const targetFile = file ?? null;
  let nativePath: string | null = null;

  if (!targetFile) {
    const dialogResult = await api.openDialog();
    if (!dialogResult.success || !dialogResult.data) return null;
    nativePath = dialogResult.data.filePath;
  }

  // In Electron, File objects have a `.path` property
  const localPath: string = targetFile
    ? (targetFile as File & { path?: string }).path ?? ''
    : (nativePath ?? '');

  if (!localPath) throw new Error('Could not determine local path for audio file');

  // Read duration in the renderer (never persisted as Object URL)
  const durationMs = targetFile ? await readDurationMs(targetFile) : 0;

  // Archive the file in the project's media directory
  const importResult = await api.importFile({ localPath, projectId });
  if (!importResult.success || !importResult.data) {
    throw new Error(importResult.error?.message ?? 'Audio import failed');
  }

  const { localPath: archivedPath, filename } = importResult.data;

  const assetId = nanoid();
  const asset = createAssetRecord({
    id: assetId,
    projectId,
    kind: 'audio',
    role: 'audio_track',
    name: filename,
    uri: archivedPath,
  });

  const track: AudioTrack = {
    id: nanoid(),
    projectId,
    assetId,
    localUri: archivedPath,
    durationMs,
  };

  // Write into the timeline store
  useTimelineProjectStore.getState().setAudioTrack(track);

  return { track, asset };
}

/**
 * Validate that the audio file for a given track still exists on disk.
 * Returns false when the asset file is missing (e.g. external drive disconnected).
 */
export async function validateAudioFile(localPath: string): Promise<boolean> {
  const api = requireAudioAPI();
  const result = await api.validateFile(localPath);
  return result.success && (result.data?.exists ?? false);
}
