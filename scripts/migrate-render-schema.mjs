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
 * Storage layout (Zustand persist + createProjectScopedStorage):
 *   <userData>/projects/_p/<projectId>/director-store.json
 *   <userData>/projects/_p/<projectId>/timeline-project.json
 *   Each file has the shape: { state: { ... }, version: N } or just { ... }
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
  if (i >= 0 && argv[i + 1]) return argv[i + 1];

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
 * @param {string} filePath
 * @param {unknown} data
 */
function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

/**
 * Derive the best local URI for a scene's video.
 * Keeps absolute paths and recognised URI schemes; drops data: URLs and blank.
 *
 * @param {Record<string, unknown>} scene
 * @returns {string | null}
 */
function videoUriForScene(scene) {
  if (!scene) return null;
  const v = scene.videoUrl;
  if (typeof v !== 'string' || !v) return null;
  // Supported URI schemes — keep as-is
  if (
    v.startsWith('local-video://') ||
    v.startsWith('local-image://') ||
    v.startsWith('file://')
  ) return v;
  // Absolute native path — keep as-is
  if (path.isAbsolute(v)) return v;
  // data: URLs and relative paths cannot be backfilled
  return null;
}

// ─── Scan _p/ ───────────────────────────────────────────────────────────────
const projectsRoot = path.join(dataDir, '_p');
if (!fs.existsSync(projectsRoot)) {
  console.log('[migrate] No _p/ directory found — nothing to migrate.');
  process.exit(0);
}

const projectIds = fs.readdirSync(projectsRoot).filter((entry) =>
  fs.statSync(path.join(projectsRoot, entry)).isDirectory()
);

console.log(`[migrate] Found ${projectIds.length} project(s)`);

// ─── Per-project migration ───────────────────────────────────────────────────
for (const projectId of projectIds) {
  if (filterProjectId && projectId !== filterProjectId) continue;

  stats.projectsScanned++;
  const projectDir = path.join(projectsRoot, projectId);

  // Read stores — both may use the Zustand persist wrapper { state: {...}, version: N }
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

  // Build shotId → scene map from the director store
  /** @type {Map<string, Record<string, unknown>>} */
  const shotIdToScene = new Map();
  const directorState = directorRaw?.state ?? directorRaw;
  const projects = directorState?.projects ?? {};
  // project key may be the projectId or the first (and only) entry
  const projectData = projects[projectId] ?? Object.values(projects)[0];

  if (Array.isArray(projectData?.splitScenes)) {
    for (const scene of projectData.splitScenes) {
      if (scene?.id != null) {
        shotIdToScene.set(String(scene.id), scene);
      }
    }
  }

  let patchCount = 0;

  for (const seg of timeline.segments) {
    if (seg.localUri) continue; // Already populated

    const scene = shotIdToScene.get(String(seg.shotId));
    const uri = scene ? videoUriForScene(scene) : null;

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

  // AudioTrack localUri is set at import time; we cannot backfill without knowing
  // the original file. Log missing ones for manual re-import.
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
      writeJson(path.join(projectDir, 'timeline-project.json'), timelineRaw);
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
