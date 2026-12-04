// test/device-binding.test.mjs — the two-key gate's npm half: the Launcher's device record
// is parsed strictly, a device-cut release installs only on its own machine, and the
// install receipt is never faked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BindingError, bindingGate, installReceipt, parseDeviceRecord, receiptPayload } from '../bin/device-binding.mjs';

const HASH = 'b'.repeat(64);
const record = (over = {}) => ({ schema: 'kingmaker.device/1', deviceId: 'install-1', deviceHash: HASH, signerFp: 'fp', issuedAt: '2026-10-29T00:00:00Z', ...over });
const boundManifest = (deviceHash = HASH) => ({ tag: 'v0.1.0', version: '0.1.0', deviceBinding: { deviceHash } });

test('parseDeviceRecord accepts the launcher record and rejects anything malformed', () => {
  const r = parseDeviceRecord(record());
  assert.equal(r.deviceId, 'install-1');
  assert.equal(r.deviceHash, HASH);
  assert.throws(() => parseDeviceRecord(null), BindingError);
  assert.throws(() => parseDeviceRecord(record({ schema: 'other/1' })), /unexpected schema/);
  assert.throws(() => parseDeviceRecord(record({ deviceId: '' })), /deviceId missing/);
  assert.throws(() => parseDeviceRecord(record({ deviceHash: 'xyz' })), /sha256 hex/);
});

test('bindingGate: a device-cut release passes only on its own device', () => {
  assert.deepEqual(bindingGate({ deviceRecord: parseDeviceRecord(record()), manifest: boundManifest() }), { mode: 'device', deviceId: 'install-1' });
  assert.throws(() => bindingGate({ deviceRecord: parseDeviceRecord(record({ deviceHash: 'c'.repeat(64) })), manifest: boundManifest() }), /cut for another device/);
  assert.throws(() => bindingGate({ deviceRecord: null, manifest: boundManifest() }), /no launcher device record/);
  assert.throws(() => bindingGate({ deviceRecord: null, manifest: boundManifest('nope') }), /malformed deviceBinding/);
});

test('bindingGate: a release with no binding is release-wide, and says so in its mode', () => {
  assert.equal(bindingGate({ deviceRecord: null, manifest: { tag: 'v1' } }).mode, 'release');
  assert.equal(bindingGate({ deviceRecord: parseDeviceRecord(record()), manifest: {} }).deviceId, 'install-1');
});

test('installReceipt: unsigned without a signer, labeled unsigned — never faked', () => {
  const r = installReceipt({ deviceRecord: parseDeviceRecord(record()), manifest: boundManifest(), unitKey: 'any', at: '2026-10-29T00:00:00Z' });
  assert.equal(r.schema, 'k-office.install-receipt/1');
  assert.equal(r.signature, null);
  assert.match(r.signatureNote, /never fakes a signature/);
  const signed = installReceipt({ deviceRecord: parseDeviceRecord(record()), manifest: boundManifest(), unitKey: 'any', at: '2026-10-29T00:00:00Z', signer: (p) => `sig:${p.length}` });
  assert.ok(signed.signature.startsWith('sig:'));
  assert.equal(receiptPayload(signed).split('\n')[0], 'k-office.install-receipt/1');
});
