// test/sealed-install.test.mjs — the sealed lane, mirrored from the Kingmaker
// shim (download-path build, 2026-10-29).
//
// Pins:
//   1. a local release dir carrying ONLY the sealed set resolves and a full
//      install lands — fetch → Gate 1 → Gate 2 (ES256 entitlement) → unseal
//      in memory → installed bytes hash-match the plaintext originals;
//   2. with NO entitlement held, the charge gate refuses (exit 4) BEFORE any
//      part asset is fetched from a fixture download-path server — the
//      server sees metadata (pin/manifest) only;
//   3. a tampered sealed part is refused fatally and nothing is installed;
//   4. the sealed command envelope drives the install (entitlement still
//      presented separately, both gates still run); the spec's canary never
//      appears in the output.
// The ES256 fixture mirrors test/install.test.mjs's (its own keypair, the
// K_OFFICE_CERT_KEY seam, the revocation grace cache). Armor fixture
// identities come from test/fixture-armor.mjs. Nothing touches a real
// signer, release, or the network beyond 127.0.0.1.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { buildSealedCommandEnvelope, buildSealedFixtureSet } from './fixture-armor.mjs';

const execFileP = promisify(execFile);
const SHIM = path.join(import.meta.dirname, '..', 'bin', 'install.mjs');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const DEVICE_HASH = 'd'.repeat(64);
const DEVICE = { schema: 'kingmaker.device/1', deviceId: 'sealed-test', deviceHash: DEVICE_HASH, signerFp: 'fp', issuedAt: '2026-10-29T00:00:00Z' };
const mintEnt = () => {
  const payload = JSON.stringify({
    sku: 'addon.k-office', installId: DEVICE.deviceId, deviceSha256: DEVICE_HASH,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), order: 'order-1',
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
const FILES = {
  'install.sh': INSTALL_SH,
  'install.ps1': '# fixture\n',
  'bin/k-office.mjs': '#!/usr/bin/env node\nconsole.log("k-office sealed");\n',
  'data.txt': 'k-office sealed bytes\n',
};

/** The synthetic unit + manifest, split at 1024 bytes; parts returned as bytes. */
async function buildUnit(scratch) {
  const tree = path.join(scratch, 'tree', 'k-office');
  await fs.promises.mkdir(tree, { recursive: true });
  for (const [rel, content] of Object.entries(FILES)) {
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
  const partBytes = [];
  for (let i = 0, at = 0; at < tarBuf.length; i++, at += partSize) {
    partBytes.push({
      name: `k-office-unit.tar.part-${String.fromCharCode(97 + i)}`,
      bytes: tarBuf.subarray(at, Math.min(at + partSize, tarBuf.length)),
    });
  }
  const manifest = {
    schema: 'k-office.release/1', tag: 'v9.9.9', version: '9.9.9', sku: 'addon.k-office',
    deviceBinding: { deviceHash: DEVICE_HASH },
    unit: {
      file: 'k-office-unit.tar', size: tarBuf.length, sha256: sha256(tarBuf), partSize,
      parts: partBytes.map((p) => ({ name: p.name, size: p.bytes.length, sha256: sha256(p.bytes) })),
    },
    files: rows,
  };
  return { manifest, partBytes };
}

async function fixture() {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ko-sealed-'));
  const env = {
    HOME: path.join(scratch, 'home'),
    K_OFFICE_HOME: path.join(scratch, 'state'),
    K_OFFICE_INSTALL_ROOT: path.join(scratch, 'root'),
    K_OFFICE_DIR: path.join(scratch, 'office'),
    K_OFFICE_DEVICE_RECORD: path.join(scratch, 'device.json'),
    K_OFFICE_CERT_KEY: path.join(scratch, 'cert.pem'),
    K_OFFICE_RELEASE_DIR: null, K_OFFICE_DOWNLOAD_BASE: null, RONIN_INSTALL_COMMAND_ENVELOPE: null,
  };
  await fs.promises.mkdir(env.HOME, { recursive: true });
  await fs.promises.mkdir(env.K_OFFICE_DIR, { recursive: true });
  await fs.promises.writeFile(env.K_OFFICE_DEVICE_RECORD, JSON.stringify(DEVICE));
  await fs.promises.writeFile(env.K_OFFICE_CERT_KEY, pubPem);
  await fs.promises.writeFile(path.join(env.K_OFFICE_DIR, 'revocation-order-1.json'), JSON.stringify({ revoked: false, at: Date.now() }));
  const entFile = path.join(scratch, 'entitlement.json');
  await fs.promises.writeFile(entFile, JSON.stringify(mintEnt()));
  const { manifest, partBytes } = await buildUnit(scratch);
  const sealed = buildSealedFixtureSet({ manifest, parts: partBytes, manifestAsset: 'k-office-manifest.json' });
  return { scratch, env, entFile, sealed };
}

async function runShim(env, args = ['install']) {
  const full = { ...process.env, ...env };
  for (const k of Object.keys(full)) if (full[k] === null) delete full[k];
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SHIM, ...args], { env: full, timeout: 120_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

async function writeSealedDir(fx) {
  const relDir = path.join(fx.scratch, 'release-sealed');
  await fs.promises.mkdir(relDir, { recursive: true });
  for (const [name, body] of fx.sealed.files) await fs.promises.writeFile(path.join(relDir, name), body);
  assert.ok(!fs.existsSync(path.join(relDir, 'k-office-manifest.json')), 'the hand-out set has no plaintext manifest');
  return relDir;
}

async function serveSealedSet(files, names) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const send = (body, type = 'application/octet-stream') => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    const miss = () => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not published\n'); };
    if (req.url === '/dl/pin') return send(files.get(names.pinName), 'application/json');
    if (req.url === '/dl/manifest') return send(files.get(names.sealedManifestName), 'text/plain');
    if (req.url === '/dl/manifest-key') return send(files.get(names.keyName), 'text/plain');
    const m = /^\/dl\/assets\/(.+)$/.exec(req.url || '');
    if (m) {
      const name = decodeURIComponent(m[1]);
      return files.has(name) ? send(files.get(name), 'text/plain') : miss();
    }
    return miss();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}/dl`, hits, close: () => new Promise((r) => server.close(r)) };
}

test('local sealed dir: full install lands behind both gates; installed bytes hash-match', async () => {
  const fx = await fixture();
  const relDir = await writeSealedDir(fx);
  const r = await runShim({ ...fx.env, K_OFFICE_RELEASE_DIR: relDir }, ['install', '--entitlement', fx.entFile]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /manifest unsealed in memory/);
  assert.match(r.out, /entitlement verified for addon\.k-office/);
  assert.match(r.out, /K Office 9\.9\.9 installed \(v9\.9\.9\)/);
  const landed = await fs.promises.readFile(path.join(fx.env.K_OFFICE_INSTALL_ROOT, 'data.txt'), 'utf8');
  assert.equal(sha256(Buffer.from(landed)), sha256(Buffer.from(FILES['data.txt'])));
});

test('no entitlement: the charge gate refuses (exit 4) before any part asset is fetched', async () => {
  const fx = await fixture();
  const server = await serveSealedSet(fx.sealed.files, fx.sealed.names);
  try {
    const r = await runShim({ ...fx.env, K_OFFICE_DOWNLOAD_BASE: server.base }, ['install']);
    assert.equal(r.code, 4, r.out);
    assert.match(r.out, /REFUSED: no entitlement held for addon\.k-office/);
    assert.deepEqual(server.hits.filter((h) => h.includes('/assets/')), [], 'no part asset was fetched');
    assert.ok(!fs.existsSync(fx.env.K_OFFICE_INSTALL_ROOT), 'nothing was installed');
  } finally { await server.close(); }
});

test('tampered sealed part: refused fatally, nothing installed', async () => {
  const fx = await fixture();
  const relDir = await writeSealedDir(fx);
  const partName = [...fx.sealed.files.keys()].find((n) => n.endsWith('.part-a.scripture'));
  const file = path.join(relDir, partName);
  const lines = (await fs.promises.readFile(file, 'utf8')).split('\n');
  lines[2] = `${lines[2].slice(0, 10)}${lines[2][10] === 'A' ? 'B' : 'A'}${lines[2].slice(11)}`;
  await fs.promises.writeFile(file, lines.join('\n'));
  const r = await runShim({ ...fx.env, K_OFFICE_RELEASE_DIR: relDir }, ['install', '--entitlement', fx.entFile]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /refused: ARMOR_BUNDLE|hash mismatch/);
  assert.ok(!fs.existsSync(fx.env.K_OFFICE_INSTALL_ROOT), 'nothing was installed');
});

test('the sealed command drives the install; the spec never reaches the output', async () => {
  const fx = await fixture();
  const relDir = await writeSealedDir(fx);
  const canary = `CANARY-${Math.random().toString(36).slice(2)}-never-print-me`;
  const envelope = buildSealedCommandEnvelope({
    product: 'k-office',
    spec: { package: '@ronininc/k-office', argv: ['install'], canary },
  });
  const r = await runShim({
    ...fx.env, K_OFFICE_RELEASE_DIR: relDir, K_OFFICE_ENTITLEMENT: fx.entFile,
    RONIN_INSTALL_COMMAND_ENVELOPE: Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url'),
  }, []);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /sealed command; the command is never shown/);
  assert.match(r.out, /K Office 9\.9\.9 installed/);
  assert.ok(!r.out.includes(canary), 'the sealed spec never appears in the output');
  assert.ok(!r.out.includes('npx'), 'no command line is ever materialized');
});
