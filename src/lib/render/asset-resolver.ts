// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Asset resolver — T02
 * Parses various URI forms into a canonical form and creates AssetRecords.
 * No network I/O — callers are responsible for uploading/downloading.
 */

import type { AssetRecord, AssetKind, AssetRole } from './types';

// ─────────────────────────────────────────────
// URI classification
// ─────────────────────────────────────────────

export type UriKind =
  | 'local-image'    // local-image://...
  | 'local-video'    // local-video://...
  | 'local-file'     // absolute path or file://
  | 'remote'         // http(s)://
  | 'data-url'       // data:...
  | 'empty'          // empty or whitespace
  | 'unknown';

export function classifyUri(uri: string | null | undefined): UriKind {
  if (!uri || !uri.trim()) return 'empty';
  const trimmed = uri.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('local-image://')) return 'local-image';
  if (lower.startsWith('local-video://')) return 'local-video';
  if (lower.startsWith('file://')) return 'local-file';
  if (trimmed.startsWith('/') || /^[A-Za-z]:\\/.test(trimmed)) return 'local-file';
  if (lower.startsWith('http://') || lower.startsWith('https://')) return 'remote';
  if (lower.startsWith('data:')) return 'data-url';
  return 'unknown';
}

/**
 * Returns a stable, canonical localUri for a given raw URI.
 * - local-image:// → returned as-is
 * - absolute path → converted to local-image://
 * - file:// → converted to local-image://
 * - remote / data URL → not a local URI; caller handles separately
 */
export function toLocalUri(uri: string): string | undefined {
  const kind = classifyUri(uri);
  if (kind === 'local-image' || kind === 'local-video') return uri;
  if (kind === 'local-file') {
    const path = uri.startsWith('file://') ? decodeURIComponent(uri.slice(7)) : uri;
    // Prevent directory traversal
    if (path.includes('..')) return undefined;
    return `local-image://${path}`;
  }
  return undefined;
}

// ─────────────────────────────────────────────
// AssetRecord factory
// ─────────────────────────────────────────────

export interface CreateAssetOptions {
  id: string;
  projectId: string;
  kind: AssetKind;
  role: AssetRole;
  name: string;
  uri: string | null | undefined;
  mimeType?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  sourceJobId?: string;
  sourceOutputName?: string;
  hash?: string;
}

/**
 * Creates an AssetRecord from a raw URI.
 * Does not perform any I/O — the caller must ensure the asset is actually
 * accessible before setting status to 'available'.
 */
export function createAssetRecord(opts: CreateAssetOptions): AssetRecord {
  const now = Date.now();
  const uriKind = classifyUri(opts.uri);

  let localUri: string | undefined;
  let remoteUrl: string | undefined;
  let status: AssetRecord['status'] = 'available';

  switch (uriKind) {
    case 'local-image':
    case 'local-video':
    case 'local-file':
      localUri = opts.uri ? toLocalUri(opts.uri) : undefined;
      if (!localUri) status = 'missing';
      break;
    case 'remote':
      remoteUrl = opts.uri ?? undefined;
      break;
    case 'data-url':
      // Data URLs must be written to disk before creating an AssetRecord.
      // Mark as missing until the caller persists it and updates localUri.
      status = 'missing';
      break;
    case 'empty':
    case 'unknown':
      status = 'missing';
      break;
  }

  return {
    id: opts.id,
    projectId: opts.projectId,
    kind: opts.kind,
    role: opts.role,
    name: opts.name,
    localUri,
    remoteUrl,
    mimeType: opts.mimeType,
    width: opts.width,
    height: opts.height,
    durationMs: opts.durationMs,
    sourceJobId: opts.sourceJobId,
    sourceOutputName: opts.sourceOutputName,
    hash: opts.hash,
    status,
    createdAt: now,
    updatedAt: now,
  };
}

// ─────────────────────────────────────────────
// Deduplication
// ─────────────────────────────────────────────

/**
 * Returns the canonical dedup key for a URI.
 * Two URIs with the same key refer to the same physical resource.
 */
export function assetDedupKey(uri: string): string {
  const kind = classifyUri(uri);
  if (kind === 'local-image') return uri.trim();
  if (kind === 'local-file') return toLocalUri(uri) ?? uri.trim();
  if (kind === 'remote') return uri.trim().toLowerCase();
  // data URLs are content-addressed; caller should hash them externally
  return uri.slice(0, 64);
}

/**
 * Given a list of existing assets, finds one whose localUri or remoteUrl
 * matches the given URI (dedup check before creating a new record).
 */
export function findExistingAsset(
  assets: AssetRecord[],
  uri: string,
): AssetRecord | undefined {
  const key = assetDedupKey(uri);
  return assets.find((a) => {
    if (a.localUri && assetDedupKey(a.localUri) === key) return true;
    if (a.remoteUrl && assetDedupKey(a.remoteUrl) === key) return true;
    return false;
  });
}
