// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/** Normalize persisted local media URLs for Chromium media elements. */
export function normalizeMediaUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const url = rawUrl.trim();
  if (!url) return null;
  // Older records used local-video://, while Electron serves both image and
  // video files through the MIME-aware local-image:// protocol.
  if (url.toLowerCase().startsWith('local-video://')) {
    return `local-image://${url.slice('local-video://'.length)}`;
  }
  return url;
}
