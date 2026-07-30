// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * URI Resolver — T17
 * Resolves local-image://, local-video://, and file:// URIs to absolute file paths.
 * All resolved paths are validated against the storage root to prevent path traversal.
 */

import * as path from 'path';
import * as fs from 'fs';
import { getStorageBasePath, isSubdirectory } from './main';

/**
 * Resolves a local URI to an absolute file path within the storage root.
 * Supports: local-image://, local-video://, file://, and storage-root-relative absolute paths.
 *
 * Returns null if:
 * - The URI format is unrecognized
 * - The resolved path escapes the storage root (path traversal)
 * - The file does not exist
 */
export function resolveLocalUri(uri: string): string | null {
  if (!uri) return null;

  const storageRoot = path.resolve(getStorageBasePath());
  let candidate: string | null = null;

  // Handle local-image:// protocol
  const imageMatch = /^local-image:\/\/(.+)$/.exec(uri);
  if (imageMatch) {
    const parts = imageMatch[1].split('/').map(decodeURIComponent);
    // Each path component must not contain traversal sequences
    if (parts.some((p) => p.includes('..') || p === '')) return null;
    candidate = path.join(storageRoot, 'media', ...parts);
  }

  // Handle local-video:// protocol
  if (!candidate) {
    const videoMatch = /^local-video:\/\/(.+)$/.exec(uri);
    if (videoMatch) {
      const parts = videoMatch[1].split('/').map(decodeURIComponent);
      if (parts.some((p) => p.includes('..') || p === '')) return null;
      candidate = path.join(storageRoot, 'media', ...parts);
    }
  }

  // Handle file:// protocol (must still be under storage root)
  if (!candidate && uri.startsWith('file://')) {
    candidate = decodeURIComponent(uri.slice('file://'.length));
  }

  // Absolute paths are accepted only if they are under the storage root
  if (!candidate) {
    if (path.isAbsolute(uri)) {
      candidate = uri;
    } else {
      // Relative paths are not accepted
      return null;
    }
  }

  // Resolve symlinks / .. components and enforce storage-root boundary
  let realResolved: string;
  let realStorageRoot: string;
  try {
    // realpathSync dereferences all symlinks; requires the path to exist
    if (!fs.existsSync(candidate)) return null;
    realResolved = fs.realpathSync(candidate);
    realStorageRoot = fs.realpathSync(storageRoot);
  } catch {
    return null;
  }

  // Enforce storage-root containment on dereferenced paths
  if (realResolved !== realStorageRoot && !isSubdirectory(realStorageRoot, realResolved)) {
    return null;
  }

  return realResolved;
}
