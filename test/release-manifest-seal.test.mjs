// test/release-manifest-seal.test.mjs — the armor wrap for the release manifest
// (lib/release-manifest-seal.mjs): seal → bootstrap-open round-trip, tamper refusal,
// signer-pin refusal, and the release-parts asset writer. Fixture identities only —
// minted in scratch and destroyed with it; no release is sealed here.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBundleIdentity } from '../lib/armor-bundle.mjs';
import {
  MANIFEST_PIN_FILE,
  MANIFEST_ESCROW_FILE,
  SEALED_MANIFEST_FILE,
  openSealedReleaseManifest,
  sealReleaseManifest,
  writeSealedManifestAssets,
} from '../lib/release-manifest-seal.mjs';

const MANIFEST = `${JSON.stringify({
  schema: 'kingmaker.release/1',
  version: '0.0.0-fixture',
  app: { sha256: 'a'.repeat(64) },
  parts: [{ name: 'part-aa', sha256: 'b'.repeat(64) }],
}, null, 2)}\n`;

function fixtureSigner() {
  const scratch = mkdtempSync(join(tmpdir(), 'km-seal-test-'));
  const signer = createBundleIdentity(join(scratch, 'signer'), 'fixture-release-signer');
  return { scratch, signer };
}

test('seal → bootstrap open round-trips the manifest byte-identically', () => {
  const { scratch, signer } = fixtureSigner();
  try {
    const { sealedText, escrowText, pin, signerSignFp, canary } = sealReleaseManifest(MANIFEST, { signerIdentity: signer });
    assert.equal(signerSignFp, signer.signFp);
    assert.ok(sealedText.startsWith('SCRIPTURE-ARMOR v4\n'));
    assert.ok(escrowText.startsWith('SCRIPTURE-ARMOR v4\n'));
    assert.equal(pin.schema, 'kingmaker.release-manifest-pin/1');
    assert.equal(pin.signerSignFp, signer.signFp);
    assert.ok(typeof canary === 'string' && canary.length > 0);
    const opened = openSealedReleaseManifest({ sealedText, escrowText, pin });
    assert.equal(opened.manifestText, MANIFEST);
    assert.equal(opened.canary, canary);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('a tampered sealed manifest is refused, never opened', () => {
  const { scratch, signer } = fixtureSigner();
  try {
    const { sealedText, escrowText, pin } = sealReleaseManifest(MANIFEST, { signerIdentity: signer });
    const lines = sealedText.split('\n');
    lines[2] = `${lines[2].slice(0, 10)}${lines[2][10] === 'A' ? 'B' : 'A'}${lines[2].slice(11)}`;
    assert.throws(() => openSealedReleaseManifest({ sealedText: lines.join('\n'), escrowText, pin }), /ARMOR_BUNDLE|tampered|signature/i);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('a pin naming a different signer is refused (PIN)', () => {
  const { scratch, signer } = fixtureSigner();
  const other = mkdtempSync(join(tmpdir(), 'km-seal-test-other-'));
  try {
    const stranger = createBundleIdentity(join(other, 'signer'), 'fixture-stranger');
    const { sealedText, escrowText, pin } = sealReleaseManifest(MANIFEST, { signerIdentity: signer });
    assert.throws(
      () => openSealedReleaseManifest({ sealedText, escrowText, pin: { ...pin, signerSignFp: stranger.signFp } }),
      /PIN/,
    );
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});

test('sealing without a signer identity is refused — the bake never mints one', () => {
  assert.throws(() => sealReleaseManifest(MANIFEST, {}), /never mints a release signer/);
  assert.throws(() => writeSealedManifestAssets(tmpdir(), MANIFEST, {}), /no default signer/);
});

test('the asset writer emits the trio the Launcher resolves, and it opens', () => {
  const { scratch, signer } = fixtureSigner();
  const outDir = mkdtempSync(join(tmpdir(), 'km-seal-test-out-'));
  try {
    const signerDir = join(scratch, 'signer');
    const { assets, signerSignFp } = writeSealedManifestAssets(outDir, MANIFEST, { signerDir });
    assert.deepEqual(assets, [SEALED_MANIFEST_FILE, MANIFEST_ESCROW_FILE, MANIFEST_PIN_FILE]);
    for (const name of assets) assert.ok(existsSync(join(outDir, name)), name);
    assert.equal(signerSignFp, signer.signFp);
    const opened = openSealedReleaseManifest({
      sealedText: readFileSync(join(outDir, SEALED_MANIFEST_FILE), 'utf8'),
      escrowText: readFileSync(join(outDir, MANIFEST_ESCROW_FILE), 'utf8'),
      pin: JSON.parse(readFileSync(join(outDir, MANIFEST_PIN_FILE), 'utf8')),
    });
    assert.equal(opened.manifestText, MANIFEST);
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true }); }
});
