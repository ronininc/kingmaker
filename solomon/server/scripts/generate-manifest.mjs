/**
 * generate-manifest.mjs
 * Generates a SHA-256 manifest of all source files for package integrity verification.
 * Run: node scripts/generate-manifest.mjs  (from server/ directory)
 */
import { createHash }   from 'crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

const ROOT     = process.cwd(); // server/
const MANIFEST = join(ROOT, '..', 'manifest.json');

// Directories and extensions to hash
const SCAN_DIRS = [
  join(ROOT, 'src'),
  join(ROOT, 'scripts'),
  join(ROOT, '..', 'app', 'src'),
  join(ROOT, '..', 'contracts'),
  join(ROOT, '..', 'tests'),
];
const INCLUDE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.json']);
const EXCLUDE_PATTERNS = ['node_modules', 'dist', '.git', 'test-artifacts', 'exports'];

function walk(dir) {
  const entries = [];
  let items;
  try { items = readdirSync(dir); } catch { return entries; }
  for (const item of items) {
    if (EXCLUDE_PATTERNS.some(p => item.includes(p))) continue;
    const full = join(dir, item);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      entries.push(...walk(full));
    } else {
      const ext = item.slice(item.lastIndexOf('.'));
      if (INCLUDE_EXTS.has(ext)) entries.push(full);
    }
  }
  return entries;
}

const files = SCAN_DIRS.flatMap(walk).sort();
const entries = {};

for (const file of files) {
  const content = readFileSync(file);
  const hash    = createHash('sha256').update(content).digest('hex');
  const rel     = relative(join(ROOT, '..'), file).replace(/\\/g, '/');
  entries[rel]  = hash;
}

const manifest = {
  generated:  new Date().toISOString(),
  version:    '1.0.0',
  algorithm:  'SHA-256',
  fileCount:  files.length,
  files:      entries,
};

writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`Manifest generated: ${MANIFEST}`);
console.log(`Files hashed: ${files.length}`);
