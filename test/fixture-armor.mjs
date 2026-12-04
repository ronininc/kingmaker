// test/fixture-armor.mjs — TEST-ONLY fixture sealer.
//
// The production shim opens Scripture Armor packages and never seals
// (bin/armor-open.mjs is open-only). The tests still need packages to
// open, so this helper implements the seal side of the same public v4
// package format (mirroring the reference implementation's
// createBundleIdentity + sealBundlePackage, Kingmaker tree
// lib/armor-bundle.mjs) and mints throwaway fixture identities in memory.
// It lives under test/ and is never published (package.json "files"
// ships bin/ + README.md only). Fixture identities only — nothing here
// touches a real signer.
import crypto from 'node:crypto';

const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(s, 'base64');
const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const okp = (crv, x, d) => (d
  ? crypto.createPrivateKey({ key: { kty: 'OKP', crv, x, d }, format: 'jwk' })
  : crypto.createPublicKey({ key: { kty: 'OKP', crv, x }, format: 'jwk' }));
const derPub = (b64der) => crypto.createPublicKey({ key: unb64(b64der), format: 'der', type: 'spki' });

const FRAME_FIELDS_V4 = [
  'v', 'canary', 'created', 'expiry', 'commit', 'sender_sign_fp', 'sender_sign_pub',
  'sender_mldsa_fp', 'sender_mldsa_pub', 'recipient_seal_fp', 'recipient_kem_fp', 'armor_seed',
  'eph_pub', 'kem_alg', 'kem_ct', 'key_nonce', 'key_ct', 'file_nonce', 'scan_verdict',
  'scan_digest', 'scan_report', 'scan_override', 'armor_tier',
];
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
      if (cursor + 2 > stream.length) throw new Error('glyph permutation stream exhausted');
      const v = stream.readUInt16BE(cursor); cursor += 2;
      if (v < limit) return v % n;
    }
  };
  const idx = GLYPH_BASE.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = randBelow(i + 1); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx.map((baseIdx) => String.fromCodePoint(GLYPH_BASE[baseIdx]));
}
function glyphEncode(payload, armorSeed) {
  const alphabet = permutedAlphabet(armorSeed);
  const chars = new Array(payload.length);
  for (let i = 0; i < payload.length; i++) chars[i] = alphabet[payload[i]];
  const lines = [];
  for (let i = 0; i < chars.length; i += 48) lines.push(chars.slice(i, i + 48).join(''));
  return lines.join('\n');
}
function aeadSeal(key, plaintext) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, ct, tag: cipher.getAuthTag() };
}
function storeIntegrityKey(sealPrivB64url) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(sealPrivB64url, 'base64url'),
    Buffer.from('scripture-armor/store'), Buffer.from('scripture-armor/store/v1'), 32));
}
function identityTag(doc) {
  const copy = { ...doc };
  delete copy.integrity;
  return crypto.createHmac('sha256', storeIntegrityKey(doc.seal_priv)).update(JSON.stringify(copy), 'utf8').digest('hex');
}

function identityFromDoc(doc) {
  return {
    doc,
    sealPriv: okp('X25519', doc.seal_pub, doc.seal_priv),
    signPriv: okp('Ed25519', doc.sign_pub, doc.sign_priv),
    sealFp: sha256Hex(Buffer.from(doc.seal_pub, 'base64url')),
    signFp: sha256Hex(Buffer.from(doc.sign_pub, 'base64url')),
    kemFp: sha256Hex(unb64(doc.kem_pub)),
    mldsaFp: sha256Hex(unb64(doc.mldsa_pub)),
    publicPeer: { seal_pub: doc.seal_pub, kem_pub: doc.kem_pub },
  };
}

/** A fixture identity, in memory only (never written anywhere). */
export function createFixtureIdentity(label = 'fixture') {
  const seal = crypto.generateKeyPairSync('x25519');
  const sign = crypto.generateKeyPairSync('ed25519');
  const kem = crypto.generateKeyPairSync('ml-kem-768');
  const mldsa = crypto.generateKeyPairSync('ml-dsa-65');
  const doc = {
    v: 1,
    label,
    created: new Date().toISOString(),
    seal_pub: seal.publicKey.export({ format: 'jwk' }).x,
    seal_priv: seal.privateKey.export({ format: 'jwk' }).d,
    sign_pub: sign.publicKey.export({ format: 'jwk' }).x,
    sign_priv: sign.privateKey.export({ format: 'jwk' }).d,
    kem_pub: kem.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    kem_priv: kem.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    mldsa_pub: mldsa.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    mldsa_priv: mldsa.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
  };
  doc.integrity = identityTag(doc);
  return identityFromDoc(doc);
}

/** Seal a buffer from `me` to `peer` ({ seal_pub, kem_pub }) as a v4 package. */
export function sealFixturePackage(plaintext, me, peer) {
  const fileKey = crypto.randomBytes(32);
  const sealedFile = aeadSeal(fileKey, Buffer.from(plaintext));
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPubRaw = Buffer.from(eph.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const xShared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: okp('X25519', peer.seal_pub) });
  const { sharedKey: kemShared, ciphertext: kemCt } = crypto.encapsulate(derPub(peer.kem_pub));
  const wrapKey = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([xShared, kemShared]),
    Buffer.concat([ephPubRaw, kemCt]), Buffer.from('scripture-wrap/file-key/v2'), 32));
  const sealedKey = aeadSeal(wrapKey, fileKey);
  const commitKey = Buffer.from(crypto.hkdfSync('sha256', fileKey, Buffer.alloc(0), Buffer.from('scripture-armor/commit/v1'), 32));
  const armorSeed = crypto.randomBytes(16);
  const frame = {
    v: 4,
    canary: crypto.randomUUID(),
    created: new Date().toISOString(),
    expiry: null,
    commit: crypto.createHmac('sha256', commitKey).update(Buffer.from(plaintext)).digest('hex'),
    sender_sign_fp: me.signFp,
    sender_sign_pub: me.doc.sign_pub,
    sender_mldsa_fp: me.mldsaFp,
    sender_mldsa_pub: me.doc.mldsa_pub,
    recipient_seal_fp: sha256Hex(Buffer.from(peer.seal_pub, 'base64url')),
    recipient_kem_fp: sha256Hex(unb64(peer.kem_pub)),
    armor_seed: b64(armorSeed),
    eph_pub: ephPubRaw.toString('base64url'),
    kem_alg: 'ML-KEM-768',
    kem_ct: b64(kemCt),
    key_nonce: b64(sealedKey.nonce),
    key_ct: b64(Buffer.concat([sealedKey.ct, sealedKey.tag])),
    file_nonce: b64(sealedFile.nonce),
    scan_verdict: null, scan_digest: null, scan_report: null, scan_override: null, armor_tier: null,
  };
  const body = glyphEncode(Buffer.concat([sealedFile.ct, sealedFile.tag]), armorSeed);
  const signData = frameSignData(frame, body);
  frame.sig = b64(crypto.sign(null, signData, me.signPriv));
  // ML-DSA sign needs the private key object; fixture identities keep it in the doc.
  const mldsaPriv = crypto.createPrivateKey({ key: unb64(me.doc.mldsa_priv), format: 'der', type: 'pkcs8' });
  frame.sig_pq = b64(crypto.sign(null, signData, mldsaPriv));
  return `SCRIPTURE-ARMOR v4\n${JSON.stringify(frame)}\n${body}\n`;
}

/**
 * Build a whole sealed fixture release set in memory: one fixture signer,
 * one per-bake recipient + escrow (the bake's session shape), the manifest
 * and the given parts sealed, and the pin covering them. Asset names derive
 * from the product's manifest asset name the way both shims derive them:
 * <manifest>.scripture, <manifest stem>.key.scripture, <manifest stem>-pin.json.
 * parts: [{ name, bytes }] → { files: Map<assetName, string|Buffer>, pin, manifestText }
 * `files` is the hand-out set: sealed assets + key + pin, NO plaintext.
 */
export function buildSealedFixtureSet({ manifest, parts, manifestAsset = 'kingmaker-manifest.json' }) {
  const stem = manifestAsset.replace(/\.json$/, '');
  const sealedManifestName = `${manifestAsset}.scripture`;
  const keyName = `${stem}.key.scripture`;
  const pinName = `${stem}-pin.json`;
  const signer = createFixtureIdentity('fixture-release-signer');
  const recipient = createFixtureIdentity('fixture-release-recipient');
  const escrow = createFixtureIdentity('fixture-release-escrow');
  const escrowText = sealFixturePackage(Buffer.from(JSON.stringify(recipient.doc), 'utf8'), signer, escrow.publicPeer);
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const files = new Map();
  files.set(sealedManifestName, sealFixturePackage(Buffer.from(manifestText, 'utf8'), signer, recipient.publicPeer));
  files.set(keyName, escrowText);
  const items = [];
  for (const part of parts) {
    const sealedText = sealFixturePackage(part.bytes, signer, recipient.publicPeer);
    files.set(`${part.name}.scripture`, sealedText);
    items.push({
      name: part.name,
      sealedName: `${part.name}.scripture`,
      plainSha256: sha256Hex(part.bytes),
      plainSize: part.bytes.length,
      sealedSha256: sha256Hex(Buffer.from(sealedText, 'utf8')),
      sealedSize: Buffer.byteLength(sealedText, 'utf8'),
    });
  }
  const pin = {
    schema: 'kingmaker.release-manifest-pin/1',
    signerSignFp: signer.signFp,
    escrowIdentity: escrow.doc,
    parts: { keyFile: keyName, items },
  };
  files.set(pinName, `${JSON.stringify(pin, null, 2)}\n`);
  return { files, pin, manifestText, signer, names: { sealedManifestName, keyName, pinName } };
}

/** Seal one install-command envelope (ronin.install-command/1) for a spec. */
export function buildSealedCommandEnvelope({ product, spec }) {
  const signer = createFixtureIdentity('fixture-catalog-signer');
  const recipient = createFixtureIdentity('fixture-command-recipient');
  const escrow = createFixtureIdentity('fixture-command-escrow');
  const keyPackage = sealFixturePackage(Buffer.from(JSON.stringify(recipient.doc), 'utf8'), signer, escrow.publicPeer);
  const pkg = sealFixturePackage(Buffer.from(JSON.stringify(spec), 'utf8'), signer, recipient.publicPeer);
  return {
    schema: 'ronin.install-command/1',
    product,
    package: pkg,
    keyPackage,
    pin: { schema: 'kingmaker.release-manifest-pin/1', signerSignFp: signer.signFp, escrowIdentity: escrow.doc },
  };
}
