/**
 * Writes a deterministic build stamp for Solomon.
 *
 * The build ID is derived from a canonical fingerprint of relevant source files.
 * The builtAt timestamp is derived from the latest source input mtime so
 * repeated builds from unchanged inputs produce identical metadata.
 */

import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

const SOURCE_INPUTS = [
  'package.json',
  'app/package.json',
  'server/package.json',
  'server/.env.example',
  'app/src',
  'server/src',
  'contracts',
  'desktop/main.mjs',
  'desktop/preload.mjs',
  'desktop/packaged-speech-orchestrator.mjs',
  'desktop/packaged-speech-live-runners.mjs',
  'server/voice-sidecar/system_tts.swift',
  'desktop/build-desktop-assets.mjs',
  'assets/solomon.ico',
];

function resolveSourceRef() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: rootDir, stdio: 'pipe' })
      .toString()
      .trim();
  } catch {
    return 'source';
  }
}

function resolveVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function walkFiles(targetPath) {
  const stats = statSync(targetPath);
  if (stats.isFile()) {
    return [targetPath];
  }

  return readdirSync(targetPath, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => walkFiles(join(targetPath, entry.name)));
}

function collectFingerprint() {
  const files = SOURCE_INPUTS
    .map((entry) => join(rootDir, entry))
    .flatMap((entry) => walkFiles(entry))
    .sort((left, right) => relative(rootDir, left).localeCompare(relative(rootDir, right)));

  if (files.length === 0) {
    throw new Error('FAIL_CLOSED: No source inputs were found for deterministic build stamping.');
  }

  const fingerprint = createHash('sha256');
  let maxMtimeMs = 0;

  for (const filePath of files) {
    const rel = relative(rootDir, filePath).replace(/\\/g, '/');
    const content = readFileSync(filePath);
    const stats = statSync(filePath);
    maxMtimeMs = Math.max(maxMtimeMs, stats.mtimeMs);
    fingerprint.update(rel);
    fingerprint.update('\n');
    fingerprint.update(createHash('sha256').update(content).digest('hex'));
    fingerprint.update('\n');
  }

  return {
    contentHash: fingerprint.digest('hex'),
    builtAt: new Date(Math.floor(maxMtimeMs)).toISOString(),
  };
}

const runtimeMode = process.argv[2] === 'packaged' ? 'packaged' : 'source';
const sourceRef = resolveSourceRef();
const version = resolveVersion();
const fingerprint = collectFingerprint();

const stamp = {
  buildId: createHash('sha256')
    .update(runtimeMode)
    .update('\n')
    .update(sourceRef)
    .update('\n')
    .update(version)
    .update('\n')
    .update(fingerprint.contentHash)
    .digest('hex')
    .slice(0, 8),
  builtAt: fingerprint.builtAt,
  sourceRef,
  version,
  runtimeMode,
};

const rootOut = join(rootDir, 'solomon-build.json');
writeFileSync(rootOut, JSON.stringify(stamp, null, 2), 'utf8');
console.log(`[stamp-build] ${runtimeMode} stamp written -> ${rootOut}`);
console.log(`[stamp-build] buildId=${stamp.buildId}  builtAt=${stamp.builtAt}  ref=${stamp.sourceRef}`);

if (runtimeMode === 'packaged') {
  const desktopOut = join(rootDir, 'desktop', 'build', 'runtime');
  mkdirSync(desktopOut, { recursive: true });
  writeFileSync(join(desktopOut, 'solomon-build.json'), JSON.stringify(stamp, null, 2), 'utf8');
  console.log('[stamp-build] Also written -> desktop/build/runtime/solomon-build.json');
}
