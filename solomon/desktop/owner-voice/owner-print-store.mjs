// Sealed owner voiceprint store — userData/owner-voice/owner.sealed.
//
// The owner's CAM++ centroid is a biometric. It is written ONLY as ciphertext produced by Electron
// safeStorage (the OS keychain on macOS), injected here so this module stays Electron-free and
// testable. If the OS cannot seal (safeStorage.isEncryptionAvailable() === false) save() THROWS
// SEALING_UNAVAILABLE: there is no plaintext fallback, ever. A sealer that hands back its own input
// (a broken or fake-open safeStorage) is also refused.
//
// Record (inside the seal):
//   { version: 1, ownerEnrollmentId: 'owner_<uuid>', centroid: number[] (L2-normalized),
//     sampleCount, enrolledAt, threshold, selfPrint: number[] | null, embeddingModelId }
//
// forget() zero-fills the sealed file on disk, unlinks it, and zero-fills + drops the in-memory
// copy. A change of embedding model makes the stored print meaningless (a different embedding
// space), so load() reports `reenroll_required` and the gate treats the owner as not enrolled.
//
// EMBEDDING MODEL IDENTITY. embeddingModelId is '<label>@sha256:<model file digest>' once the speaker
// sidecar has reported which weights it loaded (install.mjs → speaker-supervisor.mjs), else the bare
// '<label>'. The label alone is a config string: swapping the model FILE under the same label (as
// scripts/solomon-provision-voice-models.mjs does) moves every embedding into a different space, so
// the digest is what an enrollment is keyed to. See embeddingModelIdsCompatible() for the rule.
//
// No Electron imports; this module never reads the speaker ROUTING registry (it is routing-only).

import { closeSync, chmodSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export const OWNER_SEALED_FILE = 'owner.sealed';
export const OWNER_RECORD_VERSION = 1;
export const DEFAULT_OWNER_THRESHOLD = 0.62;
// An env override can make the gate STRICTER or slightly looser, never trivially open.
export const OWNER_THRESHOLD_FLOOR = 0.5;
export const OWNER_THRESHOLD_CEILING = 0.95;
export const DEFAULT_EMBEDDING_MODEL_ID = '3dspeaker-campplus-sv-zh-en';

export class OwnerPrintStoreError extends Error {
  constructor(code, message) { super(message || code); this.code = code; this.name = 'OwnerPrintStoreError'; }
}

function round3(x) { return Math.round(x * 1000) / 1000; }

const DIGEST_SEP = '@sha256:';

/** '<label>@sha256:<digest>' (digest = the loaded model FILE's sha256), or '<label>' when unknown. */
export function composeEmbeddingModelId(label, checksum) {
  const l = String(label || DEFAULT_EMBEDDING_MODEL_ID);
  const d = typeof checksum === 'string' && /^[0-9a-f]{64}$/i.test(checksum) ? checksum.toLowerCase() : null;
  return d ? `${l}${DIGEST_SEP}${d}` : l;
}

function splitModelId(id) {
  const s = String(id || '');
  const at = s.indexOf(DIGEST_SEP);
  return at < 0 ? { label: s, digest: null } : { label: s.slice(0, at), digest: s.slice(at + DIGEST_SEP.length) || null };
}

/**
 * May a print enrolled under `recordId` be compared with embeddings from the model `expectedId`?
 *   - identical ids                                  → yes
 *   - different labels                               → no (reenroll_required)
 *   - same label, running digest NOT KNOWN YET       → yes, provisionally: the speaker supervisor
 *     reports the digest before it returns the first embedding, and install.mjs reloads with it
 *   - same label, digest known and different (or the print carries no digest while the running
 *     model's is known — it cannot be shown to be the same space) → no (reenroll_required)
 */
export function embeddingModelIdsCompatible(recordId, expectedId) {
  if (!expectedId) return true;
  if (recordId === expectedId) return true;
  const r = splitModelId(recordId); const e = splitModelId(expectedId);
  if (r.label !== e.label) return false;
  return e.digest === null;
}

/** SOLOMON_OWNER_VOICE_THRESHOLD, clamped to [0.5, 0.95] and rounded to 3 decimals; default 0.62. */
export function resolveOwnerThreshold(env = process.env) {
  const raw = env?.SOLOMON_OWNER_VOICE_THRESHOLD;
  const n = raw === undefined || raw === null || String(raw).trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_OWNER_THRESHOLD;
  return round3(Math.min(OWNER_THRESHOLD_CEILING, Math.max(OWNER_THRESHOLD_FLOOR, n)));
}

export function isFiniteVector(v, dim) {
  if (!Array.isArray(v) || v.length < 2) return false;
  if (dim !== undefined && v.length !== dim) return false;
  let s = 0;
  for (const x of v) { if (typeof x !== 'number' || !Number.isFinite(x)) return false; s += x * x; }
  return s > 0;
}

export function l2normalize(v) {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  return v.map((x) => x / n);
}

function zeroFill(arr) {
  if (Array.isArray(arr)) for (let i = 0; i < arr.length; i += 1) arr[i] = 0;
}

function validRecord(r) {
  return !!r && typeof r === 'object'
    && r.version === OWNER_RECORD_VERSION
    && typeof r.ownerEnrollmentId === 'string' && /^owner_[0-9a-f-]{36}$/.test(r.ownerEnrollmentId)
    && isFiniteVector(r.centroid)
    && Number.isInteger(r.sampleCount) && r.sampleCount >= 1
    && typeof r.enrolledAt === 'string' && !Number.isNaN(Date.parse(r.enrolledAt))
    && typeof r.threshold === 'number' && Number.isFinite(r.threshold)
    && (r.selfPrint === null || isFiniteVector(r.selfPrint, r.centroid.length))
    && typeof r.embeddingModelId === 'string' && r.embeddingModelId.length > 0;
}

/**
 * @param {{ dir: string, safeStorage: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string }, env?: object }} opts
 */
export function createOwnerPrintStore({ dir, safeStorage, env = process.env } = {}) {
  if (!dir) throw new OwnerPrintStoreError('STORE_DIR_REQUIRED');
  const file = join(dir, OWNER_SEALED_FILE);
  let cache = null;         // the decrypted record, only while state === 'enrolled'
  let state = 'not_loaded'; // not_loaded | not_enrolled | enrolled | reenroll_required | sealing_unavailable | corrupt
  let expectedModelId = null;

  function sealingAvailable() {
    try { return !!safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable() === true; }
    catch { return false; }
  }

  function dropCache() {
    if (cache) { zeroFill(cache.centroid); zeroFill(cache.selfPrint); }
    cache = null;
  }

  function load({ embeddingModelId } = {}) {
    if (embeddingModelId) expectedModelId = String(embeddingModelId);
    dropCache();
    if (!existsSync(file)) { state = 'not_enrolled'; return status(); }
    if (!sealingAvailable()) { state = 'sealing_unavailable'; return status(); }
    let record = null;
    try {
      const plain = safeStorage.decryptString(readFileSync(file));
      record = JSON.parse(plain);
    } catch { record = null; }
    if (!validRecord(record)) {
      if (record && typeof record === 'object') { zeroFill(record.centroid); zeroFill(record.selfPrint); }
      state = 'corrupt';
      return status();
    }
    if (expectedModelId && !embeddingModelIdsCompatible(record.embeddingModelId, expectedModelId)) {
      zeroFill(record.centroid); zeroFill(record.selfPrint);
      state = 'reenroll_required';
      return status();
    }
    cache = record;
    state = 'enrolled';
    return status();
  }

  /** The decrypted record, or null unless the owner is enrolled under the current embedding model. */
  function current() {
    if (state === 'not_loaded') load({});
    return state === 'enrolled' ? cache : null;
  }

  function save(input = {}) {
    if (!sealingAvailable()) throw new OwnerPrintStoreError('SEALING_UNAVAILABLE', 'The operating system cannot seal the owner voiceprint; refusing to store it in plaintext.');
    if (!isFiniteVector(input.centroid)) throw new OwnerPrintStoreError('BAD_CENTROID');
    const centroid = l2normalize(input.centroid);
    const selfPrint = isFiniteVector(input.selfPrint, centroid.length) ? l2normalize(input.selfPrint) : null;
    const record = {
      version: OWNER_RECORD_VERSION,
      ownerEnrollmentId: typeof input.ownerEnrollmentId === 'string' && /^owner_[0-9a-f-]{36}$/.test(input.ownerEnrollmentId)
        ? input.ownerEnrollmentId : `owner_${randomUUID()}`,
      centroid,
      sampleCount: Math.max(1, Math.floor(Number(input.sampleCount) || 0)),
      enrolledAt: typeof input.enrolledAt === 'string' && !Number.isNaN(Date.parse(input.enrolledAt)) ? input.enrolledAt : new Date().toISOString(),
      threshold: typeof input.threshold === 'number' && Number.isFinite(input.threshold) ? input.threshold : resolveOwnerThreshold(env),
      selfPrint,
      embeddingModelId: String(input.embeddingModelId || expectedModelId || DEFAULT_EMBEDDING_MODEL_ID),
    };
    const plain = JSON.stringify(record);
    let sealed;
    try { sealed = safeStorage.encryptString(plain); } catch { throw new OwnerPrintStoreError('SEALING_UNAVAILABLE', 'safeStorage.encryptString failed'); }
    if (!Buffer.isBuffer(sealed) || sealed.length === 0 || sealed.includes(Buffer.from(plain, 'utf8')) || sealed.includes(Buffer.from('"centroid"', 'utf8'))) {
      throw new OwnerPrintStoreError('SEALING_UNAVAILABLE', 'safeStorage returned plaintext; refusing to write the voiceprint');
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try { writeSync(fd, sealed); fsyncSync(fd); } finally { closeSync(fd); }
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    chmodSync(file, 0o600);
    dropCache();
    cache = record;
    expectedModelId = record.embeddingModelId;
    state = 'enrolled';
    return status();
  }

  /** Update only the sealed self (anti-)print of an existing enrollment. */
  function saveSelfPrint(selfPrint) {
    const r = current();
    if (!r) return status();
    return save({ ...r, centroid: r.centroid.slice(), selfPrint });
  }

  function forget() {
    let removed = false;
    if (existsSync(file)) {
      try {
        const size = statSync(file).size;
        const fd = openSync(file, 'r+');
        try {
          const zeros = Buffer.alloc(Math.max(1, size));
          writeSync(fd, zeros, 0, zeros.length, 0);
          fsyncSync(fd);
        } finally { closeSync(fd); }
      } catch { /* still unlink below */ }
      unlinkSync(file);
      removed = true;
    }
    dropCache();
    state = 'not_enrolled';
    return { ok: true, removed, ...status() };
  }

  function status() {
    const r = state === 'enrolled' ? cache : null;
    return {
      state,
      enrolled: state === 'enrolled',
      sealingAvailable: sealingAvailable(),
      ownerEnrollmentId: r ? r.ownerEnrollmentId : null,
      enrolledAt: r ? r.enrolledAt : null,
      sampleCount: r ? r.sampleCount : 0,
      threshold: r ? r.threshold : resolveOwnerThreshold(env),
      embeddingModelId: r ? r.embeddingModelId : (expectedModelId || null),
      hasSelfPrint: !!(r && r.selfPrint),
    };
  }

  return { file, load, current, save, saveSelfPrint, forget, status, sealingAvailable };
}
