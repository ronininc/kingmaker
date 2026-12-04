// test/install.test.mjs — the shim's lanes, end to end against synthetic releases:
//   1. no entitlement record -> clean refusal (exit 4), nothing installed;
//   2. both keys turn (device-cut manifest + the launcher record) and a valid
//      entitlement is held -> fresh install lands, office facts are stored;
//   3. a device-cut release on the wrong machine dies at the device gate;
//   4. an entitlement bound to another device is refused at the charge gate;
//   5. an update fetches the diff, applies it, and re-verifies — riding the
//      entitlement stored by the first install;
//   6. a tampered part aborts the update with the running install untouched —
//      the verify-before-swap doctrine, proven on disk;
//   7. a dry run passes the gates and verifies everything, writes no state.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { installRootFor, officeDirFor } from '../bin/install.mjs';

const execFileP = promisify(execFile);
const SHIM = path.join(import.meta.dirname, '..', 'bin', 'install.mjs');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });

const DEVICE_HASH = 'd'.repeat(64);
const DEVICE = { schema: 'kingmaker.device/1', deviceId: 'install-test', deviceHash: DEVICE_HASH, signerFp: 'fp', issuedAt: '2026-10-29T00:00:00Z' };

const mintEnt = (over = {}) => {
  const payload = JSON.stringify({
    sku: 'addon.k-office', installId: DEVICE.deviceId, deviceSha256: DEVICE_HASH,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), order: 'order-1', ...over,
  });
  const sig = cryptoSign('sha256', Buffer.from(payload, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  return { payload, sig, alg: 'ES256' };
};

const INSTALL_SH = `#!/bin/sh
set -e
ROOT="\${K_OFFICE_INSTALL_ROOT:?}"
SRC="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT"
cp -R "$SRC"/. "$ROOT"/
echo installed
`;

// Build a synthetic k-office.release/1 release dir: tar the tree (root folder
// k-office/), walk its blocks for offsets, split it into small parts so part
// spanning and slicing are exercised.
async function buildRelease(scratch, { version, files, deviceHash = DEVICE_HASH }) {
  const tree = path.join(scratch, 'tree', 'k-office');
  await fs.promises.mkdir(tree, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(tree, rel);
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, content);
  }
  const tarPath = path.join(scratch, 'unit.tar');
  await execFileP('tar', ['-cf', tarPath, '-C', path.join(scratch, 'tree'), 'k-office']);
  const tarBuf = await fs.promises.readFile(tarPath);
  const rows = [];
  for (let off = 0; off + 512 <= tarBuf.length;) {
    const name = tarBuf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tarBuf.subarray(off + 124, off + 136).toString('utf8').trim() || '0', 8);
    const entryBytes = 512 + Math.ceil(size / 512) * 512;
    const rel = name.replace(/^k-office\//, '');
    if (rel && !name.endsWith('/')) rows.push({ path: rel, sha256: sha256(tarBuf.subarray(off + 512, off + 512 + size)), size, offset: off, entryBytes });
    off += entryBytes;
  }
  const partSize = 1024;
  const parts = [];
  const relDir = path.join(scratch, 'release');
  await fs.promises.mkdir(relDir, { recursive: true });
  for (let i = 0, at = 0; at < tarBuf.length; i++, at += partSize) {
    const slice = tarBuf.subarray(at, Math.min(at + partSize, tarBuf.length));
    const name = `k-office-unit.tar.part-${String.fromCharCode(97 + i)}`;
    await fs.promises.writeFile(path.join(relDir, name), slice);
    parts.push({ name, size: slice.length, sha256: sha256(slice) });
  }
  const manifest = {
    schema: 'k-office.release/1', tag: `v${version}`, version, sku: 'addon.k-office',
    ...(deviceHash ? { deviceBinding: { deviceHash } } : {}),
    unit: { file: 'k-office-unit.tar', size: tarBuf.length, sha256: sha256(tarBuf), partSize, parts },
    files: rows,
  };
  await fs.promises.writeFile(path.join(relDir, 'k-office-manifest.json'), JSON.stringify(manifest, null, 2));
  return { relDir, manifest, tarBuf };
}

const V1_FILES = {
  'install.sh': INSTALL_SH,
  'install.ps1': '# fixture\n',
  'bin/k-office.mjs': '#!/usr/bin/env node\nconsole.log("k-office v1");\n',
  'lib/core.mjs': 'export const v = 1;\n',
  'data.txt': 'k-office one\n',
};
const V2_FILES = { ...V1_FILES, 'bin/k-office.mjs': '#!/usr/bin/env node\nconsole.log("k-office v2");\n', 'data.txt': 'k-office two\n' };

async function fixture() {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ko-shim-'));
  const env = {
    HOME: path.join(scratch, 'home'),
    K_OFFICE_HOME: path.join(scratch, 'state'),
    K_OFFICE_INSTALL_ROOT: path.join(scratch, 'root'),
    K_OFFICE_DIR: path.join(scratch, 'office'),
    K_OFFICE_DEVICE_RECORD: path.join(scratch, 'device.json'),
    K_OFFICE_CERT_KEY: path.join(scratch, 'cert.pem'),
  };
  await fs.promises.mkdir(env.HOME, { recursive: true });
  await fs.promises.mkdir(env.K_OFFICE_DIR, { recursive: true });
  await fs.promises.writeFile(env.K_OFFICE_DEVICE_RECORD, JSON.stringify(DEVICE));
  await fs.promises.writeFile(env.K_OFFICE_CERT_KEY, pubPem);
  // The cert-status grace cache: a fresh "not revoked" for order-1 (the host pattern's
  // offline carry — the live-answer path is the gate suite's business).
  await fs.promises.writeFile(path.join(env.K_OFFICE_DIR, 'revocation-order-1.json'), JSON.stringify({ revoked: false, at: Date.now() }));
  const entFile = path.join(scratch, 'entitlement.json');
  await fs.promises.writeFile(entFile, JSON.stringify(mintEnt()));
  return { scratch, env, entFile };
}

async function runShim(env, args = ['install']) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SHIM, ...args], { env: { ...process.env, ...env }, timeout: 120_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

test('helpers: install root and office dir resolve per platform and host-home rules', () => {
  assert.ok(installRootFor('linux').endsWith(path.join('.local', 'share', 'k-office')));
  assert.equal(officeDirFor({ K_OFFICE_DIR: '/x/office' }), '/x/office');
  assert.equal(officeDirFor({ SOL_GHOST_HOME: '/sg' }, '/home'), path.join('/sg', 'Files', 'Office'));
  assert.equal(officeDirFor({ KINGMAKER_HOME: '/kmh', SOL_GHOST_HOME: '/sg' }, '/home'), path.join('/kmh', 'Office'));
});

test('no entitlement record: clean refusal (exit 4) and nothing is installed', async () => {
  const { scratch, env } = await fixture();
  const { relDir } = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: relDir });
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /REFUSED: no entitlement held for addon\.k-office/);
  assert.ok(!fs.existsSync(env.K_OFFICE_INSTALL_ROOT), 'no install root was created');
  assert.ok(!fs.existsSync(path.join(env.K_OFFICE_HOME, 'install-state.json')), 'no state was written');
});

test('both keys turn and the entitlement holds: fresh install lands and stores the office facts', async () => {
  const { scratch, env, entFile } = await fixture();
  const { relDir } = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: relDir, K_OFFICE_ENTITLEMENT: entFile });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /device binding verified against the launcher record/);
  assert.match(r.out, /entitlement verified for addon\.k-office/);
  assert.equal(await fs.promises.readFile(path.join(env.K_OFFICE_INSTALL_ROOT, 'data.txt'), 'utf8'), 'k-office one\n');
  const state = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_HOME, 'install-state.json'), 'utf8'));
  assert.equal(state.tag, 'v0.1.0');
  const storedEnt = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_DIR, 'entitlement.json'), 'utf8'));
  assert.equal(storedEnt.alg, 'ES256', 'the presented entitlement became the office record');
  const identity = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_DIR, 'install-identity.json'), 'utf8'));
  assert.equal(identity.installId, DEVICE.deviceId);
  assert.equal(identity.deviceSha256, DEVICE_HASH);
  const receipt = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_HOME, 'install-receipt.json'), 'utf8'));
  assert.equal(receipt.signature, null, 'the receipt is unsigned and labeled — the shim fakes nothing');
});

test('a device-cut release on the wrong machine dies at the device gate, before the charge gate', async () => {
  const { scratch, env, entFile } = await fixture();
  const { relDir } = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES, deviceHash: 'f'.repeat(64) });
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: relDir, K_OFFICE_ENTITLEMENT: entFile });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /device hash mismatch: this copy was cut for another device/);
  assert.ok(!fs.existsSync(env.K_OFFICE_INSTALL_ROOT));
});

test('an entitlement bound to another device is refused at the charge gate', async () => {
  const { scratch, env } = await fixture();
  const { relDir } = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const wrongEnt = path.join(scratch, 'wrong-ent.json');
  await fs.promises.writeFile(wrongEnt, JSON.stringify(mintEnt({ deviceSha256: 'e'.repeat(64) })));
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: relDir, K_OFFICE_ENTITLEMENT: wrongEnt });
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /REFUSED: entitlement: entitlement is bound to a different device/);
  assert.ok(!fs.existsSync(env.K_OFFICE_INSTALL_ROOT));
});

test('update: the diff applies and re-verifies, riding the entitlement the first install stored', async () => {
  const { scratch, env, entFile } = await fixture();
  const v1 = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const first = await runShim({ ...env, K_OFFICE_RELEASE_DIR: v1.relDir, K_OFFICE_ENTITLEMENT: entFile });
  assert.equal(first.code, 0, first.out);

  const v2 = await buildRelease(path.join(scratch, 'r2'), { version: '0.2.0', files: V2_FILES });
  // No --entitlement this time: the office's stored record carries the update.
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: v2.relDir });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /update v0\.1\.0 -> v0\.2\.0: 2 file\(s\) changed, 0 removed/);
  assert.equal(await fs.promises.readFile(path.join(env.K_OFFICE_INSTALL_ROOT, 'data.txt'), 'utf8'), 'k-office two\n');
  assert.equal(await fs.promises.readFile(path.join(env.K_OFFICE_INSTALL_ROOT, 'lib/core.mjs'), 'utf8'), 'export const v = 1;\n', 'unchanged files are untouched');
  const state = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_HOME, 'install-state.json'), 'utf8'));
  assert.equal(state.tag, 'v0.2.0');
});

test('a tampered part aborts the update: hash mismatch, running install untouched, state still v1', async () => {
  const { scratch, env, entFile } = await fixture();
  const v1 = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const first = await runShim({ ...env, K_OFFICE_RELEASE_DIR: v1.relDir, K_OFFICE_ENTITLEMENT: entFile });
  assert.equal(first.code, 0, first.out);

  const v2 = await buildRelease(path.join(scratch, 'r2'), { version: '0.2.0', files: V2_FILES });
  // Tamper the part a CHANGED file spans — the diff fetches exactly those parts and
  // hash-checks each on arrival. (A part no changed file spans is never fetched at
  // all; that is the diff design, not a gap.)
  const changedRow = v2.manifest.files.find((f) => f.path === 'data.txt');
  const partIdx = Math.floor(changedRow.offset / v2.manifest.unit.partSize);
  const partPath = path.join(v2.relDir, v2.manifest.unit.parts[partIdx].name);
  const tampered = Buffer.from(await fs.promises.readFile(partPath));
  tampered[10] ^= 0xff;
  await fs.promises.writeFile(partPath, tampered);

  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: v2.relDir });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /hash mismatch/);
  assert.equal(await fs.promises.readFile(path.join(env.K_OFFICE_INSTALL_ROOT, 'data.txt'), 'utf8'), 'k-office one\n', 'the running install is byte-for-byte the old one');
  const state = JSON.parse(await fs.promises.readFile(path.join(env.K_OFFICE_HOME, 'install-state.json'), 'utf8'));
  assert.equal(state.tag, 'v0.1.0', 'no new state was recorded');
});

test('dry run: gates pass, every hash verifies, no state is written and nothing installs', async () => {
  const { scratch, env, entFile } = await fixture();
  const { relDir } = await buildRelease(path.join(scratch, 'r1'), { version: '0.1.0', files: V1_FILES });
  const r = await runShim({ ...env, K_OFFICE_RELEASE_DIR: relDir, K_OFFICE_ENTITLEMENT: entFile }, ['install', '--dry-run']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /dry run OK: K Office 0\.1\.0 resolved; unit hash \+ all 5 file hashes verified/);
  assert.ok(!fs.existsSync(env.K_OFFICE_INSTALL_ROOT));
  assert.ok(!fs.existsSync(path.join(env.K_OFFICE_HOME, 'install-state.json')));
});
