// test/sealed-install.test.mjs — the sealed lane (download-path build, 2026-10-29).
//
// Pins:
//   1. a local release dir carrying ONLY the sealed set (pin + sealed
//      manifest + key + sealed parts, no plaintext manifest or parts)
//      resolves: the manifest unseals in memory and a dry run verifies the
//      unit + every file hash against it;
//   2. the CRM download path shape, served by a local fixture server
//      (/pin, /manifest, /manifest-key, /assets/<name>): a FULL install
//      runs fetch → unseal → install, and the installed bytes hash-match
//      the plaintext originals; the server only ever serves .scripture
//      assets;
//   3. a tampered sealed part is refused fatally (the package open fails),
//      and nothing is installed;
//   4. Gate 1 (device binding) refuses a wrong device BEFORE any part
//      asset is fetched — the server sees metadata requests only;
//   5. the sealed command: an envelope in the env drives the install with
//      its steps executed internally; the sealed spec's canary never
//      appears in the output, and an envelope naming another package is
//      refused.
// Fixture identities only (test/fixture-armor.mjs); nothing here touches
// a real signer, a real release, or the network beyond 127.0.0.1.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { openSealedWithPin, parsePin } from '../bin/armor-open.mjs';
import { buildSealedCommandEnvelope, buildSealedFixtureSet } from './fixture-armor.mjs';

const execFileP = promisify(execFile);
const SHIM = path.join(import.meta.dirname, '..', 'bin', 'install.mjs');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function runShim(env, args = ['install', '--dry-run']) {
  const full = { ...process.env, ...env };
  for (const k of Object.keys(full)) if (full[k] === null) delete full[k];
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SHIM, ...args], { env: full, timeout: 300_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

const HELLO = 'hello kingmaker, sealed\n';
const INSTALL_SH = [
  '#!/bin/sh',
  'set -e',
  'dest="$HOME/.local/share/kingmaker-engine"',
  'mkdir -p "$dest"',
  'cp hello.txt install.sh "$dest"/',
  '',
].join('\n');

/** The synthetic unit + its manifest, split into two parts at 2048 bytes. */
async function buildUnit(scratch, manifestExtra = {}) {
  const tree = path.join(scratch, 'tree', 'sol-ghost');
  await fs.promises.mkdir(tree, { recursive: true });
  await fs.promises.writeFile(path.join(tree, 'install.sh'), INSTALL_SH);
  await fs.promises.writeFile(path.join(tree, 'hello.txt'), HELLO);
  const tarPath = path.join(scratch, 'unit.tar');
  await execFileP('tar', ['-cf', tarPath, '-C', path.join(scratch, 'tree'), 'sol-ghost']);
  const tarBuf = await fs.promises.readFile(tarPath);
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
  const partSize = 2048;
  const partBytes = [
    { name: 'unit.tar.part-aa', bytes: tarBuf.subarray(0, partSize) },
    { name: 'unit.tar.part-ab', bytes: tarBuf.subarray(partSize) },
  ];
  const unit = {
    file: 'unit.tar', size: tarBuf.length, sha256: sha256(tarBuf), partSize,
    parts: partBytes.map((p) => ({ name: p.name, size: p.bytes.length, sha256: sha256(p.bytes) })),
  };
  const manifest = {
    schema: 'kingmaker.release/1', tag: 'v9.9.9-sealed', version: '9.9.9',
    units: { linux: unit, macos: unit },
    files: rows.flatMap((r) => [{ ...r, unit: 'linux' }, { ...r, unit: 'macos' }]),
    ...manifestExtra,
  };
  return { manifest, partBytes };
}

/** The fixture CRM download path: the sealed set behind the route shape. */
async function serveSealedSet(files, { tamper = null } = {}) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const send = (body, type = 'application/octet-stream') => {
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    };
    const miss = () => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not published\n'); };
    if (req.url === '/download/kingmaker-release/pin') return send(files.get('kingmaker-manifest-pin.json'), 'application/json');
    if (req.url === '/download/kingmaker-release/manifest') return send(files.get('kingmaker-manifest.json.scripture'), 'text/plain');
    if (req.url === '/download/kingmaker-release/manifest-key') return send(files.get('kingmaker-manifest.key.scripture'), 'text/plain');
    const m = /^\/download\/kingmaker-release\/assets\/(.+)$/.exec(req.url || '');
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (!files.has(name)) return miss();
      let body = files.get(name);
      if (tamper === name) {
        const lines = String(body).split('\n');
        lines[2] = `${lines[2].slice(0, 10)}${lines[2][10] === 'A' ? 'B' : 'A'}${lines[2].slice(11)}`;
        body = lines.join('\n');
      }
      return send(body, 'text/plain');
    }
    return miss();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/download/kingmaker-release`;
  return { base, hits, close: () => new Promise((r) => server.close(r)) };
}

test('opener: a fixture-sealed part opens through the pin bootstrap; a garbage pin is refused', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-unit-'));
  const { manifest, partBytes } = await buildUnit(scratch);
  const { files, pin } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const opened = openSealedWithPin({
    sealedText: files.get('unit.tar.part-aa.scripture'),
    escrowText: files.get('kingmaker-manifest.key.scripture'),
    pin,
  });
  assert.ok(opened.plaintext.equals(partBytes[0].bytes));
  assert.throws(() => parsePin('{"schema":"nope"}'), /not a kingmaker\.release-manifest-pin\/1/);
});

test('local sealed dir: manifest + parts unseal in memory; dry run verifies every hash', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-local-'));
  const { manifest, partBytes } = await buildUnit(scratch);
  const { files } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const relDir = path.join(scratch, 'release');
  await fs.promises.mkdir(relDir, { recursive: true });
  for (const [name, body] of files) await fs.promises.writeFile(path.join(relDir, name), body);
  // The hand-out set carries no plaintext manifest and no plaintext parts.
  assert.ok(!fs.existsSync(path.join(relDir, 'kingmaker-manifest.json')));
  assert.ok(!fs.existsSync(path.join(relDir, 'unit.tar.part-aa')));
  for (const platform of ['linux', 'darwin']) {
    const home = path.join(scratch, `home-${platform}`);
    const r = await runShim({ KINGMAKER_PLATFORM: platform, KINGMAKER_RELEASE_DIR: relDir, KINGMAKER_HOME: home, KINGMAKER_DOWNLOAD_BASE: null });
    assert.equal(r.code, 0, `${platform}: ${r.out}`);
    assert.match(r.out, /manifest unsealed in memory/);
    assert.match(r.out, /unsealed .* in memory; hash verified against the release manifest/);
    assert.match(r.out, /all 2 file hashes verified/);
    assert.ok(!fs.existsSync(path.join(home, 'install-state.json')), 'a dry run writes no install state');
  }
});

test('CRM fixture server: full install — fetch, gates, unseal, installed bytes hash-match', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-crm-'));
  const { manifest, partBytes } = await buildUnit(scratch);
  const { files } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const server = await serveSealedSet(files);
  try {
    const home = path.join(scratch, 'home');
    const r = await runShim({
      KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: null,
      KINGMAKER_DOWNLOAD_BASE: server.base, KINGMAKER_HOME: path.join(home, '.kingmaker'), HOME: home,
    }, ['install']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /travels sealed/);
    assert.match(r.out, /Kingmaker 9\.9\.9 installed \(v9\.9\.9-sealed\)/);
    const installed = await fs.promises.readFile(path.join(home, '.local', 'share', 'kingmaker-engine', 'hello.txt'));
    assert.equal(sha256(installed), sha256(Buffer.from(HELLO)), 'the installed file is byte-identical to the plaintext original');
    const state = JSON.parse(await fs.promises.readFile(path.join(home, '.kingmaker', 'install-state.json'), 'utf8'));
    assert.equal(state.tag, 'v9.9.9-sealed');
    const assetHits = server.hits.filter((h) => h.includes('/assets/'));
    assert.deepEqual(assetHits.sort(), [
      '/download/kingmaker-release/assets/unit.tar.part-aa.scripture',
      '/download/kingmaker-release/assets/unit.tar.part-ab.scripture',
    ]);
    assert.ok(!server.hits.some((h) => h.includes('kingmaker-manifest.json') && !h.includes('.scripture') && !h.includes('-pin')),
      'no plaintext manifest was ever served');
  } finally { await server.close(); }
});

test('tampered sealed part: refused fatally, nothing installed', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-tamper-'));
  const { manifest, partBytes } = await buildUnit(scratch);
  const { files } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const server = await serveSealedSet(files, { tamper: 'unit.tar.part-ab.scripture' });
  try {
    const home = path.join(scratch, 'home');
    const r = await runShim({
      KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: null,
      KINGMAKER_DOWNLOAD_BASE: server.base, KINGMAKER_HOME: path.join(home, '.kingmaker'), HOME: home,
    }, ['install', '--dry-run']);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /refused: ARMOR_BUNDLE|hash mismatch/);
    assert.ok(!fs.existsSync(path.join(home, '.kingmaker', 'install-state.json')));
  } finally { await server.close(); }
});

test('Gate 1: a device-bound sealed release refuses the wrong device before any part is fetched', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-gate-'));
  const boundHash = sha256(Buffer.from('the-right-device'));
  const { manifest, partBytes } = await buildUnit(scratch, { deviceBinding: { deviceHash: boundHash } });
  const { files } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const server = await serveSealedSet(files);
  try {
    const recordPath = path.join(scratch, 'device.json');
    await fs.promises.writeFile(recordPath, JSON.stringify({
      schema: 'kingmaker.device/1', deviceId: 'fixture-device',
      deviceHash: sha256(Buffer.from('a-different-device')), signerFp: null, issuedAt: null,
    }));
    const home = path.join(scratch, 'home');
    const r = await runShim({
      KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: null, KINGMAKER_DOWNLOAD_BASE: server.base,
      KINGMAKER_HOME: path.join(home, '.kingmaker'), HOME: home, KINGMAKER_DEVICE_RECORD: recordPath,
    }, ['install', '--dry-run']);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /device hash mismatch/);
    assert.deepEqual(server.hits.filter((h) => h.includes('/assets/')), [], 'no part asset was fetched');
  } finally { await server.close(); }
});

test('the sealed command: the envelope drives the install; the spec never reaches the output', async () => {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'km-sealed-cmd-'));
  const { manifest, partBytes } = await buildUnit(scratch);
  const { files } = buildSealedFixtureSet({ manifest, parts: partBytes });
  const server = await serveSealedSet(files);
  try {
    const canary = `CANARY-${Math.random().toString(36).slice(2)}-never-print-me`;
    const envelope = buildSealedCommandEnvelope({
      product: 'kingmaker',
      spec: { package: '@ronininc/kingmaker', argv: ['install', '--dry-run'], canary },
    });
    const carried = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
    const home = path.join(scratch, 'home');
    const r = await runShim({
      KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: null, KINGMAKER_DOWNLOAD_BASE: server.base,
      KINGMAKER_HOME: path.join(home, '.kingmaker'), HOME: home, RONIN_INSTALL_COMMAND_ENVELOPE: carried,
    }, []);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /sealed command; the command is never shown/);
    assert.match(r.out, /dry run OK/);
    assert.ok(!r.out.includes(canary), 'the sealed spec never appears in the output');
    assert.ok(!r.out.includes('npx'), 'no command line is ever materialized');

    const foreign = buildSealedCommandEnvelope({
      product: 'k-office',
      spec: { package: '@ronininc/k-office', argv: ['install', '--dry-run'] },
    });
    const r2 = await runShim({
      KINGMAKER_PLATFORM: 'linux', KINGMAKER_RELEASE_DIR: null, KINGMAKER_DOWNLOAD_BASE: server.base,
      KINGMAKER_HOME: path.join(home, '.kingmaker'), HOME: home,
      RONIN_INSTALL_COMMAND_ENVELOPE: Buffer.from(JSON.stringify(foreign), 'utf8').toString('base64url'),
    }, []);
    assert.notEqual(r2.code, 0, r2.out);
    assert.match(r2.out, /names @ronininc\/k-office, not @ronininc\/kingmaker — refused/);
  } finally { await server.close(); }
});
