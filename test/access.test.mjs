// test/access.test.mjs — the gate itself (lib/access.mjs): seat activation on a NON-owner installation
// requires a valid entitlement; the owner grant is checked first and wins outright.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openGatedOffice } from '../lib/access.mjs';
import { K_OFFICE_SKU } from '../lib/entitlement.mjs';
import { createOwnerGrant } from '../lib/owner-grant.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const INSTALL = { installId: 'install-shop', deviceSha256: 'c'.repeat(64) };
const mintEnt = (over = {}, key = privateKey) => {
  const payload = JSON.stringify({
    sku: K_OFFICE_SKU, installId: INSTALL.installId, deviceSha256: INSTALL.deviceSha256,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), order: 'order-shop-1', ...over,
  });
  return { payload, sig: cryptoSign('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'der' }).toString('base64'), alg: 'ES256' };
};
const dir = () => mkdtempSync(join(tmpdir(), 'k-office-gate-'));
const gated = (d, over = {}) => openGatedOffice(d, { install: INSTALL, certKeyPem: pubPem, isRevoked: async () => false, ...over });

test('entitled installation: a valid entitlement mints a paid seat', async () => {
  const office = gated(dir(), { entitlement: mintEnt() });
  const access = await office.access();
  assert.equal(access.mode, 'entitled');
  assert.equal(access.claims.sku, K_OFFICE_SKU);
  const token = await office.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' });
  assert.equal(office.verify(token, { capability: 'proposals:write' }).ok, true, 'the paid seat works');
});

test('no entitlement, expired entitlement, forged entitlement: seats refuse, cleanly', async () => {
  const none = gated(dir(), { entitlement: null });
  assert.equal((await none.access()).mode, null);
  await assert.rejects(() => none.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' }), /seats refused/);

  const expired = gated(dir(), { entitlement: mintEnt({ expiresAt: new Date(Date.now() - 1000).toISOString() }) });
  assert.equal((await expired.access()).mode, null);
  await assert.rejects(() => expired.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' }), /seats refused.*expired/);

  const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const forged = gated(dir(), { entitlement: mintEnt({}, stranger.privateKey) });
  assert.equal((await forged.access()).mode, null);
  await assert.rejects(() => forged.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' }), /seats refused.*signature/);
});

test('owner precedence: the grant is checked first — a garbage entitlement cannot lock the owner out', async () => {
  const d = dir();
  createOwnerGrant({ dir: d, install: INSTALL });
  const office = gated(d, { entitlement: { payload: 'junk', sig: 'junk', alg: 'ES256' } });
  const access = await office.access();
  assert.equal(access.mode, 'owner', 'owner path resolves before the entitlement is even read closely');
  const token = await office.mint({ seatId: 'merchant-desk', mintedBy: 'kingmaker' });
  assert.equal(office.verify(token).ok, true);
});
