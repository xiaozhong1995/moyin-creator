#!/usr/bin/env node
// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Migration script — T19
 * Backfills `localUri` on TimelineSegment entries that are missing it.
 *
 * Background:
 *   TimelineSegment gained a `localUri` field so export no longer needs a
 *   separate AssetRecord lookup. Existing timelines built before this change
 *   have `assetId` set but `localUri` undefined, causing export to fail.
 *   This script reads each project's director-store and timeline-project-store,
 *   matches segments by shotId → sceneId, and writes back the missing localUri.
 *
 * Storage layout — two persist formats are supported:
 *
 *   New (current, per-project):
 *     { state: { activeProjectId, projectData: { splitScenes, ... }, config }, version }
 *
 *   Legacy (monolithic):
 *     { state: { projects: { [projectId]: { splitScenes, ... } } }, version }
 *
 *   Files live at:
 *     <userData>/projects/_p/<projectId>/director-store.json
 *     <userData>/projects/_p/<projectId>/timeline-project.json
 *
 * Usage:
 *   node scripts/migrate-render-schema.mjs [--data-dir <path>] [--dry-run] [--project <id>]
 *
 *   --data-dir  Explicit path to the "projects" directory.
 *               Defaults to platform userData location if not given.
 *   --dry-run   Print what would change; write nothing.
 *   --project   Only process one project ID.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── CLI argument parsing ───────────────────────────────────────────────────
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const filterProjectId = (() => {
  const i = argv.indexOf('--project');
  return i >= 0 ? argv[i + 1] ?? null : null;
})();
const dataDir = (() => {
  const i = argv.indexOf('--data-dir');
  if (i >= 0 && argv[i + 1]) return path.resolve(argv[i + 1]);

  // Auto-detect platform userData "projects" directory
  const candidates = [
    path.join(os.homedir(), 'Library', 'Application Support', 'moyin-creator', 'projects'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'moyin-creator', 'projects'),
    path.join(os.homedir(), '.config', 'moyin-creator', 'projects'),
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (found) console.log(`[migrate] Auto-detected data dir: ${found}`);
  return found ?? null;
})();

if (!dataDir || !fs.existsSync(dataDir)) {
  console.error('[migrate] Error: projects data directory not found.');
  console.error('[migrate] Pass it with: --data-dir <path>');
  console.error('[migrate] Example: --data-dir ~/Library/Application\\ Support/moyin-creator/projects');
  process.exit(1);
}

console.log('[migrate] Starting migration...');
console.log(`[migrate] Mode     : ${dryRun ? 'DRY-RUN (no writes)' : 'LIVE'}`);
console.log(`[migrate] Data dir : ${dataDir}`);
if (filterProjectId) console.log(`[migrate] Project  : ${filterProjectId}`);

// ─── Stats ──────────────────────────────────────────────────────────────────
const stats = {
  projectsScanned: 0,
  projectsModified: 0,
  segmentsPatched: 0,
  /** @type {{ projectId: string; error: string }[]} */
  errors: [],
};

// ─── Helpers ────────────────────────────────────────────────────────────────
/** @param {string} filePath */
function readJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Atomic write: write to a temp file in the same directory, then rename.
 * @param {string} filePath
 * @param {unknown} data
 */
function writeJsonAtomic(filePath, data) {
  const tmp = filePath + '.migrating.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Validate a URI/path that came from scene.videoUrl before persisting it.
 *
 * Rules:
 *  - local-video:// and local-image://: each decoded path component must not
 *    contain ".." to prevent traversal when the URI is later resolved.
 *  - file:// and absolute paths: must not contain a ".." path component.
 *  - data: URLs and relative paths are rejected (cannot be backfilled).
 *
 * Returns the original value if safe, null otherwise.
 *
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
function safeVideoUri(raw) {
  if (typeof raw !== 'string' || !raw) return null;

  // data: URLs — cannot be persisted as localUri
  if (raw.startsWith('data:')) return null;

  // local-video:// or local-image://
  const localMatch = /^local-(?:video|image):\/\/(.+)$/.exec(raw);
  if (localMatch) {
    const parts = localMatch[1].split('/').map((p) => {
      try { return decodeURIComponent(p); } catch { return p; }
    });
    if (parts.some((p) => p === '..' || p.includes('\0'))) return null;
    return raw;
  }

  // file:// — decode and check for traversal components
  if (raw.startsWith('file://')) {
    const decoded = (() => {
      try { return decodeURIComponent(raw.slice('file://'.length)); } catch { return raw.slice('file://'.length); }
    })();
    if (hasTraversal(decoded)) return null;
    return raw;
  }

  // Absolute native path
  if (path.isAbsolute(raw)) {
    if (hasTraversal(raw)) return null;
    return raw;
  }

  // Relative paths — reject
  return null;
}

/**
 * Returns true if a native path string contains a ".." component.
 * @param {string} p
 */
function hasTraversal(p) {
  return p.split(/[\\/]/).some((seg) => seg === '..');
}

// ─── Scan _p/ ───────────────────────────────────────────────────────────────
const projectsRoot = path.join(dataDir, '_p');
if (!fs.existsSync(projectsRoot)) {
  console.log('[migrate] No _p/ directory found — nothing to migrate.');
  process.exit(0);
}

// Use withFileTypes so Dirent.isDirectory() returns true only for real
// directories (does NOT follow symlinks), preventing writes outside data-dir.
const projectIds = fs.readdirSync(projectsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

console.log(`[migrate] Found ${projectIds.length} project(s)`);

// ─── Per-project migration ───────────────────────────────────────────────────
for (const projectId of projectIds) {
  if (filterProjectId && projectId !== filterProjectId) continue;

  stats.projectsScanned++;
  const projectDir = path.join(projectsRoot, projectId);

  const directorRaw = readJson(path.join(projectDir, 'director-store.json'));
  const timelineRaw = readJson(path.join(projectDir, 'timeline-project.json'));

  if (!timelineRaw) {
    console.log(`[migrate]   [${projectId}] No timeline-project.json — skipping`);
    continue;
  }

  const timelineState = timelineRaw?.state ?? timelineRaw;
  const timeline = timelineState?.timeline;

  if (!timeline || !Array.isArray(timeline.segments) || timeline.segments.length === 0) {
    console.log(`[migrate]   [${projectId}] No timeline segments — skipping`);
    continue;
  }

  // Build shotId → scene map, handling both persist formats
  /** @type {Map<string, Record<string, unknown>>} */
  const shotIdToScene = new Map();
  const directorState = directorRaw?.state ?? directorRaw;

  if (directorState) {
    // ── New format: { activeProjectId, projectData: { splitScenes } } ──────
    const pid = directorState.activeProjectId;
    const projectData = directorState.projectData;
    if (pid != null && String(pid) === projectId && projectData && Array.isArray(projectData.splitScenes)) {
      for (const scene of projectData.splitScenes) {
        if (scene?.id != null) shotIdToScene.set(String(scene.id), scene);
      }
    }

    // ── Legacy format: { projects: { [projectId]: { splitScenes } } } ──────
    if (shotIdToScene.size === 0 && directorState.projects && typeof directorState.projects === 'object') {
      const legacyData = directorState.projects[projectId] ?? Object.values(directorState.projects)[0];
      if (legacyData && Array.isArray(legacyData.splitScenes)) {
        for (const scene of legacyData.splitScenes) {
          if (scene?.id != null) shotIdToScene.set(String(scene.id), scene);
        }
      }
    }
  }

  let patchCount = 0;

  for (const seg of timeline.segments) {
    if (seg.localUri) continue; // Already populated — idempotent

    const scene = shotIdToScene.get(String(seg.shotId));
    const uri = scene ? safeVideoUri(scene.videoUrl) : null;

    if (uri) {
      console.log(`[migrate]   [${projectId}] segment ${seg.id}: shotId=${seg.shotId} → localUri=${uri}`);
      if (!dryRun) seg.localUri = uri;
      patchCount++;
    } else {
      const reason = !scene
        ? 'scene not found in director-store'
        : `videoUrl=${String(scene.videoUrl ?? '(none)')}`;
      console.log(`[migrate]   [${projectId}] segment ${seg.id}: shotId=${seg.shotId} — no URI (${reason})`);
    }
  }

  // AudioTrack localUri is set at import time; cannot be backfilled without the
  // original file path. Log missing ones for manual re-import.
  if (timeline.audioTrack && !timeline.audioTrack.localUri) {
    console.log(
      `[migrate]   [${projectId}] audioTrack ${timeline.audioTrack.id}: localUri missing — ` +
        'requires manual re-import of the audio file'
    );
  }

  stats.segmentsPatched += patchCount;

  if (patchCount > 0) {
    stats.projectsModified++;
    if (!dryRun) {
      // Write back, preserving the Zustand persist wrapper if present
      if (timelineRaw?.state != null) {
        timelineRaw.state.timeline = timeline;
      } else {
        timelineRaw.timeline = timeline;
      }
      writeJsonAtomic(path.join(projectDir, 'timeline-project.json'), timelineRaw);
      console.log(`[migrate]   [${projectId}] Wrote updated timeline-project.json (${patchCount} segment(s) patched)`);
    }
  } else {
    console.log(`[migrate]   [${projectId}] Already up-to-date`);
  }
}

// ─── Summary ─────────────────────────────────────────────────────────────────
console.log('\n[migrate] ─── Summary ─────────────────────────────────────────');
console.log(`[migrate]   Projects scanned  : ${stats.projectsScanned}`);
console.log(`[migrate]   Projects modified : ${stats.projectsModified}`);
console.log(`[migrate]   Segments patched  : ${stats.segmentsPatched}`);
if (stats.errors.length > 0) {
  console.log(`[migrate]   Errors           : ${stats.errors.length}`);
  for (const e of stats.errors) {
    console.error(`[migrate]     ${e.projectId}: ${e.error}`);
  }
}
console.log('[migrate] ────────────────────────────────────────────────────────');
if (dryRun) {
  console.log('[migrate] DRY-RUN complete — no files were modified.');
  console.log('[migrate] Remove --dry-run to apply changes.');
} else {
  console.log('[migrate] Done.');
}
