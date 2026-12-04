// Family registry — the origin installation's record of its family devices.
//
// Doctrine (Robbie, 2026-10-26, Technical Sovereignty): each installation has
// ONE signer; other devices do not install separately, they join the family
// under the origin. This module is that family's book of record: which
// devices belong, under which signer pin, in which state, at which coverage
// epoch. Append-only hash-chained ledger mirrors W2/W5 discipline.
//
// This module holds NO key material. It stores public identity fingerprints
// and admission/coverage records only. Anything that would sign or seal is
// an injected interface in enrollment.mjs / apply-package.mjs /
// revocation.mjs, and those paths HALT at the key step (owner's tap).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalize } from './canonical.mjs';

export const REGISTRY_FORMAT = 'ronin.family-registry/1';
export const DEVICE_STATES = ['pending', 'active', 'revoked'];

const REGISTRY_FILE = 'family-registry.json';
const LEDGER_FILE = 'family-ledger.jsonl';

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function isFingerprint(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

// A store is just a directory. init refuses to re-pin an existing registry
// to a different signer: one installation, one signer, never a second.
export function initRegistry(dir, { installationId, signerFingerprint } = {}) {
  if (!installationId || typeof installationId !== 'string') {
    return { ok: false, code: 'INSTALLATION-ID-REQUIRED' };
  }
  if (!isFingerprint(signerFingerprint)) {
    return { ok: false, code: 'SIGNER-FINGERPRINT-INVALID' };
  }
  mkdirSync(dir, { recursive: true });
  const path = join(dir, REGISTRY_FILE);
  if (existsSync(path)) {
    const existing = JSON.parse(readFileSync(path, 'utf8'));
    if (existing.signerFingerprint !== signerFingerprint) {
      return { ok: false, code: 'SECOND-SIGNER-REFUSED', existing: existing.signerFingerprint };
    }
    if (existing.installationId !== installationId) {
      return { ok: false, code: 'INSTALLATION-MISMATCH', existing: existing.installationId };
    }
    return { ok: true, registry: existing, created: false };
  }
  const registry = {
    format: REGISTRY_FORMAT,
    installationId,
    signerFingerprint,
    currentEpoch: 1,
    devices: {},
    createdAt: new Date().toISOString(),
  };
  writeFileSync(path, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
  const store = { dir };
  appendLedger(store, registry, 'registry-initialized', { installationId });
  return { ok: true, registry, created: true };
}

export function loadRegistry(dir) {
  const path = join(dir, REGISTRY_FILE);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveRegistry(store, registry) {
  writeFileSync(join(store.dir, REGISTRY_FILE), JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
}

// Guard used by every write path: a record naming any signer other than the
// installation's pinned signer is refused before it can land.
export function assertSigner(registry, signerFingerprint) {
  if (signerFingerprint === undefined || signerFingerprint === null) return null;
  if (signerFingerprint !== registry.signerFingerprint) {
    return { ok: false, code: 'SECOND-SIGNER-REFUSED' };
  }
  return null;
}

export function getDevice(registry, deviceId) {
  return registry.devices[deviceId] || null;
}

export function putDevice(store, registry, device) {
  registry.devices[device.deviceId] = device;
  saveRegistry(store, registry);
  return device;
}

// --- append-only hash-chained ledger (W2/W5 discipline) ---
export function appendLedger(store, registry, event, data = {}) {
  const path = join(store.dir, LEDGER_FILE);
  let prev = 'GENESIS';
  let seq = 0;
  if (existsSync(path)) {
    const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length) {
      const last = JSON.parse(lines[lines.length - 1]);
      prev = last.hash;
      seq = last.seq + 1;
    }
  }
  const entry = {
    seq,
    ts: new Date().toISOString(),
    installationId: registry.installationId,
    event,
    data,
    prev,
  };
  entry.hash = sha256(prev + canonicalize(entry));
  appendFileSync(path, JSON.stringify(entry) + '\n', { mode: 0o600 });
  return entry;
}

export function verifyLedger(dir) {
  const path = join(dir, LEDGER_FILE);
  if (!existsSync(path)) return { ok: false, code: 'LEDGER-MISSING' };
  const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  let prev = 'GENESIS';
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { return { ok: false, code: 'LEDGER-CORRUPT', at: i }; }
    if (entry.prev !== prev) return { ok: false, code: 'LEDGER-CHAIN-BROKEN', at: i };
    const { hash, ...rest } = entry;
    if (sha256(prev + canonicalize(rest)) !== hash) return { ok: false, code: 'LEDGER-HASH-MISMATCH', at: i };
    prev = hash;
  }
  return { ok: true, entries: lines.length };
}
