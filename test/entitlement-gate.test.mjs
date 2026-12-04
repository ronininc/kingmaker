// test/entitlement-gate.test.mjs — the install-time Phase 4 gate (bin/entitlement-gate.mjs),
// exercised with test keys exactly as the k-office repo's own gate suite exercises the
// companion verifier: a signed, expiring, revocable grant bound to ONE installation —
// anything else is a refusal, and revocation fails closed.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { K_OFFICE_SKU, entitlementId, verifyOfficeEntitlement } from '../bin/entitlement-gate.mjs';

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
const dir = () => mkdtempSync(join(tmpdir(), 'k-office-gate-'));
const opts = (over = {}) => ({ certKeyPem: pubPem, dir: dir(), install: INSTALL, isRevoked: async () => false, ...over });

test('a valid entitlement passes the install gate', async () => {
  const v = await verifyOfficeEntitlement(mintEnt(claims()), opts());
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(entitlementId(v.claims), 'order-1');
});

test('no record, a forged record, and a tampered record are all refused', async () => {
  assert.equal((await verifyOfficeEntitlement(null, opts())).ok, false, 'nothing held is refused');
  assert.equal((await verifyOfficeEntitlement({ payload: '{}', sig: 'AAAA', alg: 'ES256' }, opts())).ok, false, 'garbage is refused');
  const forged = await verifyOfficeEntitlement(mintEnt(claims(), stranger.privateKey), opts());
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /signature/);
  const good = mintEnt(claims());
  const tampered = { ...good, payload: JSON.stringify(claims({ installId: 'install-other' })) };
  assert.equal((await verifyOfficeEntitlement(tampered, opts())).ok, false, 'edited claims break the seal');
});

test('wrong sku, wrong installation, wrong device, and expired are refused', async () => {
  assert.match((await verifyOfficeEntitlement(mintEnt(claims({ sku: 'addon.other' })), opts())).reason, /not addon\.k-office/);
  assert.match((await verifyOfficeEntitlement(mintEnt(claims()), opts({ install: { installId: 'install-other', deviceSha256: INSTALL.deviceSha256 } }))).reason, /different installation/);
  assert.match((await verifyOfficeEntitlement(mintEnt(claims()), opts({ install: { installId: INSTALL.installId, deviceSha256: 'e'.repeat(64) } }))).reason, /different device/);
  assert.match((await verifyOfficeEntitlement(mintEnt(claims({ expiresAt: new Date(Date.now() - 1000).toISOString() })), opts())).reason, /expired/);
  assert.equal((await verifyOfficeEntitlement(mintEnt(claims({ expiresAt: undefined })), opts())).ok, false, 'no expiry is not the Phase 4 pattern');
});

test('revocation refuses: injected check, local kill list, and silence past grace', async () => {
  assert.match((await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: async () => true }))).reason, /revoked/);
  const d = dir();
  writeFileSync(join(d, 'revoked-entitlements.json'), JSON.stringify(['order-1']));
  assert.match((await verifyOfficeEntitlement(mintEnt(claims()), opts({ dir: d }))).reason, /kill list/);

  const cfg = { url: 'https://updates.invalid', key: 'test-key' };
  const fetchDead = async () => { throw new Error('offline'); };
  const silent = await verifyOfficeEntitlement(mintEnt(claims()), opts({ isRevoked: null, revocation: { config: cfg, fetchImpl: fetchDead } }));
  assert.equal(silent.ok, false, 'no answer and no fresh cache → fail closed');
  const d2 = dir();
  writeFileSync(join(d2, 'revocation-order-1.json'), JSON.stringify({ revoked: false, at: Date.now() }));
  const graced = await verifyOfficeEntitlement(mintEnt(claims()), opts({ dir: d2, isRevoked: null, revocation: { config: cfg, fetchImpl: fetchDead } }));
  assert.equal(graced.ok, true, 'a fresh cached "not revoked" carries the install through the grace window');
});
