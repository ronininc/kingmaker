import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTEGRITY_FILE, pinFromIntegrity } from './chrome-extension-update.mjs';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const runtimeRoot = resolve(process.argv[2] ?? join(rootDir, 'desktop', 'build', 'runtime'));
const outputPath = resolve(process.argv[3] ?? join(runtimeRoot, 'solomon-update-manifest.json'));
const buildStampPath = join(rootDir, 'solomon-build.json');

function walkDir(root, current = root) {
  const entries = readdirSync(current, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      paths.push(...walkDir(root, full));
      continue;
    }
    paths.push(relative(root, full));
  }
  return paths.sort();
}

function hashPayload(root) {
  const hash = createHash('sha256');
  const files = walkDir(root).filter((path) => path.replace(/\\/g, '/') !== 'solomon-update-manifest.json');
  for (const relativePath of files) {
    hash.update(relativePath.replace(/\\/g, '/'), 'utf8');
    hash.update('\n', 'utf8');
    hash.update(readFileSync(join(root, relativePath)));
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

if (!existsSync(runtimeRoot)) {
  throw new Error(`Runtime root not found at ${runtimeRoot}`);
}
if (!existsSync(buildStampPath)) {
  throw new Error(`Build stamp not found at ${buildStampPath}`);
}

const buildStamp = JSON.parse(readFileSync(buildStampPath, 'utf8'));
// The Chrome connector rides this update: its tree hash is pinned here, so a signed manifest signs it too.
// The packaged app checks the bundled connector against this pin before refreshing the folder Chrome loads.
const extensionIntegrityPath = join(runtimeRoot, 'chrome-connector', INTEGRITY_FILE);
const chromeExtension = existsSync(extensionIntegrityPath) ? pinFromIntegrity(JSON.parse(readFileSync(extensionIntegrityPath, 'utf8'))) : null;
const manifest = {
  buildId: buildStamp.buildId,
  version: buildStamp.version,
  runtimeHash: hashPayload(runtimeRoot),
  timestamp: buildStamp.builtAt,
  compatibility: {
    minRuntimeVersion: '1.4.0',
    maxRuntimeVersion: '1.4.0',
  },
  ...(chromeExtension ? { chromeExtension } : {}),
};

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, JSON.stringify(manifest, null, 2), 'utf8');
if (resolve(outputPath) !== join(runtimeRoot, 'solomon-update-manifest.json')) {
  writeFileSync(join(runtimeRoot, 'solomon-update-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
}
console.log(`[update-manifest] Wrote runtime update manifest to ${outputPath}`);
