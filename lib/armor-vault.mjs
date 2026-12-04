// lib/armor-vault.mjs — THE ARMOR WRAP, in build terms: the per-installation vault the install
// installs (sockets spec §5). A credential exists in exactly two states — sealed in this vault,
// or in memory inside the governed draw that unsealed it. Never plaintext on disk, never in a
// config file, never in a log, never in the router's hands.
//
//   • Seal: AES-256-GCM under a 32-byte installation key, with the slot name as additional
//     authenticated data — a sealed blob is bound to its slot AND to this installation: copied
//     to another slot, or carried to another install's vault, it does not open.
//   • The installation key is generated on first use and kept in the vault directory with
//     0600 permissions. (In the shipped product Armor holds this key in its own protected
//     store; here it is a 0600 file inside the vault — the seal construction is the same.)
//   • Integrity records: the vault HMAC-signs the hash of anything it is asked to attest
//     (e.g. a pack's adapter bytes at first dock). A later attestation of changed bytes
//     fails verification — tamper-evidence keyed to this installation, recorded under seal.
//
// The vault is lazy: constructing one touches nothing on disk. Directories and the key
// materialize on the first write; reads against an unborn vault simply find nothing.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kingmakerHome } from './kingmaker-home.mjs';

const KEY_FILE = 'install.key';
const fileFor = (name) => `${String(name).replace(/[^a-zA-Z0-9._-]+/g, '_')}.json`;

/** The default vault directory for an install: a Vault folder inside Kingmaker's home. */
export const defaultVaultDir = (env = process.env) => join(kingmakerHome(env), 'Vault');

/**
 * Open (not create) the installation vault at `dir`. → {
 *   dir,
 *   has(slot), seal(slot, plaintext), unseal(slot) → string|null, revoke(slot),
 *   attest(subject, bytes) → { ok, recorded?, reason? }, verifyIntegrity(subject, bytes),
 * }
 * seal/unseal take and return STRINGS (callers JSON-encode structured credentials).
 * unseal returns null — never throws — for a missing slot, a foreign blob, a blob moved
 * to another slot, or a corrupt record: from the caller's side, it simply isn't there.
 */
export function createInstallVault({ dir = defaultVaultDir() } = {}) {
  if (!dir) throw new Error('armor-vault: a vault directory is required');
  const slotsDir = join(dir, 'slots');
  const integrityDir = join(dir, 'integrity');
  const keyPath = join(dir, KEY_FILE);
  let key = null;

  const loadKey = () => {
    if (key) return key;
    try { const raw = readFileSync(keyPath); if (raw.length === 32) { key = raw; return key; } } catch { /* unborn */ }
    return null;
  };
  const ensureKey = () => {
    const existing = loadKey();
    if (existing) return existing;
    mkdirSync(dir, { recursive: true });
    key = randomBytes(32);
    writeFileSync(keyPath, key, { mode: 0o600 });
    return key;
  };

  const slotPath = (slot) => join(slotsDir, fileFor(slot));

  function has(slot) { return existsSync(slotPath(slot)); }

  function seal(slot, plaintext) {
    const k = ensureKey();
    mkdirSync(slotsDir, { recursive: true });
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', k, iv);
    cipher.setAAD(Buffer.from(String(slot), 'utf8'));
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const record = {
      v: 1, alg: 'aes-256-gcm', slot: String(slot),
      iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: ct.toString('base64'),
    };
    writeFileSync(slotPath(slot), JSON.stringify(record), { mode: 0o600 });
    return { ok: true, slot: String(slot) };
  }

  function unseal(slot) {
    const k = loadKey();
    if (!k) return null;
    let record;
    try { record = JSON.parse(readFileSync(slotPath(slot), 'utf8')); } catch { return null; }
    if (record?.alg !== 'aes-256-gcm' || record?.slot !== String(slot)) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', k, Buffer.from(record.iv, 'base64'));
      decipher.setAAD(Buffer.from(String(slot), 'utf8'));
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8');
    } catch { return null; }
  }

  function revoke(slot) {
    try { rmSync(slotPath(slot), { force: true }); } catch { /* already gone */ }
    return { ok: true, slot: String(slot) };
  }

  // ── Integrity records: HMAC-signed hashes, sealed to this installation ──
  const integrityPath = (subject) => join(integrityDir, fileFor(subject));
  const macFor = (k, subject, sha256) => createHmac('sha256', k).update(`${subject}:${sha256}`).digest('hex');

  function verifyIntegrity(subject, bytes) {
    const k = loadKey();
    if (!k) return { ok: false, recorded: false, reason: 'vault unborn: nothing attested yet' };
    let record;
    try { record = JSON.parse(readFileSync(integrityPath(subject), 'utf8')); } catch { return { ok: false, recorded: false, reason: 'no integrity record for this subject' }; }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const macOk = record?.mac === macFor(k, subject, record.sha256);
    const hashOk = record?.sha256 === sha256;
    if (!macOk) return { ok: false, recorded: true, reason: 'integrity record signature does not verify under this installation key' };
    if (!hashOk) return { ok: false, recorded: true, reason: 'bytes differ from the attested record' };
    return { ok: true, recorded: true, sha256 };
  }

  /** Attest bytes under this installation's seal: the first attestation records; later ones verify. */
  function attest(subject, bytes) {
    const prior = verifyIntegrity(subject, bytes);
    if (prior.recorded) return prior;
    const k = ensureKey();
    mkdirSync(integrityDir, { recursive: true });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const record = { v: 1, subject: String(subject), sha256, mac: macFor(k, subject, sha256) };
    writeFileSync(integrityPath(subject), JSON.stringify(record), { mode: 0o600 });
    return { ok: true, recorded: true, first: true, sha256 };
  }

  return { dir, has, seal, unseal, revoke, attest, verifyIntegrity };
}
