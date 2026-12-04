import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const rootDir = fileURLToPath(new URL('..', import.meta.url));

function fail(message) {
  console.error(`[release-validation] ${message}`);
  process.exit(1);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function walkDir(root, current = root) {
  const entries = readdirSync(current, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      paths.push(...walkDir(root, full));
    } else {
      paths.push(full.slice(root.length + 1).replace(/\\/g, '/'));
    }
  }
  return paths.sort();
}

function hashRuntimePayload(root) {
  const hash = createHash('sha256');
  const files = walkDir(root).filter((path) => path !== 'solomon-update-manifest.json');
  for (const rel of files) {
    hash.update(rel, 'utf8');
    hash.update('\n', 'utf8');
    hash.update(readFileSync(join(root, rel)));
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function verifyPackage(distRoot, installerName) {
  const runtimeRoot = join(distRoot, 'win-unpacked', 'resources', 'solomon-runtime');
  const updateManifestPath = join(distRoot, 'solomon-update-manifest.json');
  const distributionManifestPath = join(distRoot, 'solomon-distribution-package.json');
  const installerPath = join(distRoot, installerName);
  if (!existsSync(runtimeRoot)) fail(`Runtime root missing at ${runtimeRoot}`);
  if (!existsSync(updateManifestPath)) fail(`Update manifest missing at ${updateManifestPath}`);
  if (!existsSync(distributionManifestPath)) fail(`Distribution manifest missing at ${distributionManifestPath}`);
  if (!existsSync(installerPath)) fail(`Installer missing at ${installerPath}`);
  const updateManifest = readJson(updateManifestPath);
  const distributionManifest = readJson(distributionManifestPath);
  const runtimeHash = hashRuntimePayload(runtimeRoot);
  if (updateManifest.runtimeHash !== runtimeHash) {
    fail(`Runtime hash mismatch for ${distRoot}`);
  }
  if (distributionManifest.runtimeHash !== runtimeHash) {
    fail(`Distribution manifest runtime hash mismatch for ${distRoot}`);
  }
  if (!distributionManifest.configurationTemplatePath) {
    fail(`Distribution manifest missing configurationTemplatePath for ${distRoot}`);
  }
}

verifyPackage(join(rootDir, 'desktop', 'dist'), 'Solomon-Setup-1.0.0.exe');
verifyPackage(join(rootDir, 'desktop', 'dist-fabrication'), 'Solomon-Fabrication-Setup-1.0.0.exe');
console.log('[release-validation] Paid and fabrication distribution artifacts verified.');
