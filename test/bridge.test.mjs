// test/bridge.test.mjs — the bridge's own tests: the membership judge and the issuer's refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeMembership } from '../lib/membership.mjs';
import { issueForMembership, verifyEnvelope, K_OFFICE_SKU } from '../lib/issuer.mjs';

const NOW = () => Date.parse('2026-11-05T12:00:00Z');
const future = '2026-12-05T12:00:00.000Z';
const past = '2026-10-05T12:00:00.000Z';
const active = { id: 'mem-1', status: 'active', currentPeriodEnd: future };

const scratch = mkdtempSync(join(tmpdir(), 'kob-test-'));
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecPriv = join(scratch, 'cert-private.pem');
writeFileSync(ecPriv, ec.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const ecPub = ec.publicKey.export({ type: 'spki', format: 'pem' });
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaPriv = join(scratch, 'rsa-private.pem');
writeFileSync(rsaPriv, rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

const base = { membership: active, installId: 'install-abc', deviceSha256: 'a'.repeat(64), keyPath: ecPriv, publicKeyPem: ecPub, now: NOW };

test('judge: active + in period passes, expiry is the period end', () => {
  const j = judgeMembership(active, { now: NOW });
  assert.equal(j.ok, true);
  assert.equal(j.expiresAt, future);
});

test('judge: every non-active state refuses', () => {
  for (const status of ['cancelled', 'lapsed', 'pending', 'refunded', 'trialing']) {
    assert.equal(judgeMembership({ ...active, status }, { now: NOW }).ok, false, status);
  }
});

test('judge: active status with an ended period refuses', () => {
  assert.equal(judgeMembership({ ...active, currentPeriodEnd: past }, { now: NOW }).ok, false);
});

test('judge: active with no period end refuses (expiring grants only)', () => {
  assert.equal(judgeMembership({ id: 'm', status: 'active' }, { now: NOW }).ok, false);
});

test('judge: unreadable record refuses', () => {
  assert.equal(judgeMembership(null).ok, false);
  assert.equal(judgeMembership({}).ok, false);
});

test('issuer: happy path emits a verifying envelope bound to the membership', () => {
  const { envelope, claims } = issueForMembership(base);
  assert.equal(claims.sku, K_OFFICE_SKU);
  assert.equal(claims.expiresAt, future);
  assert.equal(claims.order, 'crm-membership:mem-1');
  assert.equal(claims.installId, 'install-abc');
  assert.equal(verifyEnvelope(envelope, ecPub), true);
});

test('issuer: inactive membership is refused and nothing is signed', () => {
  assert.throws(() => issueForMembership({ ...base, membership: { ...active, status: 'cancelled' } }), /not active/);
});

test('issuer: missing device binding is refused (full binding required)', () => {
  assert.throws(() => issueForMembership({ ...base, deviceSha256: undefined }), /deviceSha256/);
});

test('issuer: a non-P-256 key is refused', () => {
  assert.throws(() => issueForMembership({ ...base, keyPath: rsaPriv }), /not an ECDSA P-256/);
});

test('issuer: a missing key file is refused without leaking paths into a signed artifact', () => {
  assert.throws(() => issueForMembership({ ...base, keyPath: join(scratch, 'nope.pem') }), /could not be read/);
});

test('issuer: a signing key that does not match the pinned public is refused (self-verify)', () => {
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const otherPub = other.publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => issueForMembership({ ...base, publicKeyPem: otherPub }), /does not verify/);
});
