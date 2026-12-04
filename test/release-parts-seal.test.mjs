// test/release-parts-seal.test.mjs — the armor wrap for the release payload
// parts (lib/release-parts-seal.mjs): one seal session per bake, deterministic
// sealed names, the pin's additive parts block, round-trip + tamper + pin
// refusals, and the real v4.4.1 part fixture: sealed, unsealed in memory, and
// checked against the published manifest's part hash. Fixture identities
// only — minted in scratch and destroyed with it; no release is sealed here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBundleIdentity } from '../lib/armor-bundle.mjs';
import {
  MANIFEST_ESCROW_FILE,
  openSealedReleaseManifest,
  SEALED_MANIFEST_FILE,
} from '../lib/release-manifest-seal.mjs';
import {
  MANIFEST_PIN_FILE,
  PARTS_KEY_FILE,
  createReleaseSealSession,
  loadReleaseSealSession,
  openSealedReleasePackage,
  sealedPartName,
  writeReleaseSealPin,
  writeSealedPartsAssets,
  writeSessionManifestAssets,
} from '../lib/release-parts-seal.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// Binary part bytes on purpose (not valid UTF-8): parts are archives, and the
// seal must be byte-exact for them, not text-exact.
const PART_A = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0x00, 0x03, 0xde, 0xad, 0xbe, 0xef, 0x00, 0x7f]);
const PART_B = Buffer.from('second part, plain bytes\n'.repeat(64), 'utf8');
const MANIFEST = `${JSON.stringify({ schema: 'kingmaker.release/1', version: '0.0.0-fixture' }, null, 2)}\n`;

function fixtureSigner() {
  const scratch = mkdtempSync(join(tmpdir(), 'km-parts-seal-test-'));
  const signer = createBundleIdentity(join(scratch, 'signer'), 'fixture-release-signer');
  return { scratch, signer, signerDir: join(scratch, 'signer') };
}

test('sealed names are deterministic: the part name plus .scripture', () => {
  assert.equal(sealedPartName('kingmaker-payload.tar.part-aa'), 'kingmaker-payload.tar.part-aa.scripture');
  assert.equal(sealedPartName('x'), 'x.scripture');
});

test('a session seals parts that open back byte-identically through the pin bootstrap', () => {
  const { scratch, signer } = fixtureSigner();
  try {
    const session = createReleaseSealSession({ signerIdentity: signer });
    const pin = session.pin();
    assert.equal(pin.schema, 'kingmaker.release-manifest-pin/1');
    assert.equal(pin.signerSignFp, signer.signFp);
    for (const bytes of [PART_A, PART_B]) {
      const opened = openSealedReleasePackage({ sealedText: session.seal(bytes), escrowText: session.escrowText, pin });
      assert.ok(opened.plaintext.equals(bytes));
      assert.equal(opened.signerSignFp, signer.signFp);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('sealing without a signer identity is refused — the bake never mints one', () => {
  assert.throws(() => createReleaseSealSession({}), /never mints a release signer/);
  assert.throws(() => loadReleaseSealSession({}), /no default signer/);
  assert.throws(() => loadReleaseSealSession({ signerDir: join(tmpdir(), 'km-no-such-store') }), /no default signer/);
});

test('the parts writer emits sealed assets + a pin whose parts block pins plain and sealed hashes', () => {
  const { scratch, signer, signerDir } = fixtureSigner();
  const outDir = mkdtempSync(join(tmpdir(), 'km-parts-seal-out-'));
  try {
    writeFileSync(join(outDir, 'unit.tar.part-aa'), PART_A);
    writeFileSync(join(outDir, 'unit.tar.part-ab'), PART_B);
    const session = loadReleaseSealSession({ signerDir });
    const { assets, items } = writeSealedPartsAssets(outDir, ['unit.tar.part-aa', 'unit.tar.part-ab'], { session });
    assert.deepEqual(assets, ['unit.tar.part-aa.scripture', 'unit.tar.part-ab.scripture']);
    writeFileSync(join(outDir, PARTS_KEY_FILE), session.escrowText);
    const pin = writeReleaseSealPin(outDir, session, { partsItems: items, partsKeyFile: PARTS_KEY_FILE });
    assert.equal(pin.parts.keyFile, PARTS_KEY_FILE);
    assert.equal(pin.parts.items.length, 2);
    const diskPin = JSON.parse(readFileSync(join(outDir, MANIFEST_PIN_FILE), 'utf8'));
    for (const [i, bytes] of [PART_A, PART_B].entries()) {
      const item = diskPin.parts.items[i];
      assert.equal(item.plainSha256, sha256(bytes));
      assert.equal(item.plainSize, bytes.length);
      const sealedText = readFileSync(join(outDir, item.sealedName), 'utf8');
      assert.equal(item.sealedSha256, sha256(Buffer.from(sealedText, 'utf8')));
      // The consumer path: pin + key package → unseal in memory → the
      // manifest's part-hash check passes on the unsealed bytes.
      const opened = openSealedReleasePackage({
        sealedText,
        escrowText: readFileSync(join(outDir, diskPin.parts.keyFile), 'utf8'),
        pin: diskPin,
      });
      assert.equal(sha256(opened.plaintext), item.plainSha256);
      assert.ok(opened.plaintext.equals(bytes));
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true }); }
});

test('manifest + parts under one session: one pin, and the shipped manifest bootstrap still opens it', () => {
  const { scratch, signer } = fixtureSigner();
  const outDir = mkdtempSync(join(tmpdir(), 'km-parts-seal-out-'));
  try {
    writeFileSync(join(outDir, 'unit.tar.part-aa'), PART_A);
    const session = createReleaseSealSession({ signerIdentity: signer });
    const sm = writeSessionManifestAssets(outDir, MANIFEST, { session });
    assert.deepEqual(sm.assets, [SEALED_MANIFEST_FILE, MANIFEST_ESCROW_FILE]);
    const sp = writeSealedPartsAssets(outDir, ['unit.tar.part-aa'], { session });
    const pin = writeReleaseSealPin(outDir, session, { partsItems: sp.items, partsKeyFile: MANIFEST_ESCROW_FILE });
    assert.equal(pin.parts.keyFile, MANIFEST_ESCROW_FILE);
    // The ORIGINAL consumer (lib/release-manifest-seal.mjs, what Launcher
    // 0.3.5 mirrors) opens a session-sealed manifest byte-identically.
    const opened = openSealedReleaseManifest({
      sealedText: readFileSync(join(outDir, SEALED_MANIFEST_FILE), 'utf8'),
      escrowText: readFileSync(join(outDir, MANIFEST_ESCROW_FILE), 'utf8'),
      pin: JSON.parse(readFileSync(join(outDir, MANIFEST_PIN_FILE), 'utf8')),
    });
    assert.equal(opened.manifestText, MANIFEST);
    // And the part opens through the same pin + key file.
    const part = openSealedReleasePackage({
      sealedText: readFileSync(join(outDir, 'unit.tar.part-aa.scripture'), 'utf8'),
      escrowText: readFileSync(join(outDir, MANIFEST_ESCROW_FILE), 'utf8'),
      pin,
    });
    assert.ok(part.plaintext.equals(PART_A));
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true }); }
});

test('a tampered sealed part is refused, never opened', () => {
  const { scratch, signer } = fixtureSigner();
  try {
    const session = createReleaseSealSession({ signerIdentity: signer });
    const sealedText = session.seal(PART_A);
    const lines = sealedText.split('\n');
    lines[2] = `${lines[2].slice(0, 10)}${lines[2][10] === 'A' ? 'B' : 'A'}${lines[2].slice(11)}`;
    assert.throws(
      () => openSealedReleasePackage({ sealedText: lines.join('\n'), escrowText: session.escrowText, pin: session.pin() }),
      /ARMOR_BUNDLE|tampered|signature/i,
    );
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('a pin naming a different signer is refused (PIN)', () => {
  const { scratch, signer } = fixtureSigner();
  const other = mkdtempSync(join(tmpdir(), 'km-parts-seal-other-'));
  try {
    const stranger = createBundleIdentity(join(other, 'signer'), 'fixture-stranger');
    const session = createReleaseSealSession({ signerIdentity: signer });
    assert.throws(
      () => openSealedReleasePackage({
        sealedText: session.seal(PART_A),
        escrowText: session.escrowText,
        pin: { ...session.pin(), signerSignFp: stranger.signFp },
      }),
      /PIN/,
    );
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});

// THE REAL FIXTURE: the published v4.4.1 payload part, sealed with a fixture
// signer and unsealed in memory; the unsealed bytes must be byte-identical to
// the part on disk and pass the published manifest's own part-hash check.
// Skips when the release set is not on this machine (same pattern as the npm
// shim's real-parts tests).
const V441_DIR = join(process.env.HOME ?? '', 'workspace/kingmaker-4.4/work/release-v441');
const V441_PART = join(V441_DIR, 'kingmaker-payload.tar.part-aa');
const V441_MANIFEST = join(V441_DIR, 'kingmaker-manifest.json');
test('the real v4.4.1 part seals and unseals to bytes the published manifest pins', { skip: !existsSync(V441_PART) || !existsSync(V441_MANIFEST) }, () => {
  const { scratch, signer } = fixtureSigner();
  const outDir = mkdtempSync(join(tmpdir(), 'km-parts-seal-v441-'));
  try {
    const partBytes = readFileSync(V441_PART);
    const manifest = JSON.parse(readFileSync(V441_MANIFEST, 'utf8'));
    const pinned = manifest.units.macos.parts.find((p) => p.name === 'kingmaker-payload.tar.part-aa');
    assert.ok(pinned, 'the v4.4.1 manifest pins the part');
    assert.equal(sha256(partBytes), pinned.sha256, 'the fixture part matches the published manifest before sealing');
    writeFileSync(join(outDir, pinned.name), partBytes);
    const session = createReleaseSealSession({ signerIdentity: signer });
    const { items } = writeSealedPartsAssets(outDir, [pinned.name], { session });
    assert.equal(items[0].sealedName, 'kingmaker-payload.tar.part-aa.scripture');
    assert.equal(items[0].plainSha256, pinned.sha256);
    const opened = openSealedReleasePackage({
      sealedText: readFileSync(join(outDir, items[0].sealedName), 'utf8'),
      escrowText: session.escrowText,
      pin: session.pin(),
    });
    assert.ok(opened.plaintext.equals(partBytes), 'unsealed bytes are byte-identical to the published part');
    assert.equal(sha256(opened.plaintext), pinned.sha256, 'the manifest part-hash check passes on the unsealed bytes');
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true }); }
});
