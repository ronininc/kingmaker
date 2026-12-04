// test/install.test.mjs — the installer shim's lanes (F-12/F-15 B3).
//
// Pins:
//   1. platform → unit mapping, incl. darwin → macos (the lane that used to
//      refuse macOS with exit 3), and the darwin install step (the payload's
//      POSIX install.sh under /bin/sh --yes at the extracted unit root);
//   2. a full DARWIN DRY RUN against the REAL 4.4.0 release parts in
//      ~/workspace/kingmaker-4.4/work/release-parts-4.4/ — resolves the macos
//      unit, verifies the unit sha256 and every one of the manifest's file
//      hashes, writes no state, runs no installer;
//   3. fail-closed negatives: a platform with no unit in the release exits 3;
//      a tampered part fails the hash gate;
//   4. a synthetic two-unit release dry-runs clean on both its lanes.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { installRootFor, installStepFor, unitKeyFor } from '../bin/install.mjs';

const execFileP = promisify(execFile);
const SHIM = path.join(import.meta.dirname, '..', 'bin', 'install.mjs');
const REAL_PARTS = path.join(os.homedir(), 'workspace', 'kingmaker-4.4', 'work', 'release-parts-4.4');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function runShim(env, args = ['install', '--dry-run']) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SHIM, ...args], { env: { ...process.env, ...env }, timeout: 300_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

test('platform mapping: darwin resolves the macos unit and the POSIX install step', () => {
  assert.equal(unitKeyFor('darwin'), 'macos');
  assert.equal(unitKeyFor('win32'), 'windows');
  assert.equal(unitKeyFor('linux'), 'linux');
  const step = installStepFor('darwin', '/extract/root');
  assert.equal(step.cmd, '/bin/sh');
  assert.deepEqual(step.args, ['/extract/root/install.sh', '--yes']);
  assert.equal(step.script, '/extract/root/install.sh');
  assert.equal(installStepFor('win32', '/r').cmd, 'powershell');
  assert.equal(installStepFor('linux', '/r').cmd, 'bash');
  assert.ok(installRootFor('darwin').endsWith(path.join('.local', 'share', 'kingmaker-engine')));
});

test('darwin dry run against the REAL 4.4.0 release parts: macos unit resolved, every hash verified', async (t) => {
  if (!fs.existsSync(path.join(REAL_PARTS, 'kingmaker-manifest.json'))) {
    t.skip('real 4.4.0 release parts not present on this machine');
    return;
  }
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-shim-home-'));
  const r = await runShim({ KINGMAKER_PLATFORM: 'darwin', KINGMAKER_RELEASE_DIR: REAL_PARTS, KINGMAKER_HOME: home });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /darwin → macos unit/);
  assert.match(r.out, /unit hash verified against the release manifest/);
  assert.match(r.out, /macos unit of Kingmaker 4\.4\.0 resolved; unit hash \+ all 377 file hashes verified/);
  assert.match(r.out, /would extract .* and run: \/bin\/sh .*install\.sh --yes/);
  assert.ok(!fs.existsSync(path.join(home, 'install-state.json')), 'a dry run writes no install state');
});

test('fail closed: the 4.4.0 release carries no linux unit, so the linux lane exits 3', async (t) => {
  if (!fs.existsSync(path.join(REAL_PARTS, 'kingmaker-manifest.json'))) {
    t.skip('real 4.4.0 release parts not present on this machine');
    return;
  }
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-shim-home-'));
  const r = await runShim({ KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: REAL_PARTS, KINGMAKER_HOME: home });
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /carries no linux unit/);
});

test('synthetic two-unit release: both lanes dry-run clean; a tampered part fails the hash gate', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-shim-synth-'));
  const tree = path.join(scratch, 'tree', 'sol-ghost');
  await fs.promises.mkdir(tree, { recursive: true });
  await fs.promises.writeFile(path.join(tree, 'install.sh'), '#!/bin/sh\necho installed\n');
  await fs.promises.writeFile(path.join(tree, 'hello.txt'), 'hello kingmaker\n');
  const tarPath = path.join(scratch, 'unit.tar');
  await execFileP('tar', ['-cf', tarPath, '-C', path.join(scratch, 'tree'), 'sol-ghost']);
  const tarBuf = await fs.promises.readFile(tarPath);

  // files[] rows need the entry offset/entryBytes inside the tar: read them
  // from tar's own verbose listing of the archive we just made.
  const { stdout: listing } = await execFileP('tar', ['-tvf', tarPath]);
  assert.ok(listing.includes('hello.txt'));

  const relDir = path.join(scratch, 'release');
  await fs.promises.mkdir(relDir, { recursive: true });
  const partName = 'unit.tar.part-aa';
  await fs.promises.writeFile(path.join(relDir, partName), tarBuf);
  const unit = { file: 'unit.tar', size: tarBuf.length, sha256: sha256(tarBuf), partSize: 1073741824, parts: [{ name: partName, size: tarBuf.length, sha256: sha256(tarBuf) }] };
  // Offset bookkeeping for the two content files, computed by scanning the
  // tar blocks directly (512-byte headers; data padded to 512).
  const rows = [];
  for (let off = 0; off + 512 <= tarBuf.length;) {
    const name = tarBuf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tarBuf.subarray(off + 124, off + 136).toString('utf8').trim() || '0', 8);
    const dataBlocks = Math.ceil(size / 512);
    const rel = name.replace(/^sol-ghost\//, '');
    if (rel && !name.endsWith('/')) {
      rows.push({ path: rel, sha256: sha256(tarBuf.subarray(off + 512, off + 512 + size)), size, offset: off, entryBytes: 512 + dataBlocks * 512 });
    }
    off += 512 + dataBlocks * 512;
  }
  assert.deepEqual(rows.map((r) => r.path).sort(), ['hello.txt', 'install.sh']);
  const manifest = {
    schema: 'kingmaker.release/1', tag: 'v9.9.9', version: '9.9.9',
    units: { linux: unit, macos: unit },
    files: rows.flatMap((r) => [{ ...r, unit: 'linux' }, { ...r, unit: 'macos' }]),
  };
  await fs.promises.writeFile(path.join(relDir, 'kingmaker-manifest.json'), JSON.stringify(manifest, null, 2));

  for (const platform of ['linux', 'darwin']) {
    const home = path.join(scratch, `home-${platform}`);
    const r = await runShim({ KINGMAKER_PLATFORM: platform, KINGMAKER_RELEASE_DIR: relDir, KINGMAKER_HOME: home });
    assert.equal(r.code, 0, `${platform}: ${r.out}`);
    assert.match(r.out, /all 2 file hashes verified/);
  }

  // Tamper: flip a byte in the staged part — the part hash gate must refuse.
  const tampered = Buffer.from(tarBuf);
  tampered[1200] ^= 0xff;
  await fs.promises.writeFile(path.join(relDir, partName), tampered);
  const home = path.join(scratch, 'home-tampered');
  const r = await runShim({ KINGMAKER_PLATFORM: 'darwin', KINGMAKER_RELEASE_DIR: relDir, KINGMAKER_HOME: home });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /hash mismatch/);
});
