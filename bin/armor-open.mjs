// armor-open.mjs — the Scripture Armor package OPENER, ported minimum.
//
// The download path serves Scripture Armor packages (the sealed release
// manifest, the sealed payload parts, the sealed install commands). This
// module opens them: the minimum opener semantics of the public, frozen
// Scripture Armor package format, ported from the format's reference
// implementation (the Kingmaker tree's lib/armor-bundle.mjs,
// openBundlePackage + the escrow bootstrap of lib/release-manifest-seal.mjs).
// No cryptography is invented here — the steps, constants and order are the
// format's: sender pin → Ed25519 verify → ML-DSA-65 verify (missing =
// downgrade refused) → recipient match → hybrid X25519 + ML-KEM-768 unseal
// → glyph decode → ChaCha20-Poly1305 AEAD open → keyed commitment compare.
//
// OPEN-ONLY by design: this package never seals, never mints or stores an
// identity, and holds key material only in memory for the duration of one
// open. Identities arrive as documents inside the release pin (the escrow
// identity) or inside an escrow package (the recipient identity) and are
// used exactly the way the reference loader uses them, including the
// store-integrity tag check.
//
// FAIL CLOSED: every failure throws ArmorOpenError with the format's code
// (PARSE / PIN / SIGNATURE / RECIPIENT / OPEN / COMMIT / IDENTITY /
// IDENTITY_TAMPERED). Opening a sealed package needs ML-KEM-768, i.e.
// Node >= 24; on an older runtime the opener refuses with a named error
// instead of degrading to a classical-only open.
import crypto from 'node:crypto';

export const MANIFEST_PIN_SCHEMA = 'kingmaker.release-manifest-pin/1';

export class ArmorOpenError extends Error {
  constructor(code, detail) {
    super(`ARMOR_BUNDLE_${code}: ${detail}`);
    this.name = 'ArmorOpenError';
    this.code = code;
  }
}
const fail = (code, detail) => { throw new ArmorOpenError(code, detail); };

const FRAME_FIELDS_V4 = [
  'v', 'canary', 'created', 'expiry', 'commit', 'sender_sign_fp', 'sender_sign_pub',
  'sender_mldsa_fp', 'sender_mldsa_pub', 'recipient_seal_fp', 'recipient_kem_fp', 'armor_seed',
  'eph_pub', 'kem_alg', 'kem_ct', 'key_nonce', 'key_ct', 'file_nonce', 'scan_verdict',
  'scan_digest', 'scan_report', 'scan_override', 'armor_tier',
];
const unb64 = (s) => Buffer.from(s, 'base64');
const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const okp = (crv, x, d) => (d
  ? crypto.createPrivateKey({ key: { kty: 'OKP', crv, x, d }, format: 'jwk' })
  : crypto.createPublicKey({ key: { kty: 'OKP', crv, x }, format: 'jwk' }));
const derPub = (b64der) => crypto.createPublicKey({ key: unb64(b64der), format: 'der', type: 'spki' });
const derPriv = (b64der) => crypto.createPrivateKey({ key: unb64(b64der), format: 'der', type: 'pkcs8' });

function parsePackage(text) {
  const lines = String(text).split('\n');
  if (!/^SCRIPTURE-ARMOR v[1-4]$/.test((lines[0] ?? '').trim())) fail('PARSE', 'not a Scripture Armor package (bad header)');
  let frame;
  try { frame = JSON.parse(lines[1]); } catch { fail('PARSE', 'the package frame is not JSON'); }
  return { frame, body: lines.slice(2).join('\n').replace(/\n+$/, '') };
}

function frameSignData(frame, body) {
  const ordered = {};
  for (const f of FRAME_FIELDS_V4) ordered[f] = frame[f] ?? null;
  return Buffer.from(`${JSON.stringify(ordered)}\n${sha256Hex(Buffer.from(body, 'utf8'))}`, 'utf8');
}

const GLYPH_BASE = (() => {
  const out = [];
  for (let cp = 0xE000; cp <= 0xE07F; cp++) out.push(cp);
  for (let cp = 0x10600; cp <= 0x1063F; cp++) out.push(cp);
  for (let cp = 0x12000; cp <= 0x1203F; cp++) out.push(cp);
  return out;
})();

function permutedAlphabet(armorSeed) {
  const stream = Buffer.from(crypto.hkdfSync('sha256', armorSeed, Buffer.from('scripture-armor'), Buffer.from('glyph-perm/v1'), 4096));
  let cursor = 0;
  const randBelow = (n) => {
    const limit = 65536 - (65536 % n);
    for (;;) {
      if (cursor + 2 > stream.length) fail('OPEN', 'glyph permutation stream exhausted');
      const v = stream.readUInt16BE(cursor); cursor += 2;
      if (v < limit) return v % n;
    }
  };
  const idx = GLYPH_BASE.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = randBelow(i + 1); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx.map((baseIdx) => String.fromCodePoint(GLYPH_BASE[baseIdx]));
}

function glyphDecode(body, armorSeed) {
  const alphabet = permutedAlphabet(armorSeed);
  const inverse = new Map(alphabet.map((ch, byteVal) => [ch, byteVal]));
  const bytes = [];
  for (const ch of String(body)) {
    if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') continue;
    const v = inverse.get(ch);
    if (v === undefined) fail('OPEN', 'the glyph body does not decode');
    bytes.push(v);
  }
  return Buffer.from(bytes);
}

function aeadOpen(key, nonce, blob) {
  const ct = blob.subarray(0, blob.length - 16);
  const tag = blob.subarray(blob.length - 16);
  const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  try { return Buffer.concat([decipher.update(ct), decipher.final()]); }
  catch { fail('OPEN', 'AEAD open failed — the package is tampered with or the key is wrong'); }
}

// ── Identities (documents only — this module never touches a store) ──────────

function storeIntegrityKey(sealPrivB64url) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(sealPrivB64url, 'base64url'),
    Buffer.from('scripture-armor/store'), Buffer.from('scripture-armor/store/v1'), 32));
}
function identityTag(doc) {
  const copy = { ...doc };
  delete copy.integrity;
  return crypto.createHmac('sha256', storeIntegrityKey(doc.seal_priv)).update(JSON.stringify(copy), 'utf8').digest('hex');
}

/**
 * Build an in-memory identity from its document, verifying the document's
 * store-integrity tag when it carries one (the check the reference loader
 * runs on a store before use). Throws the format's coded errors.
 */
export function identityFromDoc(doc) {
  if (!doc || !doc.seal_pub || !doc.seal_priv || !doc.sign_pub || !doc.kem_priv || !doc.mldsa_priv) {
    fail('IDENTITY', 'the identity document is incomplete');
  }
  if (doc.integrity !== undefined && doc.integrity !== identityTag(doc)) {
    fail('IDENTITY_TAMPERED', 'the identity document failed its integrity check — refusing to use it');
  }
  return {
    doc,
    sealPriv: okp('X25519', doc.seal_pub, doc.seal_priv),
    signPriv: okp('Ed25519', doc.sign_pub, doc.sign_priv),
    kemPriv: derPriv(doc.kem_priv),
    mldsaPriv: derPriv(doc.mldsa_priv),
    sealFp: sha256Hex(Buffer.from(doc.seal_pub, 'base64url')),
    signFp: sha256Hex(Buffer.from(doc.sign_pub, 'base64url')),
    kemFp: sha256Hex(unb64(doc.kem_pub)),
    mldsaFp: sha256Hex(unb64(doc.mldsa_pub)),
    publicPeer: { seal_pub: doc.seal_pub, kem_pub: doc.kem_pub },
  };
}

// ── Package open (v4, the current format version) ────────────────────────────

/**
 * Verify + open one sealed package for `identity`. Order matters and every
 * step fails closed: sender pin → dual signature → recipient match →
 * hybrid key unseal → AEAD open → keyed commitment. Returns the plaintext
 * Buffer.
 */
export function openBundlePackage(text, identity, { expectSenderSignFp = null } = {}) {
  if (typeof crypto.decapsulate !== 'function') {
    fail('OPEN', 'this runtime has no ML-KEM-768 (Node >= 24 required) — refusing a classical-only open');
  }
  const { frame, body } = parsePackage(text);
  if (frame.v !== 4) fail('PARSE', `expected a v4 package, found v${frame.v}`);
  if (expectSenderSignFp && frame.sender_sign_fp !== expectSenderSignFp) {
    fail('PIN', `the package signer ${String(frame.sender_sign_fp).slice(0, 16)}… is not the pinned signer ${String(expectSenderSignFp).slice(0, 16)}…`);
  }
  const signData = frameSignData(frame, body);
  let edOk = false;
  try { edOk = crypto.verify(null, signData, okp('Ed25519', frame.sender_sign_pub), unb64(frame.sig)); } catch { edOk = false; }
  if (!edOk) fail('SIGNATURE', 'the package Ed25519 signature does not verify — tampered or not sealed by its claimed signer');
  if (!frame.sig_pq || !frame.sender_mldsa_pub) fail('SIGNATURE', 'the v4 package is missing its ML-DSA-65 signature — downgrade refused');
  let pqOk = false;
  try { pqOk = crypto.verify(null, signData, derPub(frame.sender_mldsa_pub), unb64(frame.sig_pq)); } catch { pqOk = false; }
  if (!pqOk) fail('SIGNATURE', 'the package ML-DSA-65 signature does not verify — tampered or not sealed by its claimed signer');
  if (frame.recipient_seal_fp !== identity.sealFp || frame.recipient_kem_fp !== identity.kemFp) {
    fail('RECIPIENT', 'this package was not sealed to the identity recovered from the pin escrow');
  }
  const ephPubRaw = Buffer.from(frame.eph_pub, 'base64url');
  const xShared = crypto.diffieHellman({ privateKey: identity.sealPriv, publicKey: okp('X25519', frame.eph_pub) });
  const kemShared = crypto.decapsulate(identity.kemPriv, unb64(frame.kem_ct));
  const wrapKey = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([xShared, kemShared]),
    Buffer.concat([ephPubRaw, unb64(frame.kem_ct)]), Buffer.from('scripture-wrap/file-key/v2'), 32));
  const fileKey = aeadOpen(wrapKey, unb64(frame.key_nonce), unb64(frame.key_ct));
  const payload = glyphDecode(body, unb64(frame.armor_seed));
  const plaintext = aeadOpen(fileKey, unb64(frame.file_nonce), payload);
  const commitKey = Buffer.from(crypto.hkdfSync('sha256', fileKey, Buffer.alloc(0), Buffer.from('scripture-armor/commit/v1'), 32));
  const commit = crypto.createHmac('sha256', commitKey).update(plaintext).digest('hex');
  if (commit !== frame.commit) fail('COMMIT', 'the package commitment does not match its contents — what was opened is not what was sealed');
  return plaintext;
}

// ── The pin + the escrow bootstrap (the consumer path, as the Launcher runs it) ──

/** Parse + shape-check a release pin document (JSON text or object). */
export function parsePin(pin) {
  let obj = pin;
  if (typeof pin === 'string') {
    try { obj = JSON.parse(pin); } catch { fail('PARSE', 'the release pin is not JSON'); }
  }
  if (!obj || obj.schema !== MANIFEST_PIN_SCHEMA || typeof obj.signerSignFp !== 'string' || !obj.escrowIdentity) {
    fail('PARSE', `the pin is not a ${MANIFEST_PIN_SCHEMA} document`);
  }
  return obj;
}

/**
 * The bootstrap open: the pin's escrow identity opens the escrow package
 * (signer-pinned) to recover the bake recipient identity, which opens the
 * sealed package (signer-pinned again). Returns { plaintext, canary }.
 */
export function openSealedWithPin({ sealedText, escrowText, pin } = {}) {
  const p = parsePin(pin);
  const escrowIdentity = identityFromDoc(p.escrowIdentity);
  const recipientDocText = openBundlePackage(escrowText, escrowIdentity, { expectSenderSignFp: p.signerSignFp }).toString('utf8');
  let recipientDoc;
  try { recipientDoc = JSON.parse(recipientDocText); } catch { fail('PARSE', 'the key escrow did not contain an identity document'); }
  const recipient = identityFromDoc(recipientDoc);
  const plaintext = openBundlePackage(sealedText, recipient, { expectSenderSignFp: p.signerSignFp });
  let frame = null;
  try { frame = JSON.parse(String(sealedText).split('\n')[1]); } catch { /* the open above already proved the frame parses */ }
  return { plaintext, canary: frame?.canary ?? null, signerSignFp: p.signerSignFp };
}
