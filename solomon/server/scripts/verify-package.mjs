/**
 * verify-package.mjs
 * Verifies all source files match their SHA-256 hashes in manifest.json.
 * Exits 1 if any mismatch detected.
 * Run: npm run verify:package  (from server/ directory)
 */
import { createHash }   from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';

const ROOT     = process.cwd(); // server/
const MANIFEST_PATH = join(ROOT, '..', 'manifest.json');

if (!existsSync(MANIFEST_PATH)) {
  console.error('ERROR: manifest.json not found. Run: npm run generate:manifest');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8'));
const BASE     = join(ROOT, '..');

console.log(`\nVerifying ${manifest.fileCount} files against manifest...`);
console.log(`Generated: ${manifest.generated}\n`);

let verified = 0;
let failed   = 0;
const failures = [];

for (const [rel, expectedHash] of Object.entries(manifest.files)) {
  const full = resolve(BASE, rel);
  if (!existsSync(full)) {
    failures.push({ file: rel, reason: 'FILE_MISSING' });
    failed++;
    continue;
  }
  const content  = readFileSync(full);
  const actual   = createHash('sha256').update(content).digest('hex');
  if (actual !== expectedHash) {
    failures.push({ file: rel, reason: 'HASH_MISMATCH', expected: expectedHash.slice(0,16), actual: actual.slice(0,16) });
    failed++;
  } else {
    verified++;
  }
}

if (failures.length > 0) {
  console.error(`FAILED: ${failed} file(s) failed verification:\n`);
  for (const f of failures) {
    if (f.reason === 'FILE_MISSING') {
      console.error(`  MISSING: ${f.file}`);
    } else {
      console.error(`  MISMATCH: ${f.file}`);
      console.error(`    expected: ${f.expected}... actual: ${f.actual}...`);
    }
  }
  console.error(`\nVerified: ${verified}/${manifest.fileCount} | Failed: ${failed}`);
  process.exit(1);
}

console.log(`All ${verified} files verified successfully.`);
console.log('Package integrity: PASS\n');
process.exit(0);
