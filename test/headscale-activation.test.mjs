// test/headscale-activation.test.mjs — program item 16 (lib/headscale.mjs): the family mesh control
// plane, provisioned at activation on the ORIGIN installation. The invariants under test are the
// doctrine, not the mechanics: no VPS (the control plane lives in the install's own state dir), the
// origin is node #1, enrollment keys are scoped + expirable and minted by Kingmaker only, activation is
// a byte-stable no-op the second time, drift is refused rather than repaired, and the binary's absence
// is a named stub — never a faked control plane. All CLI traffic runs against a FAKE binary
// (test/helpers/fake-headscale.mjs) that mints only clearly-fake keys; fixtures use throwaway state
// dirs, and no real signer or key material exists anywhere in this file.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import {
  ENROLL_CAPS, HEADSCALE_ACQUISITION_STUB, MAX_ENROLL_MINUTES, acquireHeadscaleBinary, activateHeadscale,
  buildHeadscaleConfig, createHeadscaleCli, headscalePaths, headscalePlatformKey, meshStatus, openMeshKeyStore,
  resolveHeadscaleBinary, startHeadscaleProcess, superviseHeadscale,
} from '../lib/headscale.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');

/** A fixture install: a throwaway state dir + the fake binary, wired through env like a real install. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'headscale-'));
  const stateDir = join(root, 'state');
  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const bin = join(binDir, 'headscale');
  copyFileSync(new URL('./helpers/fake-headscale.mjs', import.meta.url), bin);
  chmodSync(bin, 0o755);
  const fakeState = join(root, 'fake-state.json');
  const calls = join(root, 'fake-calls.log');
  const env = { PATH: process.env.PATH, KINGMAKER_HEADSCALE_BIN: bin, FAKE_HEADSCALE_STATE: fakeState, FAKE_HEADSCALE_CALLS: calls };
  const fake = () => JSON.parse(readFileSync(fakeState, 'utf8'));
  const callCount = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).length : 0);
  return { root, stateDir, bin, env, fake, callCount, calls };
}

/** Every file under `dir`, relative path → sha256. The byte-stability witness. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, name.name);
      if (name.isDirectory()) walk(f);
      else out[relative(dir, f)] = sha(readFileSync(f));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

test('config: generated under the install state dir, local-first, no machine hardcoded', () => {
  const { stateDir } = fixture();
  const cfg = buildHeadscaleConfig({ stateDir });
  const p = headscalePaths(stateDir);
  assert.ok(cfg.includes('listen_addr: "127.0.0.1:8080"'), 'listens on loopback at activation');
  assert.ok(cfg.includes('server_url: "http://127.0.0.1:8080"'), 'the server is the origin itself');
  assert.ok(cfg.includes(`path: ${JSON.stringify(p.db)}`), 'the db lives in the install state tree');
  assert.ok(cfg.includes(`private_key_path: ${JSON.stringify(p.noiseKey)}`), 'the noise key lives in the install state tree');
  assert.ok(cfg.includes('urls: []'), 'no third-party DERP map is fetched, ever');
  assert.ok(cfg.includes('enabled: true'), 'the embedded DERP server is on — on the origin itself (the pinned release refuses an empty DERP map)');
  assert.ok(cfg.includes('region_code: "kingmaker"'), 'the one DERP region is the origin');
  assert.ok(cfg.includes('stun_listen_addr: "127.0.0.1:3478"'), 'STUN listens on loopback at activation, like everything else');
  assert.ok(cfg.includes(`private_key_path: ${JSON.stringify(p.derpKey)}`), 'the DERP key lives in the install state tree');
  assert.ok(cfg.includes('override_local_dns: false'), 'local DNS is never overridden — no third-party nameservers are named');
  assert.ok(!cfg.includes('/Users/') && !cfg.includes('/home/'), 'no dev machine path is baked in');
  const custom = buildHeadscaleConfig({ stateDir, port: 9999, serverUrl: 'http://origin.lan:9999' });
  assert.ok(custom.includes('listen_addr: "127.0.0.1:9999"') && custom.includes('server_url: "http://origin.lan:9999"'), 'port and server URL are parameters');
  assert.equal(buildHeadscaleConfig({ stateDir }), cfg, 'same inputs, same bytes (no timestamps)');
});

test('activation: provisions the state tree and enrolls the origin as node #1 (fake binary)', async () => {
  const f = fixture();
  const r = await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.completedBootstrap, true);
  assert.deepEqual(r.stubbed, []);
  const p = headscalePaths(f.stateDir);
  assert.ok(existsSync(p.config) && existsSync(p.record) && existsSync(p.keys) && existsSync(p.ledger));
  assert.equal(statSync(p.dir).mode & 0o077, 0, 'the mesh dir is owner-only');
  assert.equal(statSync(p.config).mode & 0o077, 0, 'the config is owner-only');
  assert.equal(sha(readFileSync(p.config, 'utf8')), r.record.configSha256, 'the record pins the config bytes');
  assert.equal(r.record.bootstrap, 'complete');
  assert.equal(r.record.origin.node, 1, 'the origin is node #1');
  assert.equal(r.record.origin.user, 'origin');
  assert.ok(r.record.origin.keyJti, 'node #1 holds an enrollment key minted at activation');
  assert.deepEqual(f.fake().users, ['origin'], 'the origin user was created through the CLI');
  assert.equal(f.fake().keys, 1, 'exactly one key was minted — node #1\'s');
  const keysText = readFileSync(p.keys, 'utf8');
  assert.ok(!keysText.includes('hskey-auth-FAKE'), 'the key string itself is never stored');
  assert.ok(!readFileSync(p.record, 'utf8').includes('hskey-auth-FAKE'), 'nor is it in the activation record');
  const status = meshStatus(f.stateDir);
  assert.equal(status.active, true);
  assert.equal(status.keys.length, 1);
  assert.deepEqual(status.keys[0].caps, [...ENROLL_CAPS]);
  assert.equal(status.keys[0].state, 'active');
});

test('activation: the second run is a byte-stable no-op — nothing rewritten, nothing re-minted', async () => {
  const f = fixture();
  await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  const before = snapshot(f.stateDir);
  const callsBefore = f.callCount();
  const r = await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.deepEqual(snapshot(f.stateDir), before, 'every byte in the state tree is identical');
  assert.equal(f.callCount(), callsBefore, 'the CLI was not touched again');
  assert.equal(f.fake().keys, 1, 'no key was re-minted or rotated');
});

test('activation without a binary: provisions, names the stub, and bootstraps later without touching the config', async () => {
  const f = fixture();
  const bareEnv = { PATH: process.env.PATH };
  const r1 = await activateHeadscale({ stateDir: f.stateDir, env: bareEnv, payloadRoot: f.root });
  assert.equal(r1.ok, true);
  assert.equal(r1.record.bootstrap, 'pending-binary');
  assert.equal(r1.record.origin.keyJti, null, 'no node #1 key is claimed without a binary to mint it');
  assert.ok(r1.stubbed.includes(HEADSCALE_ACQUISITION_STUB.name), 'the acquisition stub is named in the result');
  assert.equal(acquireHeadscaleBinary({ env: bareEnv, payloadRoot: f.root }).ok, false);
  const configBytes = readFileSync(headscalePaths(f.stateDir).config, 'utf8');
  const r2 = await activateHeadscale({ stateDir: f.stateDir, env: f.env, payloadRoot: f.root });
  assert.equal(r2.ok, true);
  assert.equal(r2.completedBootstrap, true, 'the bootstrap completes on the first activation that finds a binary');
  assert.equal(r2.record.bootstrap, 'complete');
  assert.ok(r2.record.origin.keyJti);
  assert.equal(readFileSync(headscalePaths(f.stateDir).config, 'utf8'), configBytes, 'the provisioned config was not rewritten');
  const resolved = resolveHeadscaleBinary({ env: f.env });
  assert.equal(resolved.source, 'env');
});

/** A fixture payload root carrying a pin record + fake binaries as the "vendored" assets for the
 *  given platform keys. The pin's hashes are computed from the asset bytes, exactly as the real
 *  acquisition script generates them. */
function vendoredFixture(platformKeys) {
  const root = mkdtempSync(join(tmpdir(), 'headscale-vendor-'));
  const payloadRoot = join(root, 'payload');
  const vdir = join(payloadRoot, 'vendor', 'headscale');
  mkdirSync(vdir, { recursive: true });
  const platforms = {};
  for (const key of platformKeys) {
    const file = `headscale-${key}`;
    copyFileSync(new URL('./helpers/fake-headscale.mjs', import.meta.url), join(vdir, file));
    chmodSync(join(vdir, file), 0o755);
    const bytes = readFileSync(join(vdir, file));
    platforms[key] = { file, upstreamAsset: 'fake-asset', size: bytes.length, sha256: sha(bytes) };
  }
  writeFileSync(join(vdir, 'pin.json'), `${JSON.stringify({
    schema: 'kingmaker.headscale-pin/1', name: 'headscale', version: '0.0.0-fake',
    release: 'fixture', checksums: { file: 'checksums.txt', sha256: sha('fixture') }, platforms,
  }, null, 2)}\n`);
  const stateDir = join(root, 'state');
  const fakeState = join(root, 'fake-state.json');
  const env = { PATH: process.env.PATH, FAKE_HEADSCALE_STATE: fakeState, FAKE_HEADSCALE_CALLS: join(root, 'fake-calls.log') };
  const fake = () => JSON.parse(readFileSync(fakeState, 'utf8'));
  return { root, payloadRoot, vdir, stateDir, env, fake, platforms };
}

test('vendored binary: activation resolves this platform’s asset and records the pin it verified against', async () => {
  const key = headscalePlatformKey();
  const f = vendoredFixture([key]);
  const r = await activateHeadscale({ stateDir: f.stateDir, env: f.env, payloadRoot: f.payloadRoot });
  assert.equal(r.ok, true);
  assert.equal(r.completedBootstrap, true);
  assert.equal(r.record.bootstrap, 'complete');
  assert.equal(r.record.binary.source, 'vendor');
  assert.equal(r.record.binary.platform, key);
  assert.equal(r.record.binary.version, '0.0.0-fake');
  assert.equal(r.record.binary.sha256, f.platforms[key].sha256, 'the record carries the pin hash of the asset it ran');
  assert.deepEqual(r.record.binaryPin, { version: '0.0.0-fake', platforms: { [key]: f.platforms[key].sha256 } });
  assert.equal(r.record.pendingPlatform, null);
  assert.deepEqual(f.fake().users, ['origin'], 'the bootstrap ran through the vendored asset');
  const before = snapshot(f.stateDir);
  const r2 = await activateHeadscale({ stateDir: f.stateDir, env: f.env, payloadRoot: f.payloadRoot });
  assert.equal(r2.changed, false);
  assert.deepEqual(snapshot(f.stateDir), before, 're-activation against the vendored binary is still a byte-stable no-op');
});

test('vendored binary: bytes that no longer match the pin are refused, never run', async () => {
  const key = headscalePlatformKey();
  const f = vendoredFixture([key]);
  const asset = join(f.vdir, `headscale-${key}`);
  writeFileSync(asset, `${readFileSync(asset, 'utf8')}// tampered\n`);
  const r = await activateHeadscale({ stateDir: f.stateDir, env: f.env, payloadRoot: f.payloadRoot });
  assert.equal(r.ok, false);
  assert.match(r.reason, /fails its pin/);
  assert.equal(existsSync(headscalePaths(f.stateDir).record), false, 'nothing was provisioned or bootstrapped off a failed pin');
});

test('unvendored platform: pending-binary names the platform, with the vendored platforms listed beside it', async () => {
  const key = headscalePlatformKey();
  const f = vendoredFixture(['plan9-arm64']);
  const acq = acquireHeadscaleBinary({ env: { PATH: process.env.PATH }, payloadRoot: f.payloadRoot });
  assert.equal(acq.ok, false);
  assert.equal(acq.platform, key, 'the pending platform is this one, named');
  assert.deepEqual(acq.vendoredPlatforms, ['plan9-arm64']);
  assert.equal(acq.version, '0.0.0-fake');
  const r = await activateHeadscale({ stateDir: f.stateDir, env: { PATH: process.env.PATH }, payloadRoot: f.payloadRoot });
  assert.equal(r.ok, true);
  assert.equal(r.record.bootstrap, 'pending-binary');
  assert.equal(r.record.pendingPlatform, key);
  assert.deepEqual(r.record.vendoredPlatforms, ['plan9-arm64']);
  assert.equal(r.record.binaryPin.platforms['plan9-arm64'], f.platforms['plan9-arm64'].sha256);
  assert.equal(r.record.origin.keyJti, null, 'no node #1 key is claimed for a pending platform');
});

test('activation: a config that drifts from the record is refused, never rewritten or re-minted over', async () => {
  const f = fixture();
  await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  const p = headscalePaths(f.stateDir);
  const drifted = `${readFileSync(p.config, 'utf8')}# tampered\n`;
  writeFileSync(p.config, drifted);
  const r = await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  assert.equal(r.ok, false);
  assert.match(r.reason, /drift/);
  assert.equal(readFileSync(p.config, 'utf8'), drifted, 'the drifted bytes stand — activation repaired nothing silently');
  assert.equal(f.fake().keys, 1, 'and no key moved');
});

test('enrollment keys: Kingmaker-only, join-scoped, expirable, revocable — the office token patterns', async () => {
  const f = fixture();
  await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  const p = headscalePaths(f.stateDir);
  const cli = createHeadscaleCli({ binary: f.bin, configPath: p.config, env: f.env });
  let clock = 1_800_000_000_000;
  const store = openMeshKeyStore(p.dir, { now: () => clock });
  await assert.rejects(store.mint({ cli, label: 'phone', mintedBy: 'claude' }), /only Kingmaker mints/);
  await assert.rejects(store.mint({ cli, label: 'phone', capabilities: ['mesh:execute'], mintedBy: 'kingmaker' }), /never executes/);
  await assert.rejects(store.mint({ cli, label: 'phone', capabilities: ['crm:read'], mintedBy: 'kingmaker' }), /outside the enrollment scope/);
  const { key, claims } = await store.mint({ cli, label: 'Robbie\'s phone', minutes: 60, mintedBy: 'kingmaker' });
  assert.ok(key.startsWith('hskey-auth-FAKE'), 'the fake binary mints only fake keys (fixture hygiene)');
  assert.deepEqual(claims.caps, ['mesh:join'], 'the scope is join, and only join');
  assert.equal(claims.exp - claims.iat, 60 * 60_000, 'the expiry is the asked duration');
  const clamped = await store.mint({ cli, label: 'laptop', minutes: 999_999, mintedBy: 'kingmaker' });
  assert.equal(clamped.claims.exp - clamped.claims.iat, MAX_ENROLL_MINUTES * 60_000, 'duration clamps to the maximum');
  assert.equal(store.verifyRecord(claims.jti, { capability: 'mesh:join' }).ok, true);
  assert.equal(store.verifyRecord(claims.jti, { capability: 'mesh:execute' }).ok, false, 'verify fails closed on scope');
  assert.equal(store.verifyRecord('never-minted').ok, false, 'and on unknown keys');
  clock = claims.exp + 1;
  assert.equal(store.verifyRecord(claims.jti).reason, 'enrollment key expired', 'an expired key verifies as nothing');
  assert.equal(store.listKeys().find((k) => k.jti === claims.jti).state, 'expired');
  assert.equal(store.revoke(clamped.claims.jti), true);
  assert.equal(store.verifyRecord(clamped.claims.jti).reason, 'enrollment key revoked');
  assert.equal(store.revoke(clamped.claims.jti), false, 'a second revoke is a no-op');
});

const until = async (fn, ms = 5_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); }
  return fn();
};

test('supervision: a killed control plane respawns under the tree policy; an intentional stop is final', async () => {
  const f = fixture();
  await activateHeadscale({ stateDir: f.stateDir, env: f.env });
  const events = [];
  const first = startHeadscaleProcess({ binary: f.bin, stateDir: f.stateDir, env: f.env });
  await first.ready;
  const supervisor = superviseHeadscale(first, {
    binary: f.bin, stateDir: f.stateDir, env: f.env,
    schedule: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    onEvent: (name) => events.push(name),
  });
  // The bootstrap served briefly itself during activation (the pinned CLI administers a running
  // server), so the counts here are relative to the serve this test started.
  const servesAtStart = f.fake().serves;
  first.child.kill('SIGKILL');
  assert.equal(await until(() => events.includes('recovered')), true, 'the supervisor brought it back');
  assert.equal(f.fake().serves, servesAtStart + 1, 'exactly one respawn');
  await supervisor.stop();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(f.fake().serves, servesAtStart + 1, 'no respawn follows an intentional stop');
  assert.ok(!events.includes('gave_up'));
});
