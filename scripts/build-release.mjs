#!/usr/bin/env node
// scripts/build-release.mjs — build the STANDALONE K Office release: the artifact the
// @ronininc/k-office install shim (~/workspace/npm-packages/k-office) resolves at run time.
//
// K Office is its own product (INSTALL.md): its release is NOT a Kingmaker release and rides
// no Kingmaker payload. The release layout mirrors the house manifest contract
// (kingmaker.release/1's shape, product's own schema):
//
//   k-office-manifest.json   { schema: 'k-office.release/1', tag, version, sku,
//                              deviceBinding?: { deviceHash },
//                              unit: { file, size, sha256, partSize, parts: [{name, size, sha256}] },
//                              files: [{ path, sha256, size, offset, entryBytes }] }
//   k-office-unit.tar.part-* the unit archive, split: ONE platform-independent Node program
//                            (pure ESM, node >= 20), tree wrapped in a single root folder
//                            (k-office/) exactly as the Kingmaker units wrap theirs.
//
// files[] offsets/entryBytes index the file's archive ENTRY inside the unit tar (the shim
// slices changed files out of downloaded parts on a diff update), computed here by walking
// the tar's own 512-byte blocks — the same bookkeeping the shim's fixtures use. Every hash
// in the manifest is computed from the actual bytes written; a file the tar does not carry
// exactly as listed fails the build loudly.
//
// A release cut for ONE device carries deviceBinding.deviceHash (the two-key pattern: the
// Launcher's device record for that device carries the same hash; the shim refuses any other
// machine before fetching a single part). No deviceBinding = a release-wide build, and the
// shim says so out loud when it installs one.
//
//   node scripts/build-release.mjs [--out <dir>] [--device-hash <sha256hex>] [--part-size <bytes>]
//   (default out: dist-release/ — a build artifact, gitignored; publishing it is the owner's act)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAYLOAD_FILES } from './stage-manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The standalone program tree: the companion payload, plus the standalone-only pieces
 *  (the CLI, the installers, the runner process wrapper). Repo tooling (test/, docs/,
 *  scripts/ beyond the runner wrapper) and installation state are NOT in the unit. */
export const RELEASE_FILES = Object.freeze([
  ...PAYLOAD_FILES,
  'package.json',
  'bin/k-office.mjs',
  'install/install.mjs',
  'scripts/runner.mjs',
  'install.sh',
  'install.ps1',
]);

const UNIT_FILE = 'k-office-unit.tar';
const ROOT_FOLDER = 'k-office';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const partSuffix = (i) => `part-${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;

/** Walk a tar buffer's blocks; rows for regular files only. Mirrors the shim fixture scan. */
export function scanTar(tarBuf) {
  const rows = [];
  for (let off = 0; off + 512 <= tarBuf.length;) {
    const name = tarBuf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tarBuf.subarray(off + 124, off + 136).toString('utf8').trim() || '0', 8);
    const type = String.fromCharCode(tarBuf[off + 156]);
    const entryBytes = 512 + Math.ceil(size / 512) * 512;
    if ((type === '' || type === '0' || type === '\0') && !name.endsWith('/')) {
      rows.push({ name, size, offset: off, entryBytes, sha256: sha256(tarBuf.subarray(off + 512, off + 512 + size)) });
    }
    off += entryBytes;
  }
  return rows;
}

export function buildRelease({ outDir, deviceHash = null, partSize = 8 * 1024 * 1024 } = {}) {
  if (deviceHash !== null && !/^[0-9a-f]{64}$/.test(deviceHash)) {
    throw new Error('device hash must be a sha256 hex digest');
  }
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

  // Stage the tree under one root folder and tar it.
  const scratch = mkdtempSync(join(tmpdir(), 'k-office-release-'));
  try {
    const tree = join(scratch, ROOT_FOLDER);
    for (const rel of RELEASE_FILES) {
      const dest = join(tree, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(root, rel), dest);
    }
    chmodSync(join(tree, 'bin/k-office.mjs'), 0o755);
    chmodSync(join(tree, 'install.sh'), 0o755);
    const tarPath = join(scratch, UNIT_FILE);
    execFileSync('tar', ['-cf', tarPath, '-C', scratch, ROOT_FOLDER]);
    const tarBuf = readFileSync(tarPath);

    // The manifest's files[] must be exactly the release files — the tar carrying
    // anything more or less fails the build here, not on a buyer's machine.
    const rows = scanTar(tarBuf)
      .filter((r) => r.name.startsWith(`${ROOT_FOLDER}/`))
      .map((r) => ({ ...r, path: r.name.slice(ROOT_FOLDER.length + 1) }));
    const byPath = new Map(rows.map((r) => [r.path, r]));
    for (const rel of RELEASE_FILES) {
      const row = byPath.get(rel);
      if (!row) throw new Error(`release build: the unit tar does not carry ${rel}`);
      const want = sha256(readFileSync(join(root, rel)));
      if (row.sha256 !== want) throw new Error(`release build: tar entry hash for ${rel} differs from the repo file`);
    }
    if (rows.length !== RELEASE_FILES.length) {
      throw new Error(`release build: the unit tar carries ${rows.length} files, the release lists ${RELEASE_FILES.length}`);
    }
    const files = RELEASE_FILES.map((rel) => {
      const r = byPath.get(rel);
      return { path: rel, sha256: r.sha256, size: r.size, offset: r.offset, entryBytes: r.entryBytes };
    });

    // Split the archive into parts; every part hash goes in the manifest.
    const parts = [];
    mkdirSync(outDir, { recursive: true });
    for (let i = 0, at = 0; at < tarBuf.length; i++, at += partSize) {
      const slice = tarBuf.subarray(at, Math.min(at + partSize, tarBuf.length));
      const name = `${UNIT_FILE}.${partSuffix(i)}`;
      writeFileSync(join(outDir, name), slice);
      parts.push({ name, size: slice.length, sha256: sha256(slice) });
    }

    const manifest = {
      schema: 'k-office.release/1',
      tag: `v${version}`,
      version,
      sku: 'addon.k-office',
      ...(deviceHash ? { deviceBinding: { deviceHash } } : {}),
      unit: { file: UNIT_FILE, size: tarBuf.length, sha256: sha256(tarBuf), partSize, parts },
      files,
    };
    writeFileSync(join(outDir, 'k-office-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
  const outDir = arg('--out') ?? join(root, 'dist-release');
  const m = buildRelease({
    outDir,
    deviceHash: arg('--device-hash'),
    ...(arg('--part-size') ? { partSize: Number(arg('--part-size')) } : {}),
  });
  console.log(`release built: ${m.tag} → ${outDir}`);
  console.log(`  unit ${m.unit.file}: ${m.unit.size} bytes, sha256 ${m.unit.sha256}, ${m.unit.parts.length} part(s), ${m.files.length} files`);
  console.log(m.deviceBinding ? `  device-cut: bound to device hash ${m.deviceBinding.deviceHash.slice(0, 12)}…` : '  release-wide build (no device binding)');
}
