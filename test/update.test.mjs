import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyUpdate, checkForUpdate, compareVersions, readUpdateConfig, takeUpdateLock, writeUpdateConfig } from '../lib/update.mjs';
import { generateReleaseKeypair, signManifestBytes } from '../lib/release-signing.mjs';

const host = (files) => async (url, opts) => {
  assert.equal(opts.headers.Authorization, 'Bearer k1');
  const body = files[new URL(url).pathname];
  if (body === undefined) return { ok: false, status: 404 };
  return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => String(body), arrayBuffer: async () => Buffer.from(body) };
};

test('versions compare numerically', () => {
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1);
  assert.equal(compareVersions('0.2.1', '0.2.1'), 0);
  assert.equal(compareVersions('0.2', '0.2.1'), -1);
});

test('config: https only, 0600, env wins', () => {
  const d = mkdtempSync(join(tmpdir(), 'km-upd-'));
  assert.throws(() => writeUpdateConfig(d, { url: 'http://x', key: 'k' }));
  writeUpdateConfig(d, { url: 'https://u.example/', key: 'k1' });
  assert.equal(statSync(join(d, 'update.json')).mode & 0o777, 0o600);
  assert.deepEqual(readUpdateConfig(d, {}), { url: 'https://u.example', key: 'k1' });
  assert.deepEqual(readUpdateConfig(d, { KINGMAKER_UPDATE_URL: 'https://e', KINGMAKER_UPDATE_KEY: 'k2' }), { url: 'https://e', key: 'k2' });
});

// ── Installed-provenance fixture ─────────────────────────────────────────────────────────────
// check/apply now decide against the INSTALLED release: a signed receipt in dataDir, the bound
// files of a real .app on disk, and a payload list the payload check verifies deeply. A bare
// check can never report "available" (unknown-provenance) — the fixture below builds the whole
// chain honestly: fixture release keypair, fixture installed manifest (signed, in the receipt),
// fixture app whose bound files and payload files are real bytes with real hashes.
import { mkdirSync, writeFileSync } from 'node:fs';
const BOUND = ['Contents/MacOS/Kingmaker', 'Contents/MacOS/KingmakerEngine', 'Contents/Resources/sol-ghost/payload.json', 'Contents/Info.plist', 'Contents/_CodeSignature/CodeResources'];
const digestOf = (data) => createHash('sha256').update(data).digest('hex');
function releaseManifest({ version, appSha256, engineSha256, createdAt = '2026-01-01T00:00:00.000Z' }) {
  return `${JSON.stringify({ schema: 'kingmaker.release/1', product: 'Kingmaker', version, createdAt, tag: `v${version}`, app: { bundleId: 'com.ronininc.solghost', version, sha256: appSha256 }, engine: { name: 'engine.sh', sha256: engineSha256 } })}\n`;
}
function installedFixture({ version = '0.2.0', appSha256 = 'b'.repeat(64), engineSha256 = 'c'.repeat(64), keypair = generateReleaseKeypair() } = {}) {
  const { publicKeyPem, privateKeyPem } = keypair;
  const dataDir = mkdtempSync(join(tmpdir(), 'km-inst-data-'));
  const appRoot = join(mkdtempSync(join(tmpdir(), 'km-inst-app-')), 'Kingmaker.app');
  const sol = join(appRoot, 'Contents/Resources/sol-ghost');
  const payloadFiles = { 'package.json': `${JSON.stringify({ version })}\n`, 'bin/kingmaker': '#!/bin/bash\ntrue\n', 'lib/cli.mjs': '// fixture\n' };
  for (const [rel, content] of Object.entries(payloadFiles)) { mkdirSync(join(sol, rel, '..'), { recursive: true }); writeFileSync(join(sol, rel), content); }
  const payload = `${JSON.stringify({ schema: 'kingmaker.payload/1', version, count: 3, files: Object.entries(payloadFiles).map(([path, c]) => ({ path, size: Buffer.byteLength(c), sha256: digestOf(c) })) }, null, 1)}\n`;
  const bound = { 'Contents/MacOS/Kingmaker': 'KM-BIN', 'Contents/MacOS/KingmakerEngine': 'KM-ENGINE', 'Contents/Resources/sol-ghost/payload.json': payload, 'Contents/Info.plist': '<plist/>', 'Contents/_CodeSignature/CodeResources': '<xml/>' };
  for (const [rel, content] of Object.entries(bound)) { mkdirSync(join(appRoot, rel, '..'), { recursive: true }); writeFileSync(join(appRoot, rel), content); }
  const manifest = releaseManifest({ version, appSha256, engineSha256 });
  const receipt = { schema: 'kingmaker.installed-release/1', files: Object.fromEntries(Object.entries(bound).map(([rel, c]) => [rel, digestOf(c)])), manifest: Buffer.from(manifest).toString('base64'), signature: signManifestBytes(Buffer.from(manifest), privateKeyPem) };
  writeFileSync(join(dataDir, 'installed-release.json'), JSON.stringify(receipt));
  return { dataDir, appRoot, publicKeyPem, verifyInstalledImpl: () => true };
}

test('check: newer is available, same is not', async () => {
  // One fixture keypair signs BOTH the installed receipt's manifest and the candidate's:
  // installedRelease authenticates the receipt against the same public key the check receives.
  const keypair = generateReleaseKeypair();
  const inst = installedFixture({ version: '0.2.0', keypair });
  const candManifest = releaseManifest({ version: '0.2.1', appSha256: 'd'.repeat(64), engineSha256: 'e'.repeat(64), createdAt: '2026-02-01T00:00:00.000Z' });
  const candSig = signManifestBytes(Buffer.from(candManifest), keypair.privateKeyPem);
  const f = host({ '/latest.json': '{"version":"0.2.1","tag":"v0.2.1"}', '/v0.2.1/kingmaker-manifest.json': candManifest, '/v0.2.1/kingmaker-manifest.json.sig': candSig });
  const opts = { fetchImpl: f, publicKeyPem: keypair.publicKeyPem, dataDir: inst.dataDir, appRoot: inst.appRoot, verifyInstalledImpl: inst.verifyInstalledImpl };
  assert.equal((await checkForUpdate({ url: 'https://u', key: 'k1' }, { current: '0.2.0', ...opts })).available, true, 'installed 0.2.0 (provenance verified) + signed candidate 0.2.1: upgrade available');
  assert.equal((await checkForUpdate({ url: 'https://u', key: 'k1' }, { current: '0.2.1', ...opts })).available, false, 'running 0.2.1 with a 0.2.0 receipt: provenance does not cover this build, never available');
  assert.equal((await checkForUpdate({ url: 'https://u', key: 'k1' }, { current: '0.2.0', fetchImpl: f, publicKeyPem: keypair.publicKeyPem })).available, false, 'a bare check with no installed provenance can never report available');
});

test('apply: authenticates the signed manifest, pins the engine to it, runs detached with the key in env', async () => {
  const home = mkdtempSync(join(tmpdir(), 'km-home-'));
  // Rebuilt fixture (fleet remainder, 2026-11-05): apply now binds the offer to the checked
  // manifest (offer.manifestSha256) and decides against the INSTALLED release's provenance
  // before any engine check, so the fixture carries the full chain — one keypair signs the
  // installed receipt (0.2.0) and the candidate manifest (0.2.1), the offer carries the
  // candidate's manifest hash, and `current` is the receipt's version. Every refusal below
  // is then reached at the gate it names, with only that gate broken.
  const keypair = generateReleaseKeypair();
  const { publicKeyPem } = keypair;
  const inst = installedFixture({ version: '0.2.0', keypair });
  const engine = '#!/bin/bash\necho ok\n';
  const sha = createHash('sha256').update(engine).digest('hex');
  const manifest = releaseManifest({ version: '0.2.1', appSha256: 'd'.repeat(64), engineSha256: sha, createdAt: '2026-02-01T00:00:00.000Z' });
  const sig = signManifestBytes(Buffer.from(manifest), keypair.privateKeyPem);
  const offer = { tag: 'v0.2.1', manifestSha256: digestOf(manifest) };
  const cfg = { url: 'https://u', key: 'k1' };
  // Both layers: the manifest signed by the offline key, and the engine signed by the pinned Kingmaker Release certificate.
  const pin = { sha1: 'A'.repeat(40) };
  const verifyImpl = (file, sigFile, sha1) => sha1 === pin.sha1 && readFileSync(sigFile, 'utf8') === 'ENGINE-SIG';
  const files = { '/v0.2.1/engine.sh': engine, '/v0.2.1/engine.sh.sig': 'ENGINE-SIG', '/v0.2.1/kingmaker-manifest.json': manifest, '/v0.2.1/kingmaker-manifest.json.sig': sig };
  const opts = { dataDir: inst.dataDir, appRoot: inst.appRoot, verifyInstalledImpl: inst.verifyInstalledImpl, current: '0.2.0', wakeWord: 'Nova', fetchImpl: host(files), home, publicKeyPem, pin, verifyImpl };

  // An engine without the Kingmaker Release signature, or with a bad one, is refused even under a good manifest.
  const { '/v0.2.1/engine.sh.sig': _drop, ...noEngineSig } = files;
  await assert.rejects(applyUpdate(cfg, offer, { ...opts, fetchImpl: host(noEngineSig) }), /not signed by the Kingmaker Release certificate/);
  await assert.rejects(applyUpdate(cfg, offer, { ...opts, fetchImpl: host({ ...files, '/v0.2.1/engine.sh.sig': 'FORGED' }) }), /not signed by the Kingmaker Release certificate/);

  // An unsigned release is refused (no .sig served).
  await assert.rejects(applyUpdate(cfg, offer, { ...opts, fetchImpl: host({ '/v0.2.1/engine.sh': engine, '/v0.2.1/kingmaker-manifest.json': manifest }) }), /not signed/);
  // A tampered manifest (signature no longer matches) is refused.
  await assert.rejects(applyUpdate(cfg, offer, { ...opts, fetchImpl: host({ ...files, '/v0.2.1/kingmaker-manifest.json': manifest.replace('v0.2.1', 'v9.9.9') }) }), /not signed/);
  // An engine that doesn't match the signed manifest's pinned hash is refused.
  await assert.rejects(applyUpdate(cfg, offer, { ...opts, fetchImpl: host({ ...files, '/v0.2.1/engine.sh': '#!/bin/bash\necho evil\n' }) }), /does not match the signed manifest/);

  // The good path: runs detached, key in env (never on the command line), with --require-signed and the pinned key.
  let call;
  const spawnImpl = (cmd, args, o) => { call = { cmd, args, o }; return { unref() {} }; };
  const r = await applyUpdate(cfg, offer, { ...opts, spawnImpl });
  assert.equal(call.o.env.KINGMAKER_EXPECT_LEAF, pin.sha1, 'the pin rides into the engine');
  assert.equal(r.started, true);
  assert.equal(call.o.detached, true);
  assert.equal(call.o.env.KINGMAKER_UPDATE_KEY, 'k1');
  assert.ok(!call.args.includes('k1'), 'the key never goes on the command line');
  assert.deepEqual(call.args.slice(1, 5), ['--wake-word', 'Nova', '--base-url', 'https://u/v0.2.1']);
  assert.ok(call.args.includes('--require-signed'), 'the engine is told to require a signature too');
  assert.equal(readFileSync(call.args[0], 'utf8'), engine);
});

test('lock: one update at a time, stale lock released', () => {
  const d = mkdtempSync(join(tmpdir(), 'km-lock-'));
  assert.equal(takeUpdateLock(d, { now: 1000 }), true);
  assert.equal(takeUpdateLock(d, { now: 2000 }), false);
  assert.equal(takeUpdateLock(d, { now: 1000 + 3 * 3600 * 1000 }), true);
});
