#!/usr/bin/env node
// armor.mjs — Scripture Armor, standalone (Robbie Glover / Ronin Inc)
// Zero-dependency Node >= 22 (node:crypto / node:fs / node:net only).
//
// Closed-loop doctrine: Scripture Armor forms a closed loop within whatever
// system it is applied to. A hash is generated when information LEAVES: every
// wrap registers the package's canary + plaintext SHA-256 + expiry with the
// matching copy's vault daemon (the issued-hash registry). The daemon waits
// for the return hash to match — a returning package is opened only if it is
// exactly what this loop issued, and only after owner approval. A package the
// loop never issued, one whose frame no longer matches its issuance, or one
// already returned is refused as a beacon event. A .scripture file alone,
// anywhere, is inert: unreadable, untranslatable glyphs that were never a
// language, around ciphertext whose key is sealed to a machine that isn't
// there.
//
// This program is format-compatible with the original scripture-wrap v1
// tools: same SCRIPTURE-ARMOR v1 package format, same frame fields, same
// HKDF labels, same glyph alphabet. Packages wrapped by either tool open in
// the other (point --identity-dir at the other store to use its identity).
// The default identity store here is ~/.scripture-armor.
//
// Commands:
//   identity [--label <name>] [--identity-dir <dir>]
//   trust <label> <public-identity-block> [--identity-dir <dir>]
//   wrap <file> --to <label> [--expires <ISO date>] [--identity-dir <dir>]
//             [--register-socket <path>]
//   register <file.scripture>… [--socket <path>] [--identity-dir <dir>]
//   inspect <file.scripture>
//   wrap-repo <dir> --to <label> [--out <dir>] [--chunk-size <bytes>]
//             [--expires <ISO date>] [--identity-dir <dir>]
//   unwrap-repo <wrapped-dir> --into <dir> [--socket <path>]
//             [--daemon-out-dir <dir>] [--identity-dir <dir>]
//   verify <wrapped-dir>

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';

const VERSION = 1;
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB parts in repo mode

// ---------------------------------------------------------------------------
// Paths / store
// ---------------------------------------------------------------------------

export function defaultIdentityDir() {
  return path.join(os.homedir(), '.scripture-armor');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
}

function writeSecret(file, data) {
  fs.writeFileSync(file, data, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
}

// ---------------------------------------------------------------------------
// Key helpers (OKP keys carried as JWK x/d strings)
// ---------------------------------------------------------------------------

const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(s, 'base64');

function pubRawFromX(xB64url) { return Buffer.from(xB64url, 'base64url'); }
export function fingerprintOfRaw(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}
function pubKeyFromX(crv, x) {
  return crypto.createPublicKey({ key: { kty: 'OKP', crv, x }, format: 'jwk' });
}
function privKeyFromXD(crv, x, d) {
  return crypto.createPrivateKey({ key: { kty: 'OKP', crv, x, d }, format: 'jwk' });
}

export function loadIdentity(dir) {
  const file = path.join(dir, 'identity.json');
  if (!fs.existsSync(file)) return null;
  const id = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    ...id,
    sealPriv: privKeyFromXD('X25519', id.seal_pub, id.seal_priv),
    sealPub: pubKeyFromX('X25519', id.seal_pub),
    signPriv: privKeyFromXD('Ed25519', id.sign_pub, id.sign_priv),
    signPub: pubKeyFromX('Ed25519', id.sign_pub),
    sealFp: fingerprintOfRaw(pubRawFromX(id.seal_pub)),
    signFp: fingerprintOfRaw(pubRawFromX(id.sign_pub)),
  };
}

export function createIdentity(dir, label) {
  ensureDir(dir);
  const seal = crypto.generateKeyPairSync('x25519');
  const sign = crypto.generateKeyPairSync('ed25519');
  const sealJwkPub = seal.publicKey.export({ format: 'jwk' });
  const sealJwkPriv = seal.privateKey.export({ format: 'jwk' });
  const signJwkPub = sign.publicKey.export({ format: 'jwk' });
  const signJwkPriv = sign.privateKey.export({ format: 'jwk' });
  const id = {
    v: VERSION,
    label: label || os.hostname() || 'copy',
    created: new Date().toISOString(),
    seal_pub: sealJwkPub.x,
    seal_priv: sealJwkPriv.d,
    sign_pub: signJwkPub.x,
    sign_priv: signJwkPriv.d,
  };
  writeSecret(path.join(dir, 'identity.json'), JSON.stringify(id, null, 2));
  return loadIdentity(dir);
}

export function publicBlock(id) {
  const obj = { v: VERSION, seal_pub: id.seal_pub, sign_pub: id.sign_pub, label: id.label };
  return b64(Buffer.from(JSON.stringify(obj), 'utf8'));
}

export function parsePublicBlock(block) {
  const obj = JSON.parse(unb64(block.trim()).toString('utf8'));
  if (obj.v !== VERSION || !obj.seal_pub || !obj.sign_pub) {
    throw new Error('not a scripture public identity block');
  }
  // Garbage key material is refused here, not discovered at first wrap:
  // both public keys must be real 32-byte X25519 / Ed25519 points.
  for (const [field, crv] of [['seal_pub', 'X25519'], ['sign_pub', 'Ed25519']]) {
    const raw = pubRawFromX(obj[field]);
    if (raw.length !== 32) throw new Error(`invalid key material in public identity block (${field})`);
    try { pubKeyFromX(crv, obj[field]); } catch {
      throw new Error(`invalid key material in public identity block (${field})`);
    }
  }
  return obj;
}

export function loadAddressBook(dir) {
  const file = path.join(dir, 'addressbook.json');
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function saveAddressBook(dir, book) {
  ensureDir(dir);
  writeSecret(path.join(dir, 'addressbook.json'), JSON.stringify(book, null, 2));
}

// ---------------------------------------------------------------------------
// AEAD (ChaCha20-Poly1305) — Layer 1, the actual math
// ---------------------------------------------------------------------------

function aeadSeal(key, plaintext) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, ct, tag: cipher.getAuthTag() };
}

function aeadOpen(key, nonce, ct, tag) {
  const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

// Seal a file key to a recipient's X25519 public key (ECDH + HKDF-SHA256).
function sealKeyToRecipient(fileKey, recipientSealPubX) {
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPubRaw = pubRawFromX(eph.publicKey.export({ format: 'jwk' }).x);
  const shared = crypto.diffieHellman({
    privateKey: eph.privateKey,
    publicKey: pubKeyFromX('X25519', recipientSealPubX),
  });
  const wrapKey = Buffer.from(crypto.hkdfSync(
    'sha256', shared, ephPubRaw, Buffer.from('scripture-wrap/file-key/v1'), 32));
  const sealed = aeadSeal(wrapKey, fileKey);
  return {
    eph_pub: ephPubRaw.toString('base64url'),
    key_nonce: b64(sealed.nonce),
    key_ct: b64(Buffer.concat([sealed.ct, sealed.tag])),
  };
}

export function unsealFileKey(sealPriv, frame) {
  const ephPubRaw = Buffer.from(frame.eph_pub, 'base64url');
  const ephPub = crypto.createPublicKey({
    key: { kty: 'OKP', crv: 'X25519', x: frame.eph_pub }, format: 'jwk',
  });
  const shared = crypto.diffieHellman({ privateKey: sealPriv, publicKey: ephPub });
  const wrapKey = Buffer.from(crypto.hkdfSync(
    'sha256', shared, ephPubRaw, Buffer.from('scripture-wrap/file-key/v1'), 32));
  const blob = unb64(frame.key_ct);
  const ct = blob.subarray(0, blob.length - 16);
  const tag = blob.subarray(blob.length - 16);
  return aeadOpen(wrapKey, unb64(frame.key_nonce), ct, tag);
}

// Open the armored payload (ct||tag) with the recovered file key.
export function openSealedFile(fileKey, frame, payload) {
  const ct = payload.subarray(0, payload.length - 16);
  const tag = payload.subarray(payload.length - 16);
  return aeadOpen(fileKey, unb64(frame.file_nonce), ct, tag);
}

// ---------------------------------------------------------------------------
// Glyph armor (Layer 2) — a visible skin, keyed per package, never the math.
// Alphabet: Private Use Area U+E000..U+E07F (128) + Linear A U+10600..U+1063F
// (64 decoys) + Cuneiform U+12000..U+1203F (64 decoys) = 256 glyphs, so each
// payload byte is exactly one glyph. The alphabet order is permuted by a
// Fisher-Yates shuffle driven by an HKDF stream seeded from the package's
// armor_seed, so the encoding changes with every package.
// ---------------------------------------------------------------------------

const GLYPH_BASE = (() => {
  const out = [];
  for (let cp = 0xE000; cp <= 0xE07F; cp++) out.push(cp);
  for (let cp = 0x10600; cp <= 0x1063F; cp++) out.push(cp);
  for (let cp = 0x12000; cp <= 0x1203F; cp++) out.push(cp);
  return out;
})();

function hkdfStream(seedBytes, info, length) {
  return Buffer.from(crypto.hkdfSync(
    'sha256', seedBytes, Buffer.from('scripture-armor'), Buffer.from(info), length));
}

export function permutedAlphabet(armorSeed) {
  const stream = hkdfStream(armorSeed, 'glyph-perm/v1', 4096);
  let cursor = 0;
  const randBelow = (n) => {
    const limit = 65536 - (65536 % n);
    for (;;) {
      if (cursor + 2 > stream.length) throw new Error('perm stream exhausted');
      const v = stream.readUInt16BE(cursor); cursor += 2;
      if (v < limit) return v % n;
    }
  };
  const idx = GLYPH_BASE.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = randBelow(i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  // alphabet[byteValue] = glyph char
  return idx.map((baseIdx) => String.fromCodePoint(GLYPH_BASE[baseIdx]));
}

export function armorEncode(payload, armorSeed) {
  const alphabet = permutedAlphabet(armorSeed);
  const chars = new Array(payload.length);
  for (let i = 0; i < payload.length; i++) chars[i] = alphabet[payload[i]];
  const lines = [];
  for (let i = 0; i < chars.length; i += 48) lines.push(chars.slice(i, i + 48).join(''));
  return lines.join('\n');
}

export function armorDecode(bodyText, armorSeed) {
  const alphabet = permutedAlphabet(armorSeed);
  const inverse = new Map();
  alphabet.forEach((glyph, byteVal) => inverse.set(glyph, byteVal));
  const bytes = [];
  for (const ch of bodyText) {
    if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') continue;
    const v = inverse.get(ch);
    if (v === undefined) throw new Error('armor body contains a foreign glyph');
    bytes.push(v);
  }
  return Buffer.from(bytes);
}

// ---------------------------------------------------------------------------
// Frame — metadata that surrounds the payload, Ed25519-signed.
// ---------------------------------------------------------------------------

export const FRAME_FIELDS = [
  'v', 'canary', 'created', 'expiry', 'sha256',
  'sender_sign_fp', 'sender_sign_pub', 'recipient_seal_fp',
  'armor_seed', 'eph_pub', 'key_nonce', 'key_ct', 'file_nonce',
];

export function canonicalFrame(frame) {
  const ordered = {};
  for (const f of FRAME_FIELDS) ordered[f] = frame[f] ?? null;
  return JSON.stringify(ordered);
}

export function frameSignData(frame, bodyText) {
  const bodyHash = crypto.createHash('sha256').update(bodyText, 'utf8').digest('hex');
  return Buffer.from(canonicalFrame(frame) + '\n' + bodyHash, 'utf8');
}

export function parseScriptureFile(text) {
  const lines = text.split('\n');
  if (lines[0].trim() !== 'SCRIPTURE-ARMOR v1') {
    throw new Error('missing SCRIPTURE-ARMOR v1 header');
  }
  const frame = JSON.parse(lines[1]);
  const body = lines.slice(2).join('\n').replace(/\n+$/, '');
  return { frame, body };
}

export function verifyFrameSignature(frame, body) {
  try {
    const pub = pubKeyFromX('Ed25519', frame.sender_sign_pub);
    return crypto.verify(null, frameSignData(frame, body), pub, unb64(frame.sig));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sealing — one buffer in, one complete package out. This is the exact v1
// wrap operation; `wrap`, `wrap-repo` parts and the repo manifest all use it.
// ---------------------------------------------------------------------------

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sealPlaintext(plaintext, me, peer, { expires = null } = {}) {
  const fileKey = crypto.randomBytes(32);
  const sealedFile = aeadSeal(fileKey, plaintext);
  const payload = Buffer.concat([sealedFile.ct, sealedFile.tag]); // armored body
  const sealedKey = sealKeyToRecipient(fileKey, peer.seal_pub);

  const armorSeed = crypto.randomBytes(16);
  const frame = {
    v: VERSION,
    canary: crypto.randomUUID(),
    created: new Date().toISOString(),
    expiry: expires ? new Date(expires).toISOString() : null,
    sha256: sha256Hex(plaintext),
    sender_sign_fp: me.signFp,
    sender_sign_pub: me.sign_pub,
    recipient_seal_fp: fingerprintOfRaw(pubRawFromX(peer.seal_pub)),
    armor_seed: b64(armorSeed),
    eph_pub: sealedKey.eph_pub,
    key_nonce: sealedKey.key_nonce,
    key_ct: sealedKey.key_ct,
    file_nonce: b64(sealedFile.nonce),
  };
  const body = armorEncode(payload, armorSeed);
  frame.sig = b64(crypto.sign(null, frameSignData(frame, body), me.signPriv));
  const text = `SCRIPTURE-ARMOR v1\n${JSON.stringify(frame)}\n${body}\n`;
  return { frame, text };
}

// ---------------------------------------------------------------------------
// Egress registration — the hash generated when information leaves.
//
// Every wrap registers the package's issuance (canary, plaintext SHA-256,
// recipient seal fingerprint, sender sign fingerprint, expiry) with the
// vault daemon of the loop it was sealed for. The daemon keeps the
// issued-hash registry; the return-match at unwrap time is checked against
// it. If the daemon cannot be reached at wrap time the issuance is NOT
// silently skipped: it is queued in registry-outbox.jsonl (mode 0600) in
// the wrapping identity's store, and the queue syncs on the next
// successful registration contact (any later wrap or an explicit
// `register` run). Until an issuance syncs, the daemon will refuse that
// package as never-issued — that is the doctrine working as designed.
// ---------------------------------------------------------------------------

function daemonRpc(socketPath, obj, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    let buf = '';
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; try { conn.destroy(); } catch {} reject(e); } };
    conn.setTimeout(timeoutMs, () => fail(new Error('daemon-rpc-timeout')));
    conn.on('connect', () => conn.write(JSON.stringify(obj) + '\n'));
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0 && !settled) {
        settled = true;
        conn.end();
        try { resolve(JSON.parse(buf.slice(0, idx))); } catch (e) { reject(e); }
      }
    });
    conn.on('error', fail);
  });
}

function outboxPath(dir) { return path.join(dir, 'registry-outbox.jsonl'); }

function readOutbox(dir) {
  try {
    return fs.readFileSync(outboxPath(dir), 'utf8')
      .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch { return []; }
}

function writeOutbox(dir, entries) {
  const file = outboxPath(dir);
  if (!entries.length) { try { fs.unlinkSync(file); } catch {} return; }
  ensureDir(dir);
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
}

function frameToIssuance(frame) {
  return {
    canary: frame.canary,
    sha256: frame.sha256,
    recipient_seal_fp: frame.recipient_seal_fp,
    sender_sign_fp: frame.sender_sign_fp,
    expiry: frame.expiry ?? null,
    issued_at: frame.created || new Date().toISOString(),
  };
}

// Register a batch of issuances (plus any queued outbox entries) with the
// daemon at socketPath. Returns {synced, queued, refused}. A daemon that
// answers and refuses an entry (wrong recipient, canary conflict) is a
// configuration fact, not a transient failure: refused entries are dropped
// with a warning rather than queued forever. Only an unreachable daemon
// queues.
async function registerIssuances(dir, socketPath, frames) {
  const fresh = frames.map(frameToIssuance);
  const byCanary = new Map();
  for (const e of [...readOutbox(dir), ...fresh]) if (!byCanary.has(e.canary)) byCanary.set(e.canary, e);
  const all = [...byCanary.values()];
  if (!all.length) return { synced: 0, queued: 0, refused: [] };
  let resp;
  try {
    resp = await daemonRpc(socketPath, { cmd: 'register', entries: all });
  } catch {
    writeOutbox(dir, all);
    return { synced: 0, queued: all.length, refused: [] };
  }
  if (!resp || resp.ok !== true) {
    throw new Error(`daemon refused registration: ${resp ? resp.error || JSON.stringify(resp) : 'no response'}`);
  }
  writeOutbox(dir, []); // synced (or definitively refused) — the queue clears
  return { synced: resp.registered || 0, queued: 0, refused: resp.refused || [] };
}

function reportRegistration(what, res) {
  if (res.synced) console.error(`registered: ${res.synced} issuance(s) recorded with the vault daemon (${what})`);
  if (res.queued) {
    console.error(`WARNING: vault daemon unreachable — ${res.queued} issuance(s) queued in registry-outbox.jsonl.`);
    console.error('         Queued packages are refused as never-issued until the queue syncs (next wrap or `register`).');
  }
  for (const r of res.refused || []) {
    console.error(`WARNING: daemon refused issuance ${r.canary || '?'}: ${r.error}`);
  }
}

function registrationSocket(flags, dir) {
  if (flags['register-socket']) return path.resolve(flags['register-socket']);
  if (flags.socket) return path.resolve(flags.socket);
  return path.join(dir, 'vaultd.sock');
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function parseFlags(args) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      flags[args[i].slice(2)] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
    } else pos.push(args[i]);
  }
  return { flags, pos };
}

function identityDir(flags) {
  return flags['identity-dir'] ? path.resolve(flags['identity-dir']) : defaultIdentityDir();
}

function loadSenderAndPeer(flags) {
  const to = flags.to;
  if (!to) throw new Error('missing --to <label>');
  const dir = identityDir(flags);
  const me = loadIdentity(dir);
  if (!me) throw new Error('no identity in this copy — run `identity` first');
  const book = loadAddressBook(dir);
  const peer = book[to];
  if (!peer) throw new Error(`no trusted peer "${to}" — run trust first`);
  return { me, peer, dir };
}

function cmdIdentity(flags) {
  const dir = identityDir(flags);
  let id = loadIdentity(dir);
  if (!id) {
    id = createIdentity(dir, flags.label);
    console.error(`identity created in ${dir}`);
  } else {
    console.error(`identity loaded from ${dir}`);
  }
  console.error(`label:      ${id.label}`);
  console.error(`seal fp:    ${id.sealFp}`);
  console.error(`sign fp:    ${id.signFp}`);
  // The portable public block — the ONLY thing on stdout:
  console.log(publicBlock(id));
}

function cmdTrust(flags, pos) {
  const [label, block] = pos;
  if (!label || !block) throw new Error('usage: trust <label> <public-identity-block>');
  const peer = parsePublicBlock(block);
  const dir = identityDir(flags);
  const book = loadAddressBook(dir);
  book[label] = peer;
  saveAddressBook(dir, book);
  const sealFp = fingerprintOfRaw(pubRawFromX(peer.seal_pub));
  const signFp = fingerprintOfRaw(pubRawFromX(peer.sign_pub));
  console.log(`trusted "${label}"  seal fp ${sealFp.slice(0, 16)}…  sign fp ${signFp.slice(0, 16)}…`);
}

async function cmdWrap(flags, pos) {
  const [file] = pos;
  if (!file) throw new Error('usage: wrap <file> --to <label>');
  const { me, peer, dir } = loadSenderAndPeer(flags);
  const plaintext = fs.readFileSync(file);
  const { frame, text } = sealPlaintext(plaintext, me, peer, { expires: flags.expires || null });
  const out = `${file}.scripture`;
  fs.writeFileSync(out, text, { mode: 0o644 });
  console.log(out);
  console.error(`canary:  ${frame.canary}`);
  console.error(`to:      ${flags.to} (seal fp ${frame.recipient_seal_fp.slice(0, 16)}…)`);
  console.error(`sha256:  ${frame.sha256}`);
  // Egress: the hash is generated as the information leaves — register it.
  const res = await registerIssuances(dir, registrationSocket(flags, dir), [frame]);
  reportRegistration('wrap', res);
}

async function cmdRegister(flags, pos) {
  if (!pos.length) throw new Error('usage: register <file.scripture>… [--socket <path>] [--identity-dir <dir>]');
  const dir = identityDir(flags);
  const frames = pos.map((f) => parseScriptureFile(fs.readFileSync(f, 'utf8')).frame);
  const res = await registerIssuances(dir, registrationSocket(flags, dir), frames);
  reportRegistration('register', res);
  if (res.queued) process.exitCode = 1;
  console.log(`registered ${res.synced}, queued ${res.queued}, refused ${(res.refused || []).length}`);
}

function cmdInspect(flags, pos) {
  const [file] = pos;
  if (!file) throw new Error('usage: inspect <file.scripture>');
  const { frame, body } = parseScriptureFile(fs.readFileSync(file, 'utf8'));
  const dir = identityDir(flags);
  const me = loadIdentity(dir);
  const book = loadAddressBook(dir);
  let senderLabel = null;
  for (const [label, peer] of Object.entries(book)) {
    if (fingerprintOfRaw(pubRawFromX(peer.sign_pub)) === frame.sender_sign_fp) senderLabel = label;
  }
  const sigOk = verifyFrameSignature(frame, body);
  if (!sigOk) {
    // inspect is the tool pointed at surfaced data — a package that does not
    // verify is a beacon event here too, same record shape as the daemon's.
    // Sight, not strike: the record is emitted and filed locally; nothing
    // calls out.
    const record = {
      event: 'beacon',
      canary: frame.canary ?? null,
      sha256: frame.sha256 ?? null,
      reason_class: 'signature-invalid',
      presented_path: path.resolve(file),
      surface: { daemon_label: me ? me.label : null, seal_fp: me ? me.sealFp : null, socket: null, via: 'inspect' },
      ts: new Date().toISOString(),
    };
    console.error(`BEACON ${JSON.stringify(record)}`);
    if (fs.existsSync(dir)) {
      try { fs.appendFileSync(path.join(dir, 'beacon.log'), JSON.stringify(record) + '\n', { mode: 0o600 }); } catch {}
    }
  }
  console.log(`canary:        ${frame.canary}`);
  console.log(`created:       ${frame.created}`);
  console.log(`expiry:        ${frame.expiry ?? '(none)'}`);
  console.log(`sha256:        ${frame.sha256}  (of the sealed plaintext)`);
  console.log(`sender:        sign fp ${frame.sender_sign_fp}${senderLabel ? `  (trusted as "${senderLabel}")` : '  (not in address book)'}`);
  console.log(`recipient:     seal fp ${frame.recipient_seal_fp}${me && me.sealFp === frame.recipient_seal_fp ? '  (THIS copy — the vault daemon here can open it, with owner approval)' : ''}`);
  console.log(`signature:     ${sigOk ? 'VALID' : 'INVALID'}`);
  if (!sigOk) console.log('beacon:        EMITTED (signature-invalid) — record on stderr and in beacon.log');
  console.log(`armor:         ${[...body.replace(/\n/g, '')].length} glyphs`);
}

// ---------------------------------------------------------------------------
// Repo mode — wrap / unwrap / verify an entire tree.
//
// A repo wrap produces:
//   <out>/MANIFEST.scripture        the index package (the manifest, sealed)
//   <out>/files/<relpath>.partNNNN.scripture   one v1 package per chunk
//
// Files are read in fixed-size chunks (default 4 MiB). Peak memory is a few
// chunk-sized buffers plus one chunk's glyph text, no matter how large the
// file or the repo is — a 10 GB file wraps exactly like a 10 KB one, it just
// produces more parts. The manifest (path, size, SHA-256, mode per file;
// SHA-256 per part) is hashed whole-file incrementally as chunks stream by,
// then sealed as one ordinary package.
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set(['.git', 'node_modules']);

function toPosix(rel) { return rel.split(path.sep).join('/'); }

function scanTree(rootAbs, excludeAbs) {
  const files = [];
  const dirs = [];
  const skipped = [];
  const walk = (rel) => {
    const abs = rel ? path.join(rootAbs, rel) : rootAbs;
    const entries = fs.readdirSync(abs, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const childRel = rel ? path.join(rel, ent.name) : ent.name;
      const childAbs = path.join(rootAbs, childRel);
      if (excludeAbs && (childAbs === excludeAbs || childAbs.startsWith(excludeAbs + path.sep))) continue;
      if (ent.isSymbolicLink()) {
        skipped.push({ path: toPosix(childRel), reason: 'symlink (not followed)' });
      } else if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue; // excluded by rule, silently
        dirs.push(toPosix(childRel));
        walk(childRel);
      } else if (ent.isFile()) {
        files.push(toPosix(childRel));
      } else {
        skipped.push({ path: toPosix(childRel), reason: 'not a regular file' });
      }
    }
  };
  walk('');
  files.sort();
  dirs.sort();
  return { files, dirs, skipped };
}

function* readChunks(fd, chunkSize) {
  const buf = Buffer.alloc(chunkSize);
  let n;
  while ((n = fs.readSync(fd, buf, 0, chunkSize, null)) > 0) {
    yield Buffer.from(buf.subarray(0, n)); // copy: buf is reused
  }
}

function partName(index) {
  return `.part${String(index).padStart(4, '0')}.scripture`;
}

async function cmdWrapRepo(flags, pos) {
  const [srcArg] = pos;
  if (!srcArg) throw new Error('usage: wrap-repo <dir> --to <label> [--out <dir>]');
  const srcAbs = path.resolve(srcArg);
  if (!fs.statSync(srcAbs).isDirectory()) throw new Error(`${srcArg} is not a directory`);
  const { me, peer, dir } = loadSenderAndPeer(flags);
  const chunkSize = flags['chunk-size'] ? Number(flags['chunk-size']) : DEFAULT_CHUNK_SIZE;
  if (!Number.isFinite(chunkSize) || chunkSize < 1024) throw new Error('bad --chunk-size');
  const expires = flags.expires || null;
  const outAbs = flags.out ? path.resolve(flags.out) : `${srcAbs}.scripture-repo`;
  if (outAbs === srcAbs) throw new Error('--out must differ from the source dir');

  const { files, dirs, skipped } = scanTree(srcAbs, outAbs);
  fs.mkdirSync(path.join(outAbs, 'files'), { recursive: true });

  const manifest = {
    format: 'scripture-armor-repo/1',
    created: new Date().toISOString(),
    chunkSize,
    sender_sign_fp: me.signFp,
    recipient_seal_fp: fingerprintOfRaw(pubRawFromX(peer.seal_pub)),
    expiry: expires ? new Date(expires).toISOString() : null,
    dirs,
    files: [],
    skipped,
    fileCount: 0,
    totalBytes: 0,
    partCount: 0,
  };

  const issuedFrames = [];
  for (const rel of files) {
    const abs = path.join(srcAbs, rel);
    const st = fs.statSync(abs);
    const wholeHash = crypto.createHash('sha256');
    const entry = { path: rel, size: st.size, sha256: null, mode: st.mode & 0o7777, parts: [] };
    const fd = fs.openSync(abs, 'r');
    try {
      let idx = 0;
      for (const chunk of readChunks(fd, chunkSize)) {
        wholeHash.update(chunk);
        const { frame, text } = sealPlaintext(chunk, me, peer, { expires });
        issuedFrames.push(frame);
        const pkgRel = `files/${rel}${partName(idx)}`;
        const pkgAbs = path.join(outAbs, pkgRel);
        fs.mkdirSync(path.dirname(pkgAbs), { recursive: true });
        fs.writeFileSync(pkgAbs, text, { mode: 0o644 });
        entry.parts.push({ package: pkgRel, size: chunk.length, sha256: frame.sha256, canary: frame.canary });
        idx++;
      }
    } finally {
      fs.closeSync(fd);
    }
    entry.sha256 = wholeHash.digest('hex');
    manifest.files.push(entry);
    manifest.fileCount++;
    manifest.totalBytes += st.size;
    manifest.partCount += entry.parts.length;
  }

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  const sealedManifest = sealPlaintext(manifestBuf, me, peer, { expires });
  fs.writeFileSync(path.join(outAbs, 'MANIFEST.scripture'), sealedManifest.text, { mode: 0o644 });
  issuedFrames.push(sealedManifest.frame);

  // RESTORE-INFO.json — a cleartext, ADVISORY sidecar stating the restore
  // scale (file count, part count, total bytes). It exists so the scale can
  // be shown in the manifest's approval prompt before anything is opened.
  // It is not trusted: unwrap-repo cross-checks it against the sealed
  // manifest after the manifest is opened, and refuses on any divergence.
  const restoreInfo = {
    format: 'scripture-armor-restore-info/1',
    created: new Date().toISOString(),
    fileCount: manifest.fileCount,
    partCount: manifest.partCount,
    totalBytes: manifest.totalBytes,
  };
  fs.writeFileSync(path.join(outAbs, 'RESTORE-INFO.json'), JSON.stringify(restoreInfo, null, 2) + '\n', { mode: 0o644 });

  console.log(outAbs);
  console.error(`files:    ${manifest.fileCount} (${manifest.totalBytes} bytes) in ${manifest.partCount} packages`);
  console.error(`manifest: canary ${sealedManifest.frame.canary}`);
  console.error(`to:       ${flags.to} (seal fp ${manifest.recipient_seal_fp.slice(0, 16)}…)`);
  for (const s of skipped) console.error(`skipped:  ${s.path} — ${s.reason}`);

  // Egress: every part and the manifest are registered as issued.
  const res = await registerIssuances(dir, registrationSocket(flags, dir), issuedFrames);
  reportRegistration('wrap-repo', res);
}

// --- daemon client (unwrap-repo only; approval stays the owner's act) -----

function rpcOnce(socketPath, obj) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    let buf = '';
    conn.on('connect', () => conn.write(JSON.stringify(obj) + '\n'));
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) { conn.end(); resolve(JSON.parse(buf.slice(0, idx))); }
    });
    conn.on('error', reject);
  });
}

function rpcUnwrap(socketPath, pkgAbs, outName, context = null) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath);
    let buf = '';
    const msgs = [];
    conn.on('connect', () => conn.write(JSON.stringify({ cmd: 'unwrap', path: pkgAbs, out: outName, context }) + '\n'));
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        msgs.push(msg);
        if (msg.state === 'pending-approval') {
          console.error(`pending approval: ${msg.canary} — owner runs: node vaultd.mjs approve --id ${msg.id}`);
        }
        if (msg.state === 'unwrapped' || msg.ok === false) { conn.end(); resolve(msgs); return; }
      }
    });
    conn.on('error', reject);
    conn.on('close', () => resolve(msgs));
  });
}

async function cmdUnwrapRepo(flags, pos) {
  const [wrappedArg] = pos;
  if (!wrappedArg || !flags.into) {
    throw new Error('usage: unwrap-repo <wrapped-dir> --into <dir> [--socket <path>] [--daemon-out-dir <dir>]');
  }
  const wrappedAbs = path.resolve(wrappedArg);
  const intoAbs = path.resolve(flags.into);
  const dir = identityDir(flags);
  const socketPath = flags.socket ? path.resolve(flags.socket) : path.join(dir, 'vaultd.sock');
  const daemonOut = flags['daemon-out-dir'] ? path.resolve(flags['daemon-out-dir']) : path.join(dir, 'out');

  const status = await rpcOnce(socketPath, { cmd: 'status' }).catch((e) => {
    throw new Error(`cannot reach vaultd at ${socketPath} (${e.message}) — start it: node vaultd.mjs serve`);
  });
  if (!status.ok) throw new Error(`vaultd status not ok: ${JSON.stringify(status)}`);
  console.error(`vaultd: ${status.label}  seal fp ${String(status.seal_fp).slice(0, 16)}…`);

  const unwrapOne = async (pkgAbs, outName, context = null) => {
    const msgs = await rpcUnwrap(socketPath, pkgAbs, outName, context);
    const last = msgs[msgs.length - 1];
    if (!last || last.state !== 'unwrapped') {
      throw new Error(`daemon did not unwrap ${path.basename(pkgAbs)}: ${last ? last.error || JSON.stringify(last) : 'no response'}`);
    }
    const staged = path.join(daemonOut, outName);
    const data = fs.readFileSync(staged);
    fs.unlinkSync(staged);
    return data;
  };

  // Restore scale, declared by the wrapped tree's cleartext sidecar
  // (advisory only — the sealed manifest is cross-checked against it below,
  // before anything is written). Trees wrapped before RESTORE-INFO existed
  // declare nothing; their counts are still validated against themselves.
  let restoreInfo = null;
  try {
    const ri = JSON.parse(fs.readFileSync(path.join(wrappedAbs, 'RESTORE-INFO.json'), 'utf8'));
    if (ri && ri.format === 'scripture-armor-restore-info/1') restoreInfo = ri;
  } catch {}
  const manifestContext = restoreInfo
    ? `repo-manifest restore: ${restoreInfo.fileCount} files, ${restoreInfo.totalBytes} bytes, ` +
      `${restoreInfo.partCount} packages (declared by RESTORE-INFO.json; verified against the sealed manifest once opened)`
    : 'repo-manifest restore: scale not declared by this tree (no RESTORE-INFO.json); ' +
      'counts verified against the sealed manifest once opened';

  // 1) the manifest — the index package — through the daemon like everything else
  const manifestPkg = path.join(wrappedAbs, 'MANIFEST.scripture');
  if (!fs.existsSync(manifestPkg)) throw new Error(`no MANIFEST.scripture in ${wrappedArg}`);
  const manifestBuf = await unwrapOne(manifestPkg, 'repo-manifest.json', manifestContext);
  const manifest = JSON.parse(manifestBuf.toString('utf8'));
  if (manifest.format !== 'scripture-armor-repo/1') throw new Error('unrecognized manifest format');
  if (manifest.recipient_seal_fp !== status.seal_fp) {
    throw new Error('manifest was sealed to a different copy than this daemon');
  }
  console.error(`manifest: ${manifest.fileCount} files, ${manifest.partCount} packages, created ${manifest.created}`);

  // 1b) validate the manifest against itself and against the declared
  // scale BEFORE anything is created on disk. A manifest whose declared
  // counts disagree with its own entries — or with the scale the owner
  // saw in the approval prompt — restores nothing.
  const actualParts = manifest.files.reduce((n, f) => n + (f.parts ? f.parts.length : 0), 0);
  const actualBytes = manifest.files.reduce((n, f) => n + (f.size || 0), 0);
  if (manifest.fileCount !== manifest.files.length || manifest.partCount !== actualParts ||
      manifest.totalBytes !== actualBytes) {
    throw new Error(
      `manifest count mismatch: declares ${manifest.fileCount} files / ${manifest.partCount} parts / ` +
      `${manifest.totalBytes} bytes, contains ${manifest.files.length} files / ${actualParts} parts / ${actualBytes} bytes`);
  }
  if (restoreInfo && (restoreInfo.fileCount !== manifest.fileCount ||
      restoreInfo.partCount !== manifest.partCount || restoreInfo.totalBytes !== manifest.totalBytes)) {
    throw new Error(
      `restore scale mismatch: approval prompt declared ${restoreInfo.fileCount} files / ${restoreInfo.totalBytes} bytes, ` +
      `sealed manifest declares ${manifest.fileCount} files / ${manifest.totalBytes} bytes — refusing`);
  }

  // Symlink guard: no component of any path we create or write through may
  // be a symlink. lstat every existing component from the restore root
  // down; a symlinked component means the write would escape the target.
  const assertNoSymlinks = (relPosix) => {
    const segs = relPosix ? relPosix.split('/').filter(Boolean) : [];
    let cur = intoAbs;
    const probe = (p, label) => {
      let st;
      try { st = fs.lstatSync(p); } catch { return false; } // absent — nothing below it can exist yet
      if (st.isSymbolicLink()) throw new Error(`restore path crosses a symlink at ${label} — refusing`);
      return true;
    };
    if (!probe(cur, '(restore root)')) return;
    for (let i = 0; i < segs.length; i++) {
      cur = path.join(cur, segs[i]);
      if (!probe(cur, segs.slice(0, i + 1).join('/'))) break;
    }
  };
  {
    let rootStat = null;
    try { rootStat = fs.lstatSync(intoAbs); } catch {}
    if (rootStat && rootStat.isSymbolicLink()) {
      throw new Error('restore target itself is a symlink — refusing');
    }
  }

  // 2) every file, part by part, hash-checked against the manifest
  fs.mkdirSync(intoAbs, { recursive: true });
  for (const d of manifest.dirs || []) {
    const rel = d.split('/');
    if (rel.includes('..')) throw new Error(`manifest dir escapes target: ${d}`);
    assertNoSymlinks(d);
    fs.mkdirSync(path.join(intoAbs, d), { recursive: true });
  }
  let restored = 0;
  for (const entry of manifest.files) {
    const segs = entry.path.split('/');
    if (segs.includes('..') || path.isAbsolute(entry.path)) {
      throw new Error(`manifest path escapes target: ${entry.path}`);
    }
    assertNoSymlinks(entry.path);
    const dest = path.join(intoAbs, entry.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    assertNoSymlinks(entry.path); // re-check after creating parents
    // Every part must resolve inside the wrapped tree — checked for the
    // whole file before the destination is opened, so a refusal here
    // leaves nothing behind.
    for (const part of entry.parts) {
      const pkgAbs = path.resolve(wrappedAbs, part.package);
      if (!(pkgAbs === wrappedAbs || pkgAbs.startsWith(wrappedAbs + path.sep))) {
        throw new Error(`manifest part escapes the wrapped tree: ${part.package}`);
      }
    }
    const wholeHash = crypto.createHash('sha256');
    const fd = fs.openSync(dest, 'w');
    try {
      let pIdx = 0;
      for (const part of entry.parts) {
        const pkgAbs = path.join(wrappedAbs, part.package);
        if (!fs.existsSync(pkgAbs)) throw new Error(`missing package ${part.package}`);
        const data = await unwrapOne(pkgAbs, `part-${entry.path.replace(/[^A-Za-z0-9._-]/g, '_')}-${pIdx}.bin`);
        if (sha256Hex(data) !== part.sha256) {
          throw new Error(`part hash mismatch: ${entry.path} part ${pIdx} (manifest ${part.sha256}, got ${sha256Hex(data)})`);
        }
        wholeHash.update(data);
        fs.writeSync(fd, data);
        pIdx++;
      }
    } finally {
      fs.closeSync(fd);
    }
    const digest = wholeHash.digest('hex');
    if (digest !== entry.sha256) {
      throw new Error(`file hash mismatch: ${entry.path} (manifest ${entry.sha256}, got ${digest})`);
    }
    // Manifest modes are masked to 0o777 on restore: setuid/setgid/sticky
    // bits recorded in a manifest are never applied to restored files.
    if (entry.mode != null) { try { fs.chmodSync(dest, entry.mode & 0o777); } catch {} }
    restored++;
    console.error(`restored: ${entry.path} (${entry.size} bytes, ${entry.parts.length} parts)`);
  }
  console.log(intoAbs);
  console.error(`done: ${restored}/${manifest.fileCount} files restored byte-for-byte under ${intoAbs}`);
}

// --- verify: signatures + structure, no unwrap -----------------------------

function cmdVerify(flags, pos) {
  const [wrappedArg] = pos;
  if (!wrappedArg) throw new Error('usage: verify <wrapped-dir>');
  const wrappedAbs = path.resolve(wrappedArg);
  let failures = 0;
  const fail = (msg) => { failures++; console.log(`FAIL  ${msg}`); };

  const manifestPkg = path.join(wrappedAbs, 'MANIFEST.scripture');
  let manifestFrame = null;
  if (!fs.existsSync(manifestPkg)) {
    fail('MANIFEST.scripture missing');
  } else {
    try {
      const { frame, body } = parseScriptureFile(fs.readFileSync(manifestPkg, 'utf8'));
      manifestFrame = frame;
      if (verifyFrameSignature(frame, body)) {
        console.log(`OK    MANIFEST.scripture  signature VALID  canary ${frame.canary}  manifest sha256 ${frame.sha256}`);
      } else {
        fail('MANIFEST.scripture  signature INVALID');
      }
    } catch (err) {
      fail(`MANIFEST.scripture  unparseable: ${err.message}`);
    }
  }

  const filesRoot = path.join(wrappedAbs, 'files');
  const groups = new Map(); // relpath -> [{idx, frame, ok, file}]
  if (!fs.existsSync(filesRoot)) {
    fail('files/ directory missing');
  } else {
    const walkPkgs = (rel) => {
      const abs = rel ? path.join(filesRoot, rel) : filesRoot;
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        const childRel = rel ? path.join(rel, ent.name) : ent.name;
        if (ent.isDirectory()) walkPkgs(childRel);
        else if (ent.isFile() && ent.name.endsWith('.scripture')) {
          const posixRel = toPosix(childRel);
          const m = posixRel.match(/^(.*)\.part(\d{4})\.scripture$/);
          const base = m ? m[1] : posixRel.replace(/\.scripture$/, '');
          const idx = m ? Number(m[2]) : 0;
          if (!groups.has(base)) groups.set(base, []);
          groups.get(base).push({ idx, rel: posixRel });
        }
      }
    };
    walkPkgs('');
  }

  let okFiles = 0;
  for (const base of [...groups.keys()].sort()) {
    const parts = groups.get(base).sort((a, b) => a.idx - b.idx);
    const problems = [];
    parts.forEach((p, i) => { if (p.idx !== i) problems.push(`part index gap at ${p.idx}`); });
    for (const p of parts) {
      try {
        const { frame, body } = parseScriptureFile(fs.readFileSync(path.join(filesRoot, p.rel), 'utf8'));
        if (!verifyFrameSignature(frame, body)) problems.push(`${p.rel}: signature INVALID`);
        if (manifestFrame) {
          if (frame.sender_sign_fp !== manifestFrame.sender_sign_fp) problems.push(`${p.rel}: sender differs from manifest`);
          if (frame.recipient_seal_fp !== manifestFrame.recipient_seal_fp) problems.push(`${p.rel}: recipient differs from manifest`);
          if (frame.expiry && Date.parse(frame.expiry) < Date.now()) problems.push(`${p.rel}: expired ${frame.expiry}`);
        }
      } catch (err) {
        problems.push(`${p.rel}: unparseable: ${err.message}`);
      }
    }
    if (problems.length) {
      for (const pr of problems) fail(`${base}  ${pr}`);
    } else {
      okFiles++;
      console.log(`OK    ${base}  (${parts.length} part${parts.length === 1 ? '' : 's'}, signatures VALID)`);
    }
  }

  // note: zero-byte files have no packages by design; they exist only in the
  // sealed manifest and are recreated at unwrap. verify cannot see them.
  console.log(`verify: ${okFiles} file(s) OK, ${failures} failure(s)`);
  if (failures) process.exitCode = 1;
}

// ---------------------------------------------------------------------------

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parseFlags(rest);
  const done = (p) => Promise.resolve(p).catch((err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  });
  try {
    if (cmd === 'identity') cmdIdentity(flags);
    else if (cmd === 'trust') cmdTrust(flags, pos);
    else if (cmd === 'wrap') done(cmdWrap(flags, pos));
    else if (cmd === 'register') done(cmdRegister(flags, pos));
    else if (cmd === 'inspect') cmdInspect(flags, pos);
    else if (cmd === 'wrap-repo') done(cmdWrapRepo(flags, pos));
    else if (cmd === 'unwrap-repo') done(cmdUnwrapRepo(flags, pos));
    else if (cmd === 'verify') cmdVerify(flags, pos);
    else {
      console.error('usage: armor.mjs <identity|trust|wrap|register|inspect|wrap-repo|unwrap-repo|verify> …');
      process.exit(2);
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
