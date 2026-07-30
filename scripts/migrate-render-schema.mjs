#!/usr/bin/env node
// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Migration script — T19
 * Migrates existing moyin-creator projects to unified AssetRecord + GenerationSnapshot schema.
 *
 * Usage:
 *   node scripts/migrate-render-schema.mjs --dry-run
 *   node scripts/migrate-render-schema.mjs --project <projectId>
 *   node scripts/migrate-render-schema.mjs --all
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Parse CLI args
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const all = args.includes('--all');
const projectIdArg = args.findIndex(a => a === '--project');
const projectId = projectIdArg >= 0 ? args[projectIdArg + 1] : null;

console.log('[migrate] Starting migration...');
console.log(`[migrate] Mode: ${dryRun ? 'DRY-RUN' : 'LIVE'}`);

// TODO: Locate project data directories
// - Check electron userData path (requires electron to be loaded)
// - For now, assume a demo-data directory exists

const demoDataDir = path.join(rootDir, 'demo-data');
if (!fs.existsSync(demoDataDir)) {
  console.log('[migrate] No demo-data directory found, skipping.');
  process.exit(0);
}

console.log(`[migrate] Scanning ${demoDataDir}...`);

// TODO: Read director-store snapshots per project
// TODO: Read character-library-store
// TODO: For each SplitScene:
//   - Convert imageDataUrl/imageHttpUrl to AssetRecord
//   - Convert videoUrl to AssetRecord
//   - Convert endFrameImageUrl to AssetRecord
//   - Archive data URLs to local files
//   - Generate AssetRecord entries
// TODO: Record migration stats (scenes migrated, assets created, errors)
// TODO: Write migrated data back (if not dry-run)

const stats = {
  projectsScanned: 0,
  scenesProcessed: 0,
  assetsCreated: 0,
  errors: [],
};

console.log('[migrate] Migration stats:', stats);
console.log('[migrate] Done.');

if (dryRun) {
  console.log('[migrate] This was a DRY-RUN. No changes were written.');
}
