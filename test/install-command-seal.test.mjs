// test/install-command-seal.test.mjs — the sealed install command envelope
// (lib/install-command-seal.mjs): the shape the CRM serves as
// install.commandSealed. Round-trip, shape check, tamper + signer-pin
// refusals. Fixture identities only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBundleIdentity } from '../lib/armor-bundle.mjs';
import {
  INSTALL_COMMAND_SCHEMA,
  isSealedInstallCommand,
  openInstallCommand,
  sealInstallCommand,
} from '../lib/install-command-seal.mjs';

function fixtureSigner() {
  const scratch = mkdtempSync(join(tmpdir(), 'km-cmd-seal-test-'));
  const signer = createBundleIdentity(join(scratch, 'signer'), 'fixture-catalog-signer');
  return { scratch, signer };
}

test('a command seals into an envelope that opens back to the same spec, in memory', () => {
  const { scratch, signer } = fixtureSigner();
  try {
    const env = sealInstallCommand(
      { product: 'k-office', packageName: '@ronininc/k-office', argv: ['install'] },
      { signerIdentity: signer },
    );
    assert.equal(env.schema, INSTALL_COMMAND_SCHEMA);
    assert.equal(env.product, 'k-office');
    assert.ok(env.package.startsWith('SCRIPTURE-ARMOR v4\n'));
    assert.ok(env.keyPackage.startsWith('SCRIPTURE-ARMOR v4\n'));
    assert.equal(env.pin.signerSignFp, signer.signFp);
    assert.ok(isSealedInstallCommand(env));
    // The envelope carries no plaintext command anywhere in its served shape.
    assert.ok(!JSON.stringify(env).includes('@ronininc/k-office'), 'the package name never appears in the envelope');
    const spec = openInstallCommand(env);
    assert.deepEqual(spec, { package: '@ronininc/k-office', argv: ['install'] });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('sealing a command without a signer is refused — the catalog bake never mints one', () => {
  assert.throws(
    () => sealInstallCommand({ product: 'kingmaker', packageName: '@ronininc/kingmaker', argv: ['install'] }, {}),
    /never mints a release signer/,
  );
});

test('a tampered command envelope is refused, and so is a stranger pin', () => {
  const { scratch, signer } = fixtureSigner();
  const other = mkdtempSync(join(tmpdir(), 'km-cmd-seal-other-'));
  try {
    const stranger = createBundleIdentity(join(other, 'signer'), 'fixture-stranger');
    const env = sealInstallCommand(
      { product: 'kingmaker', packageName: '@ronininc/kingmaker', argv: ['install'] },
      { signerIdentity: signer },
    );
    const lines = env.package.split('\n');
    lines[2] = `${lines[2].slice(0, 10)}${lines[2][10] === 'A' ? 'B' : 'A'}${lines[2].slice(11)}`;
    assert.throws(() => openInstallCommand({ ...env, package: lines.join('\n') }), /ARMOR_BUNDLE|tampered|signature/i);
    assert.throws(() => openInstallCommand({ ...env, pin: { ...env.pin, signerSignFp: stranger.signFp } }), /PIN/);
    assert.equal(isSealedInstallCommand({ ...env, package: 'npx @ronininc/kingmaker@latest' }), false);
    assert.equal(isSealedInstallCommand(null), false);
  } finally { rmSync(scratch, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});
