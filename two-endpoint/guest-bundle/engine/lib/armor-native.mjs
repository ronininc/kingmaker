// lib/armor-native.mjs — Scripture Armor as Kingmaker's native behavior.
//
// Addendum D is the law of this module: the armor is Kingmaker's
// INSTRUMENT and SKIN, never its governor. This module exists so the
// engine can WIELD the armor — wrap its outgoing traffic, publish its
// hashes wrapped, and read the armor's sensing receipts as provenance.
// It exposes NO path that wraps, cells, catalogs, or gates Kingmaker
// itself: Kingmaker's code is source-available by design (code open,
// traffic wrapped), and wrapSubject() below refuses categorically.
//
// The armor is not reimplemented here. Every cryptographic act is the
// bundled Scripture Armor's own: packages are armor.mjs v3 packages
// (X25519-sealed file key, ChaCha20-Poly1305 AEAD, keyed commitment —
// never a raw plaintext hash — Ed25519-signed frame, per-package
// permuted glyph body), flows are refit-net.mjs flows (Addendum K:
// X25519 flow seal, counter nonces, rolling hash-chain receipts).
// The armor tree is resolved as the engine's sibling directory — the
// same relationship the shipped install unit has (pkg/engine beside
// pkg/scripture-armor).
//
// Loop discipline (the armor's closed loop, kept): every wrap is
// registered as an issuance (armor's issued-log always; the local
// vault daemon too when one is listening — an unreachable daemon
// queues, exactly as armor.mjs itself behaves). Every response is
// return-matched against the canary of the request it answers before
// its contents are trusted; a mismatch is a BEACON, recorded, never
// silently absorbed.

import { mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as armor from '../../scripture-armor/armor.mjs';
import { Flow, openFlow } from '../../scripture-armor/refit-net.mjs';

export { armor };
export { Flow, openFlow };

const ARMOR_URL = new URL('../../scripture-armor/armor.mjs', import.meta.url);
export const ARMOR_SOURCE = fileURLToPath(ARMOR_URL);

/** The engine's armor state lives under the engine state dir. */
export function armorDir(state) { return join(state, 'armor'); }
export function identityDir(state) { return join(armorDir(state), 'identity'); }

function ensureDir0600(dir) { mkdirSync(dir, { recursive: true, mode: 0o700 }); }

function appendJsonl(file, rec) {
  ensureDir0600(join(file, '..'));
  appendFileSync(file, JSON.stringify(rec) + '\n', { mode: 0o600 });
}

function readJsonl(file) {
  try {
    return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch { return []; }
}

// ---------------------------------------------------------------------------
// Identity — the engine's own armor identity (created once, 0600 store).
// ---------------------------------------------------------------------------

export function ensureIdentity(state, label = 'kingmaker-engine') {
  const dir = identityDir(state);
  const existing = armor.loadIdentity(dir);
  if (existing) return existing;
  return armor.createIdentity(dir, label);
}

export function publicBlockOf(state) {
  const me = armor.loadIdentity(identityDir(state));
  if (!me) throw new Error('armor-native: no engine armor identity — call ensureIdentity first');
  return armor.publicBlock(me);
}

/** Enrolled peers: name → public identity block (this install's address book). */
export function loadPeers(state) {
  try { return JSON.parse(readFileSync(join(armorDir(state), 'peers.json'), 'utf8')); } catch { return {}; }
}

export function enrollPeer(state, name, blockText) {
  const parsed = armor.parsePublicBlock(blockText); // refuses garbage key material
  const peers = loadPeers(state);
  peers[name] = { block: blockText, label: parsed.label || name, enrolled_at: new Date().toISOString() };
  savePeers(state, peers);
  return peers[name];
}

export function savePeers(state, peers) {
  ensureDir0600(armorDir(state));
  writeFileSync(join(armorDir(state), 'peers.json'), JSON.stringify(peers, null, 2), { mode: 0o600 });
}

export function peerBlock(state, name) {
  const p = loadPeers(state)[name];
  if (!p) throw new Error(`armor-native: peer not enrolled: ${name}`);
  return p.block;
}

// ---------------------------------------------------------------------------
// Provenance + beacons — the sensing record. Everything the armor sees
// while Kingmaker talks lands here, one JSON line per event, readable
// by the engine's research tools (transparency of media is a READ
// surface: who was touched, who answered, whether the return matched).
// ---------------------------------------------------------------------------

export function recordProvenance(state, rec) {
  appendJsonl(join(armorDir(state), 'provenance.jsonl'), { at: new Date().toISOString(), ...rec });
}

export function readProvenance(state) {
  return readJsonl(join(armorDir(state), 'provenance.jsonl'));
}

export function recordBeacon(state, rec) {
  const full = { at: new Date().toISOString(), kind: 'beacon', ...rec };
  appendJsonl(join(armorDir(state), 'beacons.jsonl'), full);
  try { armor.appendEstateEvent(identityDir(state), full); } catch { /* estate log is best-effort witness */ }
  recordProvenance(state, full);
  return full;
}

export function readBeacons(state) {
  return readJsonl(join(armorDir(state), 'beacons.jsonl'));
}

// ---------------------------------------------------------------------------
// Issuance registration — armor's own registerIssuances against the
// local vault daemon when one is listening (its outbox semantics are
// inherited unchanged: unreachable daemon → queued, never dropped).
// Registration failure NEVER blocks egress and NEVER fabricates
// success: the outcome is written to provenance as what it was.
// ---------------------------------------------------------------------------

async function registerWithDaemon(state, frame) {
  const dir = identityDir(state);
  const socket = process.env.ARMOR_VAULTD_SOCKET || join(armorDir(state), 'vaultd.sock');
  try {
    const r = await armor.registerIssuances(dir, socket, [frame], { [frame.canary]: { origin: 'egress' } });
    return { synced: r.synced, queued: r.queued, refused: (r.refused || []).length };
  } catch (e) {
    return { synced: 0, queued: 1, refused: 0, error: String(e?.message || e) };
  }
}

// ---------------------------------------------------------------------------
// The wrap — egress only. wrapEgress seals a TRAFFIC payload to an
// enrolled peer. It is the instrument path: Kingmaker sends; the
// armor carries. There is deliberately no variant that takes
// Kingmaker itself as the payload's subject (see wrapSubject).
// ---------------------------------------------------------------------------

export async function wrapEgress(state, plaintext, peerBlockText, { purpose = 'egress' } = {}) {
  const me = armor.loadIdentity(identityDir(state));
  if (!me) throw new Error('armor-native: no engine armor identity — call ensureIdentity first');
  const peer = armor.parsePublicBlock(peerBlockText);
  const buf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const { frame, text } = armor.sealPlaintext(buf, me, peer);
  const registration = await registerWithDaemon(state, frame);
  recordProvenance(state, {
    kind: 'wrap', purpose, canary: frame.canary,
    to_seal_fp: frame.recipient_seal_fp, digest_kind: armor.frameDigestKind(frame),
    registration,
  });
  return { text, frame };
}

/** Open a package addressed to this engine. Throws on any armor-level failure. */
export function openInbound(state, text, { expectSenderSignFp = null } = {}) {
  const me = armor.loadIdentity(identityDir(state));
  if (!me) throw new Error('armor-native: no engine armor identity — call ensureIdentity first');
  const { frame, body } = armor.parseScriptureFile(String(text));
  if (!armor.verifyFrameSignature(frame, body)) {
    throw new Error('armor-native: frame signature invalid — package refused');
  }
  if (frame.recipient_seal_fp !== me.sealFp) {
    throw new Error('armor-native: package not addressed to this engine — refused');
  }
  if (expectSenderSignFp && frame.sender_sign_fp !== expectSenderSignFp) {
    throw new Error(`armor-native: package from unexpected sender ${frame.sender_sign_fp} — refused`);
  }
  const fileKey = armor.unsealFileKey(me.sealPriv, frame);
  const payload = armor.armorDecode(body, Buffer.from(frame.armor_seed, 'base64'));
  const plaintext = armor.openSealedFile(fileKey, frame, payload);
  return { plaintext, frame };
}

// ---------------------------------------------------------------------------
// Return-match — the closed loop's second half. A response is trusted
// only when it names the canary of the request it answers, that
// request is in this install's sent ledger, and it has not been
// answered before. Anything else is a beacon.
// ---------------------------------------------------------------------------

function sentFile(state) { return join(armorDir(state), 'sent-ledger.jsonl'); }

export function noteSent(state, { canary, purpose, peer = null }) {
  appendJsonl(sentFile(state), { canary, purpose, peer, at: new Date().toISOString(), answered: false });
}

export function matchReturn(state, canary, { purpose = 'response' } = {}) {
  const file = sentFile(state);
  const entries = readJsonl(file);
  const idx = entries.findIndex((e) => e.canary === canary);
  if (idx < 0) {
    recordBeacon(state, { event: 'return-unknown-canary', canary, purpose, detail: 'response names a request this install never sent' });
    return { ok: false, error: 'return-unknown-canary' };
  }
  if (entries[idx].answered) {
    recordBeacon(state, { event: 'return-replay', canary, purpose, detail: 'this request was already answered once' });
    return { ok: false, error: 'return-replay' };
  }
  entries[idx] = { ...entries[idx], answered: true, answered_at: new Date().toISOString() };
  ensureDir0600(armorDir(state));
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
  recordProvenance(state, { kind: 'return-match', canary, purpose, ok: true });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Hashes, wrapped. A hash Kingmaker publishes or transmits to the
// fleet travels INSIDE a sealed package; the visible frame carries
// only the v3 keyed commitment (digest_kind 'commit'), which no
// observer can check against the hash. (Owner-side launcher install
// verification is a separate, local act on the matching device and is
// NOT routed through here — see BUILD-REPORT open design point.)
// ---------------------------------------------------------------------------

export async function publishHashWrapped(state, sha256hex, peerBlockText, { subject = 'manifest' } = {}) {
  if (!/^[a-f0-9]{64}$/.test(sha256hex)) throw new Error('armor-native: publishHashWrapped expects a sha256 hex');
  const doc = JSON.stringify({ kind: 'wrapped-hash', subject, sha256: sha256hex, at: new Date().toISOString() });
  return wrapEgress(state, Buffer.from(doc, 'utf8'), peerBlockText, { purpose: 'hash-publication' });
}

// ---------------------------------------------------------------------------
// Addendum D guard. The armor serves Kingmaker; it never processes
// Kingmaker. There is no subject-wrap capability in this module at
// all — this function exists so the refusal is explicit, named, and
// testable rather than an absence someone might "helpfully" fill in.
// ---------------------------------------------------------------------------

export function wrapSubject(subject, _payload) {
  if (subject === 'kingmaker' || subject === 'kingmaker-code' || subject === 'engine') {
    return {
      ok: false,
      error: 'addendum-d-refusal: Kingmaker is never a subject of the armor — it wields the armor (wrapEgress / flowExchange), it is not wrapped, celled, or cataloged by it. Kingmaker code is source-available by design; its traffic is what gets wrapped.',
    };
  }
  return {
    ok: false,
    error: 'armor-native exposes no subject-wrap path at all: this module is egress-only by design (Addendum D). Use wrapEgress for traffic.',
  };
}
