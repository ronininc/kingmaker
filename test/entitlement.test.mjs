// test/entitlement.test.mjs — the charge gate's verifier (lib/entitlement.mjs): the Phase 4 pattern,
// exercised with test keys. An entitlement is a signed, expiring, revocable grant bound to ONE
// installation — anything else is a refusal, and revocation fails closed.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { K_OFFICE_SKU, entitlementId, verifyOfficeEntitlement } from '../lib/entitlement.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const INSTALL = { installId: 'install-abc', deviceSha256: 'd'.repeat(64) };
const claims = (over = {}) => ({
  sku: K_OFFICE_SKU,
  installId: INSTALL.installId,
  deviceSha256: INSTALL.deviceSha256,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  order: 'order-1',
  ...over,
});
const mintEnt = (c, key = privateKey) => {
  const payload = JSON.stringify(c);
  const sig = cryptoSign('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'der' }).toString('base64');
  return { payload, sig, alg: 'ES256' };
};
const dir = () => mkdtempSync(join(tmpdir(), 'k-office-ent-'));
const opts = (over = {}) => ({ certKeyPem: pubPem, dir: dir(), install: INSTALL, isRevoked: async () => false, ...over });

test('a valid entitlement verifies: signature, sku, installation binding, expiry, revocation', async () => {
  const v = await verifyOfficeEntitlement(mintEnt(claims()), opts());
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.claims.sku, K_OFFICE_SKU);
  assert.equal(entitlementId(v.claims), 'order-1');
});

test('missing, forged, and tampered entitlements are refused', async () => {
  assert.equal((await verifyOfficeEntitlement(null, opts())).ok, false, 'nothing held is refused');
  assert.equal((await verifyOfficeEntitlement({ payload: '{}', sig: 'AAAA', alg: 'ES256' }, opts())).ok, false, 'garbage is refused');
  const forged = mintEnt(claims(), stranger.privateKey);
  const vf = await verifyOfficeEntitlement(forged, opts());
  assert.equal(vf.ok, false, 'a signature from any other key is refused');
  assert.match(vf.reason, /signature/);
  const good = mintEnt(claims());
  const tampered = { ...good, payload: JSON.stringify(claims({ installId: 'install-other' })) };
  assert.equal((await verifyOfficeEntitlement(tampered, opts())).ok, false, 'edited claims break the seal');
});

test('wrong sku, wrong installation, and expired entitlements are refused', async () => {
  const wrongSku = await verifyOfficeEntitlement(mintEnt(claims({ sku: 'addon.meeting-notes' })), opts());
  assert.equal(wrongSku.ok, false);
  assert.match(wrongSku.reason, /not addon\.k-office/);
  const wrongInstall = await verifyOfficeEntitlement(mintEnt(claims()), opts({ install: { installId: 'install-other', deviceSha256: INSTALL.deviceSha256 } }));
  assert.equal(wrongInstall.ok, false);
  assert.match(wrongInstall.reason, /different installation/);
  const wrongDevice = await verifyOfficeEntitlement(mintEnt(claims()), opts({ install: { installId: INSTALL.installId, deviceSha256: 'e'.repeat(64) } }));
  assert.equal(wrongDevice.ok, false);
  assert.match(wrongDevice.reason, /different device/);
  const expired = await verifyOfficeEntitlement(mintEnt(claims({ expiresAt: new Date(Date.now() - 1000).toISOString() })), opts());
  assert.equal(expired.ok, false);
  assert.match(expired.reason, /expired/);
  const noExpiry = await verifyOfficeEntitlement(mintEnt(claims({ expiresAt: undefined })), opts());
  assert.equal(noExpiry.ok, false, 'a grant with no expiry is not the Phase 4 pattern');
});

test('revocation: a revoked entitlement is refused, by injected check and by the local kill list', async () => {
  const byCheck = await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: async () => true }));
  assert.equal(byCheck.ok, false);
  assert.match(byCheck.reason, /revoked/);
  const d = dir();
  writeFileSync(join(d, 'revoked-entitlements.json'), JSON.stringify(['order-1']));
  const byList = await verifyOfficeEntitlement(mintEnt(claims()), opts({ dir: d }));
  assert.equal(byList.ok, false);
  assert.match(byList.reason, /kill list/);
});

test('cert-status revocation (the host pattern): live answer rules; silence past grace fails closed', async () => {
  const cfg = { url: 'https://updates.invalid', key: 'test-key' };
  const fetchRevoked = async () => ({ ok: true, json: async () => ({ revoked: true }) });
  const fetchGood = async () => ({ ok: true, json: async () => ({ revoked: false }) });
  const fetchDead = async () => { throw new Error('offline'); };

  const live = await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: null, revocation: { config: cfg, fetchImpl: fetchRevoked } }));
  assert.equal(live.ok, false, 'the host says revoked → refused');
  assert.match(live.reason, /revoked/);

  const good = await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: null, revocation: { config: cfg, fetchImpl: fetchGood } }));
  assert.equal(good.ok, true, 'the host says good → verified (and the answer is cached)');

  const silent = await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: null, revocation: { config: cfg, fetchImpl: fetchDead } }));
  assert.equal(silent.ok, false, 'no answer and no fresh cache → fail closed');

  const d = dir();
  writeFileSync(join(d, 'revocation-order-1.json'), JSON.stringify({ revoked: false, at: Date.now() }));
  const graced = await verifyOfficeEntitlement(mintEnt(claims()), opts({ dir: d, isRevoked: null, revocation: { config: cfg, fetchImpl: fetchDead } }));
  assert.equal(graced.ok, true, 'a fresh cached "not revoked" carries the office through the grace window');
});
