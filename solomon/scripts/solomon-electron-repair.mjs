// Electron install repair (idempotent, checksum-verified).
//
// Historical cause: electron@41.5.0's bundled extract-zip failed under Node 26 to
// fully extract the macOS .app bundle (`npm rebuild electron` / `node install.js`
// exited 0 but left dist/Electron.app/Contents without Frameworks + Info.plist and
// an empty/absent path.txt, so require('electron') threw "Electron failed to
// install correctly"). The locked electron (41.10.x, currently 41.10.7) extracts
// the darwin-arm64 bundle completely, so a fresh install no longer needs this;
// it remains the recovery path for an interrupted or partial extraction.
//
// This script repairs the SAME installed version from the SAME cached artifact
// (whose sha256 is verified against electron's checksums.json) using the OS
// unzip. It NEVER changes the major/minor version. Safe to run any time — it
// no-ops when the bundle is already complete.
//
// Usage: node scripts/solomon-electron-repair.mjs   (add --force to re-extract)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const electronDir = path.join(root, 'node_modules', 'electron');

function fail(msg) { console.error(`ELECTRON_REPAIR FAIL: ${msg}`); process.exit(1); }

if (!fs.existsSync(electronDir)) fail('node_modules/electron not installed — run npm install first');

const { version } = require(path.join(electronDir, 'package.json'));
const checksums = require(path.join(electronDir, 'checksums.json'));

function platformPath() {
  switch (os.platform()) {
    case 'darwin': return 'Electron.app/Contents/MacOS/Electron';
    case 'win32': return 'electron.exe';
    default: return 'electron';
  }
}

function bundleComplete() {
  const bin = path.join(electronDir, 'dist', platformPath());
  if (!fs.existsSync(bin)) return false;
  if (os.platform() !== 'darwin') return true;
  const contents = path.resolve(bin, '..', '..');
  return fs.existsSync(path.join(contents, 'Frameworks')) && fs.existsSync(path.join(contents, 'Info.plist'));
}

function verify() {
  const resolved = require(path.join(electronDir)); // throws if broken
  // Chromium refuses to run as root without an explicit --no-sandbox opt-in
  // (crbug.com/638180); left off, `--version` crashes with an empty stdout and this
  // check misdiagnoses a perfectly complete bundle as broken on root-run containers.
  const args = os.platform() !== 'darwin' && process.getuid?.() === 0 ? ['--no-sandbox', '--version'] : ['--version'];
  const out = spawnSync(resolved, args, { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  const reported = (out.stdout || '').trim();
  if (!reported.includes(version)) fail(`electron --version reported "${reported}", expected v${version}`);
  return { resolved, reported };
}

if (bundleComplete() && !force) {
  const v = verify();
  console.log(`ELECTRON_REPAIR OK (already complete): v${version} at ${v.resolved}`);
  process.exit(0);
}

// Find the cached artifact.
const arch = os.arch();
const zipName = `electron-v${version}-${os.platform()}-${arch}.zip`;
const cacheRoots = [
  process.env.electron_config_cache,
  path.join(os.homedir(), 'Library', 'Caches', 'electron'),
  path.join(os.homedir(), '.cache', 'electron'),
].filter(Boolean);

let zipPath = null;
for (const cr of cacheRoots) {
  const direct = path.join(cr, zipName);
  if (fs.existsSync(direct)) { zipPath = direct; break; }
  // @electron/get stores under a hashed subdir too.
  if (fs.existsSync(cr)) {
    for (const entry of fs.readdirSync(cr)) {
      const p = path.join(cr, entry, zipName);
      if (fs.existsSync(p)) { zipPath = p; break; }
    }
  }
  if (zipPath) break;
}
if (!zipPath) fail(`cached artifact ${zipName} not found in ${cacheRoots.join(', ')} — run: node node_modules/electron/install.js (to download) then re-run this`);

// Verify checksum against electron's pinned checksums.json.
const want = checksums[zipName];
// Hash in-process: `shasum` is absent on Windows and on minimal Linux images.
const got = createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
if (want && want.toLowerCase() !== got.toLowerCase()) fail(`checksum mismatch for ${zipName}: expected ${want}, got ${got}`);
console.log(`cached artifact verified: ${zipName} sha256=${got.slice(0, 16)}… (matches checksums.json: ${Boolean(want)})`);

// Re-extract with the OS unzip.
const distDir = path.join(electronDir, 'dist');
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
const unzip = spawnSync('unzip', ['-q', '-o', zipPath, '-d', distDir], { encoding: 'utf8' });
if (unzip.status !== 0) fail(`unzip failed: ${unzip.stderr}`);
fs.writeFileSync(path.join(electronDir, 'path.txt'), platformPath());
fs.writeFileSync(path.join(distDir, 'version'), `v${version}`);

if (!bundleComplete()) fail('bundle still incomplete after re-extract');
const v = verify();
console.log(`ELECTRON_REPAIR OK (re-extracted): v${version} at ${v.resolved} (reported ${v.reported})`);
