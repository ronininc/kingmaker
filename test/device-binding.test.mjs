// device-binding.test.mjs — the two-key install's npm half (program item 14).
// Unit: the device-record shape, the binding gate's full matrix, and the
// install receipt (unsigned stays labeled unsigned; an injected stub
// signer — an HMAC over a throwaway test key, never a real key — proves
// the seam). End-to-end: the real shim against local release dirs — a
// device-bound manifest refuses a mismatched machine BEFORE parts move,
// and a release-wide manifest dry-runs clean with a device record present.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  BindingError, bindingGate, installReceipt, parseDeviceRecord, receiptPayload,
} from '../bin/device-binding.mjs';

const execFileP = promisify(execFile);
const SHIM = path.join(import.meta.dirname, '..', 'bin', 'install.mjs');
const REAL_PARTS = path.join(os.homedir(), 'workspace', 'kingmaker-4.4', 'work', 'release-parts-4.4');
const sha = (s) => createHash('sha256').update(s).digest('hex');

const THIS_DEVICE = { schema: 'kingmaker.device/1', deviceId: 'dev-test-1', deviceHash: sha('this-device'), signerFp: null, issuedAt: '2026-10-28T00:00:00Z' };
const record = () => parseDeviceRecord(THIS_DEVICE);

async function runShim(env, args = ['install', '--dry-run']) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SHIM, ...args], { env: { ...process.env, ...env }, timeout: 300_000 });
    return { code: 0, out: stdout + stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'km-binding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('device record: shape is enforced — bad schema or non-hash is refused', () => {
  assert.equal(record().deviceId, 'dev-test-1');
  assert.throws(() => parseDeviceRecord({ schema: 'other/1', deviceId: 'x', deviceHash: sha('a') }), BindingError);
  assert.throws(() => parseDeviceRecord({ schema: 'kingmaker.device/1', deviceId: 'x', deviceHash: 'not-a-hash' }), /sha256 hex/);
  assert.throws(() => parseDeviceRecord(null), BindingError);
});

test('gate matrix: binding is enforced exactly when the manifest binds', () => {
  const bound = { deviceBinding: { deviceHash: sha('this-device') } };
  assert.deepEqual(bindingGate({ deviceRecord: record(), manifest: bound }), { mode: 'device', deviceId: 'dev-test-1' });
  assert.throws(() => bindingGate({ deviceRecord: record(), manifest: { deviceBinding: { deviceHash: sha('other-device') } } }), /device hash mismatch/);
  assert.throws(() => bindingGate({ deviceRecord: null, manifest: bound }), /no launcher device record/);
  assert.throws(() => bindingGate({ deviceRecord: record(), manifest: { deviceBinding: { deviceHash: 'zz' } } }), /malformed/);
  assert.deepEqual(bindingGate({ deviceRecord: record(), manifest: {} }), { mode: 'release', deviceId: 'dev-test-1' });
  assert.deepEqual(bindingGate({ deviceRecord: null, manifest: {} }), { mode: 'release', deviceId: null });
});

test('receipt: unsigned is labeled unsigned; a stub signer seals the stable payload', () => {
  const manifest = { tag: 'v4.4.0', version: '4.4.0' };
  const unsigned = installReceipt({ deviceRecord: record(), manifest, unitKey: 'macos', at: '2026-10-28T00:00:00Z' });
  assert.equal(unsigned.signature, null);
  assert.match(unsigned.signatureNote, /never fakes a signature/);
  const stub = (payload) => createHmac('sha256', 'throwaway-test-key').update(payload).digest('hex');
  const signed = installReceipt({ deviceRecord: record(), manifest, unitKey: 'macos', at: '2026-10-28T00:00:00Z', signer: stub });
  assert.equal(signed.signature, stub(receiptPayload(signed)));
});

test('e2e: a device-bound manifest refuses a mismatched machine before any download', async (t) => {
  const dir = tmpHome(t);
  const rel = path.join(dir, 'release');
  fs.mkdirSync(rel);
  const manifest = JSON.parse(fs.readFileSync(path.join(REAL_PARTS, 'kingmaker-manifest.json'), 'utf8'));
  manifest.deviceBinding = { deviceHash: sha('some-other-device') };
  fs.writeFileSync(path.join(rel, 'kingmaker-manifest.json'), JSON.stringify(manifest));
  const recPath = path.join(dir, 'device.json');
  fs.writeFileSync(recPath, JSON.stringify(THIS_DEVICE));
  const r = await runShim({ KINGMAKER_RELEASE_DIR: rel, KINGMAKER_DEVICE_RECORD: recPath, KINGMAKER_HOME: path.join(dir, 'home'), KINGMAKER_PLATFORM: 'darwin' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /device hash mismatch/);
});

test('e2e: a matching device binding passes the gate (failure, if any, is downstream)', async (t) => {
  const dir = tmpHome(t);
  const rel = path.join(dir, 'release');
  fs.mkdirSync(rel);
  const manifest = JSON.parse(fs.readFileSync(path.join(REAL_PARTS, 'kingmaker-manifest.json'), 'utf8'));
  manifest.deviceBinding = { deviceHash: sha('this-device') };
  fs.writeFileSync(path.join(rel, 'kingmaker-manifest.json'), JSON.stringify(manifest));
  const recPath = path.join(dir, 'device.json');
  fs.writeFileSync(recPath, JSON.stringify(THIS_DEVICE));
  const r = await runShim({ KINGMAKER_RELEASE_DIR: rel, KINGMAKER_DEVICE_RECORD: recPath, KINGMAKER_HOME: path.join(dir, 'home'), KINGMAKER_PLATFORM: 'darwin' });
  assert.match(r.out, /device binding verified/);
  assert.doesNotMatch(r.out, /device hash mismatch/);
});

test('e2e: release-wide manifest dry-runs clean with a device record present', async (t) => {
  const dir = tmpHome(t);
  const recPath = path.join(dir, 'device.json');
  fs.writeFileSync(recPath, JSON.stringify(THIS_DEVICE));
  const r = await runShim({ KINGMAKER_RELEASE_DIR: REAL_PARTS, KINGMAKER_DEVICE_RECORD: recPath, KINGMAKER_HOME: path.join(dir, 'home'), KINGMAKER_PLATFORM: 'darwin' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /release-wide build \(no per-device binding\)/);
  assert.match(r.out, /dry run OK/);
});
