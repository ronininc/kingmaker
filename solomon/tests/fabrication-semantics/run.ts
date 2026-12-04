#!/usr/bin/env tsx
/**
 * FABRICATION SEMANTIC DRIFT SWEEP
 *
 * This is a text lint, not a functional suite, and it is deliberately left as one:
 * the thing it guards — that retired execution-adapter vocabulary has not crept
 * back into tracked source, docs, or runtime strings — is a property of the text
 * itself, so scanning the text is the real test rather than a stand-in for one.
 *
 * The scope line printed on success exists because this suite sits alongside the
 * fabrication *functional* suite. A bare PASS here says nothing about whether
 * fabrication works; tests/fabrication-flagship-functional covers that.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const rootDir = join(process.cwd(), '..');
const legacyFabricationWords = ['fabrication', 'connector'];
const envWordParts = ['SOLOMON', 'FABRICATION', 'CONNECTOR', 'ACTIVE'];
const bannedPatterns = [
  new RegExp(legacyFabricationWords.join(' '), 'i'),
  new RegExp(['fabrication', 'Connector'].join('')),
  new RegExp(['connector', ':', 'fabrication'].join('')),
  new RegExp(envWordParts.join('_')),
];
const allowedExtensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.md']);
const excludedDirNames = new Set([
  'node_modules',
  'dist',
  'dist-fabrication',
  'build',
  '.git',
  '.claude',
  '.test-runtime',
]);
const excludedPathFragments = [
  `${join('server', 'dist')}${join('', '')}`,
  `${join('app', 'dist')}${join('', '')}`,
  `${join('desktop', 'dist')}${join('', '')}`,
  `${join('desktop', 'dist-fabrication')}${join('', '')}`,
  `${join('server', 'data', 'sqlite')}${join('', '')}`,
  `${join('server', '.test-runtime')}${join('', '')}`,
];

function shouldSkip(path: string): boolean {
  return excludedPathFragments.some((fragment) => path.includes(fragment));
}

function collectFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (shouldSkip(full)) continue;
    if (entry.isDirectory()) {
      if (excludedDirNames.has(entry.name)) continue;
      files.push(...collectFiles(full));
      continue;
    }
    const ext = full.slice(full.lastIndexOf('.')).toLowerCase();
    if (allowedExtensions.has(ext)) {
      files.push(full);
    }
  }
  return files;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  FABRICATION SEMANTIC DRIFT SWEEP');
  console.log('============================================================\n');

  const hits: Array<{ path: string; pattern: string }> = [];
  for (const file of collectFiles(rootDir)) {
    const content = readFileSync(file, 'utf8');
    for (const pattern of bannedPatterns) {
      if (pattern.test(content)) {
        hits.push({ path: relative(rootDir, file), pattern: pattern.source });
      }
    }
  }

  if (hits.length > 0) {
    for (const hit of hits) {
      console.error(`  FAIL ${hit.path} matched ${hit.pattern}`);
    }
    process.exit(1);
  }

  console.log('  PASS no legacy fabrication execution-adapter drift terms remain in tracked source/docs/runtime text.');
  console.log('  SCOPE: text drift only. No fabrication engine code was executed; this is not a fabrication capability proof.');
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
