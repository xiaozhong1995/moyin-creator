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
 *     <storageBasePath>/projects/_p/<projectId>/director-store.json
 *     <storageBasePath>/projects/_p/<projectId>/timeline-project.json
 *
 *   The storageBasePath is determined (in priority order):
 *     1. --data-dir flag (explicit path to the "projects" subdirectory)
 *     2. storage-config.json basePath or projectPath (same logic as electron/main.ts)
 *     3. Platform userData default
 *
 * Usage:
 *   node scripts/migrate-render-schema.mjs [--data-dir <path>] [--dry-run] [--project <id>]
 *
 *   --data-dir  Explicit path to the "projects" directory (contains _p/).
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
const explicitDataDir = (() => {
  const i = argv.indexOf('--data-dir');
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : null;
})();

// ─── Locate data directory ───────────────────────────────────────────────────

/**
 * Platform userData path — mirrors Electron's app.getPath('userData').
 * @returns {string}
 */
function userDataPath() {
  switch (process.platform) {
    case 'darwin':
      return path.join(os.homedir(), 'Library', 'Application Support', 'moyin-creator');
    case 'win32':
      return path.join(os.homedir(), 'AppData', 'Roaming', 'moyin-creator');
    default:
      return path.join(os.homedir(), '.config', 'moyin-creator');
  }
}

/**
 * Mirrors electron/main.ts getStorageBasePath():
 *   1. storageConfig.basePath
 *   2. dirname(storageConfig.projectPath)  (legacy)
 *   3. userData
 *
 * @returns {{ storageBase: string; source: string }}
 */
function resolveStorageBase() {
  const userData = userDataPath();
  const configPath = path.join(userData, 'storage-config.json');

  if (fs.existsSync(configPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      // Mirror Electron's normalizePath(): absolute paths kept as-is, relative paths resolved from CWD.
      /** @param {string} p @returns {string} */
      const normalizePath = (p) => path.isAbsolute(p) ? p : path.resolve(p);
      const basePath = typeof cfg.basePath === 'string' ? cfg.basePath.trim() : '';
      if (basePath) {
        return { storageBase: normalizePath(basePath), source: 'storage-config.json basePath' };
      }
      const legacyProject = typeof cfg.projectPath === 'string' ? cfg.projectPath.trim() : '';
      if (legacyProject) {
        return { storageBase: path.dirname(normalizePath(legacyProject)), source: 'storage-config.json projectPath (parent)' };
      }
    } catch {
      // Fall through to default
    }
  }

  return { storageBase: userData, source: 'platform userData default' };
}

let dataDir;
if (explicitDataDir) {
  dataDir = explicitDataDir;
} else {
  const { storageBase, source } = resolveStorageBase();
  dataDir = path.join(storageBase, 'projects');
  console.log(`[migrate] Storage base: ${storageBase} (${source})`);
}

if (!fs.existsSync(dataDir)) {
  console.error(`[migrate] Error: projects data directory not found: ${dataDir}`);
  console.error('[migrate] Pass it with: --data-dir <path>');
  console.error('[migrate] Example: --data-dir ~/Library/Application\\ Support/moyin-creator/projects');
  process.exit(1);
}

// The storage base used for URI validation is the parent of the projects directory
// (i.e. <storageBase>) when --data-dir is used, we derive it from the supplied path.
const storageRoot = path.dirname(dataDir);

console.log('[migrate] Starting migration...');
console.log(`[migrate] Mode         : ${dryRun ? 'DRY-RUN (no writes)' : 'LIVE'}`);
console.log(`[migrate] Data dir     : ${dataDir}`);
console.log(`[migrate] Storage root : ${storageRoot}`);
if (filterProjectId) console.log(`[migrate] Project      : ${filterProjectId}`);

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
  const tmp = `${filePath}.migrating.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Returns true if a decoded URI path component is traversal, empty, or contains NUL.
 * Used for local-video:// / local-image:// URI bodies where empty components
 * indicate double-slashes or a leading slash that should not be present.
 * Matches electron/uri-resolver.ts: rejects components containing '..' substring.
 * @param {string} component
 */
function isUnsafeUriComponent(component) {
  return component.includes('..') || component === '.' || component === '' || component.includes('\0');
}

/**
 * Returns true if a native path component is a traversal sequence.
 * Absolute paths start with an empty component after splitting on '/' — that is
 * normal and must not be treated as unsafe.
 * @param {string} component
 */
function isTraversalComponent(component) {
  return component === '..' || component.includes('\0');
}

/**
 * Validate that an absolute path is under the storage root.
 * Uses realpathSync when the path exists; falls back to path.normalize comparison.
 * Case-insensitive on win32 only, matching isSubdirectory() in electron/main.ts.
 * @param {string} absPath
 * @returns {boolean}
 */
function isUnderStorageRoot(absPath) {
  try {
    const rawPath = fs.existsSync(absPath) ? fs.realpathSync(absPath) : path.normalize(absPath);
    const rawRoot = fs.existsSync(storageRoot) ? fs.realpathSync(storageRoot) : path.normalize(storageRoot);
    const normalize = process.platform === 'win32'
      ? (/** @type {string} */ s) => s.toLowerCase()
      : (/** @type {string} */ s) => s;
    const p = normalize(rawPath);
    const r = normalize(rawRoot);
    return p === r || p.startsWith(r + path.sep);
  } catch {
    return false;
  }
}

/**
 * Validate a URI/path that came from scene.videoUrl before persisting it.
 *
 * Rules:
 *  - local-video:// and local-image://: decode entire path first, then split —
 *    catches encoded separators like %2F. Each component must not be a traversal.
 *  - file:// and absolute paths: must be under the configured storage root.
 *  - data: URLs and relative paths are rejected.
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
    // Decode the entire path first, then split on both / and \ —
    // catches %2F, %5C and similar encoded separators before component checks.
    let decoded;
    try { decoded = decodeURIComponent(localMatch[1]); } catch { return null; }
    const components = decoded.split(/[/\\]/);
    if (components.some(isUnsafeUriComponent)) return null;
    // Runtime resolver expects at least 2 path parts (projectId/filename pattern)
    if (components.length < 2) return null;
    return raw;
  }

  // file:// — decode, resolve to absolute, validate against storage root
  if (raw.startsWith('file://')) {
    let decoded;
    try { decoded = decodeURIComponent(raw.slice('file://'.length)); } catch { return null; }
    if (!path.isAbsolute(decoded)) return null;
    const components = decoded.split(path.sep);
    if (components.some(isTraversalComponent)) return null;
    if (!isUnderStorageRoot(decoded)) return null;
    return raw;
  }

  // Absolute native path — must be under storage root
  if (path.isAbsolute(raw)) {
    const components = raw.split(path.sep);
    if (components.some(isTraversalComponent)) return null;
    if (!isUnderStorageRoot(raw)) return null;
    return raw;
  }

  // Relative paths — reject
  return null;
}

// ─── Scan _p/ ───────────────────────────────────────────────────────────────
const projectsRoot = path.join(dataDir, '_p');
if (!fs.existsSync(projectsRoot)) {
  console.log('[migrate] No _p/ directory found — nothing to migrate.');
  process.exit(0);
}

// Reject symlinked _p directory pointing outside dataDir
try {
  const stat = fs.lstatSync(projectsRoot);
  if (stat.isSymbolicLink()) {
    const target = fs.realpathSync(projectsRoot);
    const canonicalDataDir = fs.realpathSync(dataDir);
    if (target !== canonicalDataDir && !target.startsWith(canonicalDataDir + path.sep)) {
      console.error('[migrate] Error: _p/ is a symlink pointing outside the data directory.');
      console.error(`[migrate]   Target: ${target}`);
      console.error(`[migrate]   Data dir: ${canonicalDataDir}`);
      process.exit(1);
    }
  }
} catch (err) {
  console.error(`[migrate] Error checking _p/ directory: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

// withFileTypes: Dirent.isDirectory() does NOT follow symlinks, preventing
// writes to directories outside the configured data-dir.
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
      const projectsMap = directorState.projects;
      // Prefer exact key match; fall back to first entry only when exactly 1 project exists
      let legacyData = projectsMap[projectId];
      if (!legacyData) {
        const entries = Object.entries(projectsMap);
        if (entries.length === 1) legacyData = entries[0][1];
      }
      if (legacyData && Array.isArray(legacyData.splitScenes)) {
        for (const scene of legacyData.splitScenes) {
          if (scene?.id != null) shotIdToScene.set(String(scene.id), scene);
        }
      }
    }
  }

  let patchCount = 0;

  for (const seg of timeline.segments) {
    if (!seg || typeof seg !== 'object') {
      console.log(`[migrate]   [${projectId}] skipping malformed segment entry: ${JSON.stringify(seg)}`);
      continue;
    }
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
