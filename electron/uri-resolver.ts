// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * URI Resolver — T17
 * Resolves local-image://, local-video://, and file:// URIs to absolute file paths.
 */

import * as path from 'path';
import * as fs from 'fs';
import { getStorageBasePath } from './main';

/**
 * Resolves a local URI to an absolute file path.
 * Supports: local-image://, local-video://, file://, and absolute paths.
 * Returns null if the URI format is unrecognized or the file doesn't exist.
 */
export function resolveLocalUri(uri: string): string | null {
  if (!uri) return null;

  let resolvedPath: string | null = null;

  // Handle local-image:// protocol
  const imageMatch = uri.match(/^local-image:\/\/(.+)$/);
  if (imageMatch) {
    const [, rest] = imageMatch;
    // Format: local-image://category/filename or local-image://projectId/category/filename
    const parts = rest.split('/');
    if (parts.length >= 2) {
      resolvedPath = path.join(getStorageBasePath(), 'media', ...parts.map(decodeURIComponent));
    }
  }

  // Handle local-video:// protocol
  const videoMatch = uri.match(/^local-video:\/\/(.+)$/);
  if (videoMatch) {
    const [, rest] = videoMatch;
    const parts = rest.split('/');
    if (parts.length >= 2) {
      resolvedPath = path.join(getStorageBasePath(), 'media', ...parts.map(decodeURIComponent));
    }
  }

  // Handle file:// protocol
  if (!resolvedPath && uri.startsWith('file://')) {
    resolvedPath = uri.replace('file://', '');
  }

  // Treat as absolute path if nothing else matched
  if (!resolvedPath) {
    resolvedPath = uri;
  }

  // Resolve and check existence
  resolvedPath = path.resolve(resolvedPath);
  if (!fs.existsSync(resolvedPath)) {
    return null;
  }

  return resolvedPath;
}
