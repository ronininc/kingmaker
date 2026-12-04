// test/armor-bundle.test.mjs — THE SEALED ARMOR BUNDLE (Robbie's ruling, 2026-10-28 16:54 MST):
// the free Kingmaker payload carries NO readable Scripture Armor source; the armor code ships
// as a Scripture Armor-sealed bundle, unsealed in memory at boot under a device-held identity.
//
// Proofs, in order:
//   1. the bundler merges the real armor modules into one importable module that round-trips;
//   2. a sealed stage boots: shim → loader → bundle evaluated; a seal/unseal round-trip runs
//      through the bundle-loaded armor, AND the v2 light artifact seal/open runs on it;
//   3. the second boot opens the DEVICE-sealed copy (device custody after provisioning);
//   4. tamper / wrong signer pin / wrong recipient each fail closed with a coded refusal —
//      the process degrades explicitly (state reports the code), never silently, never a crash
//      of the loading module itself;
//   5. THE BAKE: a real buildPayload tar carries exactly five files under scripture-armor/,
//      none of them readable armor source (grep-level marker scan), and the extracted payload
//      boots its armor from the sealed bundle.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const armor = await import(pathToFileURL(join(ROOT, 'scripture-armor', 'armor.mjs')).href);
const build = await import(pathToFileURL(join(ROOT, 'lib', 'armor-bundle-build.mjs')).href);

const tmp = () => mkdtempSync(join(tmpdir(), 'km-armor-bundle-test-'));
const read = (p) => readFileSync(p, 'utf8');

/** A minimal fake stage: just the files sealArmorPart + the loader need. */
function fakeStage() {
  const stage = tmp();
  mkdirSync(join(stage, 'lib'), { recursive: true });
  mkdirSync(join(stage, 'scripture-armor'), { recursive: true });
  mkdirSync(join(stage, 'light-runtime'), { recursive: true });
  copyFileSync(join(ROOT, 'lib', 'armor-bundle.mjs'), join(stage, 'lib', 'armor-bundle.mjs'));
  // artifact.mjs imports only builtins + ../scripture-armor/armor.mjs, so a copy inside the
  // fake stage resolves its armor import to the stage's shim — the v2 seal path on the bundle.
  copyFileSync(join(ROOT, 'light-runtime', 'artifact.mjs'), join(stage, 'light-runtime', 'artifact.mjs'));
  for (const f of ['armor.mjs', 'scan.mjs', 'refit-net.mjs', 'vaultd.mjs', 'cell.mjs', 'README.md']) {
    copyFileSync(join(ROOT, 'scripture-armor', f), join(stage, 'scripture-armor', f));
  }
  return stage;
}

/** Boot a child against a stage's armor shim; returns its stdout. The child prints STATE + lines. */
function bootChild(stage, deviceDir, script, extraArgs = []) {
  const full = `const armor = await import(process.argv[1]); const loader = await import(process.argv[2]);\n${script}`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', full,
    pathToFileURL(join(stage, 'scripture-armor', 'armor.mjs')).href,
    pathToFileURL(join(stage, 'lib', 'armor-bundle.mjs')).href, ...extraArgs],
    { encoding: 'utf8', env: { ...process.env, KINGMAKER_ARMOR_BUNDLE_DIR: deviceDir } });
}

const ROUND_TRIP = `
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-test-id-'));
  const me = armor.createIdentity(dir, 'bundle-test');
  const pkg = armor.sealPlaintext(Buffer.from('the bundle-loaded armor seals and opens'), me, armor.parsePublicBlock(armor.publicBlock(me)));
  const { frame, body } = armor.parseScriptureFile(pkg.text);
  if (!armor.verifyFrameSignature(frame, body)) throw new Error('loaded armor: signature does not verify');
  const fk = armor.unsealFileKey(me, frame);
  const pt = armor.openSealedFile(fk, frame, armor.armorDecode(body, Buffer.from(frame.armor_seed, 'base64')));
  if (pt.toString('utf8') !== 'the bundle-loaded armor seals and opens') throw new Error('loaded armor: round-trip mismatch');
  console.log('ROUND-TRIP OK');
`;

test('bundler: the real armor modules merge into one importable module', async () => {
  const merged = build.mergeArmorSources({
    armorSrc: read(join(ROOT, 'scripture-armor', 'armor.mjs')),
    scanSrc: read(join(ROOT, 'scripture-armor', 'scan.mjs')),
    refitSrc: read(join(ROOT, 'scripture-armor', 'refit-net.mjs')),
  });
  assert.equal(merged.exports.armor.length, 60);
  assert.equal(merged.exports.scan.length, 15);
  assert.equal(merged.exports.refit.length, 12);
  const dir = tmp();
  const file = join(dir, 'merged.mjs');
  writeFileSync(file, merged.code);
  const ns = await import(pathToFileURL(file).href);
  for (const n of ['sealPlaintext', 'createIdentity', 'loadIdentity', 'parseScriptureFile', 'unsealFileKey', 'openSealedFile', 'Flow', 'openFlow', 'scanSourceText', 'loadPolicy']) {
    assert.equal(typeof ns[n], 'function', `merged module missing ${n}`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('sealed stage: boots from the bundle, round-trips, and the v2 artifact seal runs on it', () => {
  const stage = fakeStage();
  const device = tmp();
  build.sealArmorPart(stage, { armorModule: armor });
  assert.deepEqual(readdirSync(join(stage, 'scripture-armor')).sort(),
    ['armor-bundle.key.scripture', 'armor-bundle.scripture', 'armor.mjs', 'refit-net.mjs', 'scan.mjs']);
  const out = bootChild(stage, device, `
    console.log('STATE', JSON.stringify(loader.armorBundleState()));
    ${ROUND_TRIP}
    // The v2 light-runtime artifact path, on the bundle-loaded armor (its own imports of
    // ../scripture-armor/armor.mjs resolve to this stage's shim via a copied artifact module).
    const artifact = await import(process.argv[3]);
    const fs2 = await import('node:fs'); const os2 = await import('node:os'); const path2 = await import('node:path');
    const idDir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'bundle-test-light-'));
    const identity = artifact.ensureDeviceIdentity(idDir);
    const built = artifact.buildEngineArtifact({ identity, bundleFiles: [{ path: 'seat.mjs', bytes: Buffer.from('seat code') }], pinnedFiles: [], weights: null, model: null });
    const opened = artifact.verifyAndOpenArtifact({ identity, text: built.text, pinSignFp: identity.signFp });
    if (!opened || opened.files?.get('seat.mjs')?.toString('utf8') !== 'seat code') throw new Error('artifact open mismatch');
    console.log('ARTIFACT OK');
  `, [pathToFileURL(join(stage, 'light-runtime', 'artifact.mjs')).href]);
  assert.match(out, /"ok":true,"source":"bootstrap"/);
  assert.match(out, /ROUND-TRIP OK/);
  assert.match(out, /ARTIFACT OK/);
  // Provisioning happened: the device store now holds its own identity + device-sealed copy.
  assert.ok(existsSync(join(device, 'armor-bundle.device.scripture')));
  assert.ok(existsSync(join(device, 'identity', 'identity.json')));
  rmSync(stage, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
});

test('sealed stage: the second boot opens the device-sealed copy (device custody)', () => {
  const stage = fakeStage();
  const device = tmp();
  build.sealArmorPart(stage, { armorModule: armor });
  bootChild(stage, device, `console.log('STATE', JSON.stringify(loader.armorBundleState()));`);
  const out = bootChild(stage, device, `
    console.log('STATE', JSON.stringify(loader.armorBundleState()));
    ${ROUND_TRIP}
  `);
  assert.match(out, /"ok":true,"source":"device"/);
  assert.match(out, /ROUND-TRIP OK/);
  rmSync(stage, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
});

test('tampered bundle fails closed with a coded refusal — explicit, not silent, not a crash', () => {
  const stage = fakeStage();
  const device = tmp();
  build.sealArmorPart(stage, { armorModule: armor });
  const bundlePath = join(stage, 'scripture-armor', 'armor-bundle.scripture');
  const text = read(bundlePath);
  const lines = text.split('\n');
  const bodyLine = lines[2];
  const mid = Math.floor(bodyLine.length / 2);
  lines[2] = bodyLine.slice(0, mid) + (bodyLine[mid] === 'a' ? 'b' : 'a') + bodyLine.slice(mid + 1);
  writeFileSync(bundlePath, lines.join('\n'));
  const out = bootChild(stage, device, `
    console.log('STATE', JSON.stringify(loader.armorBundleState()));
    try { armor.sealPlaintext(Buffer.from('x'), {}, {}); console.log('NO-THROW'); }
    catch (e) { console.log('REFUSAL', e.code, e.name); }
  `);
  assert.match(out, /"ok":false/);
  assert.match(out, /"code":"(SIGNATURE|COMMIT|OPEN)"/);
  assert.match(out, /REFUSAL (SIGNATURE|COMMIT|OPEN) ArmorBundleError/);
  assert.doesNotMatch(out, /NO-THROW/);
  rmSync(stage, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
});

test('wrong signer pin fails closed with PIN', () => {
  const stage = fakeStage();
  const device = tmp();
  build.sealArmorPart(stage, { armorModule: armor });
  const pinPath = join(stage, 'lib', 'armor-bundle-pin.mjs');
  writeFileSync(pinPath, read(pinPath).replace(/BUNDLE_SIGNER_SIGN_FP = "[0-9a-f]{64}"/, `BUNDLE_SIGNER_SIGN_FP = "${'0'.repeat(64)}"`));
  const out = bootChild(stage, device, `console.log('STATE', JSON.stringify(loader.armorBundleState()));`);
  assert.match(out, /"ok":false,"source":null,"code":"PIN"/);
  rmSync(stage, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
});

test('bundle sealed to a different recipient fails closed with RECIPIENT', () => {
  const stage = fakeStage();
  const device = tmp();
  // Hand-rolled stage: escrow carries recipient A's identity, but the bundle is sealed to B.
  const scratch = tmp();
  const merged = build.mergeArmorSources({
    armorSrc: read(join(ROOT, 'scripture-armor', 'armor.mjs')),
    scanSrc: read(join(ROOT, 'scripture-armor', 'scan.mjs')),
    refitSrc: read(join(ROOT, 'scripture-armor', 'refit-net.mjs')),
  });
  const signer = armor.createIdentity(join(scratch, 'signer'), 't-signer');
  const recipA = armor.createIdentity(join(scratch, 'a'), 't-a');
  const recipB = armor.createIdentity(join(scratch, 'b'), 't-b');
  const escrow = armor.createIdentity(join(scratch, 'escrow'), 't-escrow');
  const peerOf = (id) => armor.parsePublicBlock(armor.publicBlock(id));
  writeFileSync(join(stage, 'scripture-armor', 'armor-bundle.scripture'),
    armor.sealPlaintext(Buffer.from(merged.code, 'utf8'), signer, peerOf(recipB)).text);
  writeFileSync(join(stage, 'scripture-armor', 'armor-bundle.key.scripture'),
    armor.sealPlaintext(Buffer.from(read(join(scratch, 'a', 'identity.json')), 'utf8'), signer, peerOf(escrow)).text);
  writeFileSync(join(stage, 'scripture-armor', 'armor.mjs'), build.armorShimSource(merged.exports.armor));
  writeFileSync(join(stage, 'scripture-armor', 'refit-net.mjs'), build.armorShimSource(merged.exports.refit));
  writeFileSync(join(stage, 'scripture-armor', 'scan.mjs'), build.armorShimSource(merged.exports.scan));
  writeFileSync(join(stage, 'lib', 'armor-bundle-pin.mjs'),
    build.armorPinSource({ signerSignFp: signer.signFp, escrowIdentityDoc: JSON.parse(read(join(scratch, 'escrow', 'identity.json'))) }));
  const out = bootChild(stage, device, `console.log('STATE', JSON.stringify(loader.armorBundleState()));`);
  assert.match(out, /"ok":false,"source":null,"code":"RECIPIENT"/);
  rmSync(stage, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

test('bake guard: a plaintext armor part is refused by name; the sealed part and a clean tar pass', async () => {
  const { armorPartProblems, armorTarProblems } = await import(pathToFileURL(join(ROOT, 'scripts', 'build-payload.mjs')).href);
  // A source-shaped stage (what the pre-F-03 bake shipped) names its problems.
  const plain = fakeStage();
  const plainFiles = ['lib/armor-bundle.mjs', 'light-runtime/artifact.mjs',
    'scripture-armor/armor.mjs', 'scripture-armor/scan.mjs', 'scripture-armor/refit-net.mjs',
    'scripture-armor/vaultd.mjs', 'scripture-armor/cell.mjs', 'scripture-armor/README.md'];
  const plainProblems = armorPartProblems(plain, plainFiles);
  assert.ok(plainProblems.some((p) => p.includes('not exactly the sealed bundle set')), 'the wrong file set is named');
  assert.ok(plainProblems.some((p) => p.includes('armor.mjs is not the generated loader shim')), 'the plaintext armor.mjs is named');
  assert.ok(plainProblems.some((p) => p.includes('armor-bundle-pin.mjs')), 'the missing pin is named');
  // The sealed stage (the bake's own transform) is clean.
  const sealed = fakeStage();
  build.sealArmorPart(sealed, { armorModule: armor });
  const sealedFiles = ['lib/armor-bundle.mjs', 'lib/armor-bundle-pin.mjs', 'light-runtime/artifact.mjs',
    ...['armor-bundle.key.scripture', 'armor-bundle.scripture', 'armor.mjs', 'refit-net.mjs', 'scan.mjs'].map((f) => `scripture-armor/${f}`)];
  assert.deepEqual(armorPartProblems(sealed, sealedFiles), []);
  // Tar level: the bundle set passes; any extra armor entry or a missing bundle is named.
  const goodEntries = ['sol-ghost/lib/armor-bundle-pin.mjs',
    ...['armor-bundle.key.scripture', 'armor-bundle.scripture', 'armor.mjs', 'refit-net.mjs', 'scan.mjs'].map((f) => `sol-ghost/scripture-armor/${f}`)];
  assert.deepEqual(armorTarProblems(goodEntries), []);
  const badProblems = armorTarProblems(['sol-ghost/scripture-armor/armor.mjs', 'sol-ghost/scripture-armor/vaultd.mjs']);
  assert.ok(badProblems.some((p) => p.includes('vaultd.mjs')), 'the plaintext tar entry is named');
  assert.ok(badProblems.some((p) => p.includes('armor-bundle.scripture')), 'the missing bundle is named');
  rmSync(plain, { recursive: true, force: true });
  rmSync(sealed, { recursive: true, force: true });
});

// Distinctive armor SOURCE text (comments + body strings from the armor implementation).
// Protocol constants and export names are not markers: the loader implements the public
// format (FORMAT.md) and the shims name the API — neither is the armor implementation.
const SOURCE_MARKERS = [
  'Seal a file key to a recipient',
  'harvest-now/decrypt-later is closed',
  'Addendum M network mechanisms',
  'policy.json in the identity store, owner-edited',
  'Binary lane (SPEC §1.4)',
  'dual approval: stage 1 recorded',
  'A flow opens with a signed',
  'downgrade is a refusal, not a fallback',
];

test('the bake: payload armor part is exactly the sealed bundle + shims, with no readable armor source', async () => {
  const { buildPayload } = await import(pathToFileURL(join(ROOT, 'scripts', 'build-payload.mjs')).href);
  const out = tmp();
  const r = buildPayload({ out });
  assert.ok(r.armor?.bundleBytes > 100_000, 'bundle sealed');
  const scratch = tmp();
  execFileSync('tar', ['-xf', r.tar, '-C', scratch]);
  const armorDir = join(scratch, 'sol-ghost', 'scripture-armor');
  assert.deepEqual(readdirSync(armorDir).sort(),
    ['armor-bundle.key.scripture', 'armor-bundle.scripture', 'armor.mjs', 'refit-net.mjs', 'scan.mjs']);
  // The shims are small loader files; the originals were 119 KB / 17 KB / 29 KB of source.
  assert.ok(statSync(join(armorDir, 'armor.mjs')).size < 6_000, 'armor.mjs in the payload is a shim, not the source');
  // Grep-level evidence: no armor source text anywhere in the armor part or its pin module.
  const scanTargets = [...readdirSync(armorDir).map((f) => join(armorDir, f)), join(scratch, 'sol-ghost', 'lib', 'armor-bundle-pin.mjs')];
  for (const file of scanTargets) {
    const content = read(file);
    for (const marker of SOURCE_MARKERS) {
      assert.ok(!content.includes(marker), `${file} leaks armor source marker: ${marker}`);
    }
  }
  // And the extracted payload actually boots its armor from the sealed bundle.
  const device = tmp();
  const outBoot = bootChild(join(scratch, 'sol-ghost'), device, `
    console.log('STATE', JSON.stringify(loader.armorBundleState()));
    ${ROUND_TRIP}
    const artifact = await import(process.argv[3]);
    const fs2 = await import('node:fs'); const os2 = await import('node:os'); const path2 = await import('node:path');
    const idDir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'bake-test-light-'));
    const identity = artifact.ensureDeviceIdentity(idDir);
    const built = artifact.buildEngineArtifact({ identity, bundleFiles: [{ path: 'seat.mjs', bytes: Buffer.from('seat code') }], pinnedFiles: [], weights: null, model: null });
    const opened = artifact.verifyAndOpenArtifact({ identity, text: built.text, pinSignFp: identity.signFp });
    if (!opened || opened.files?.get('seat.mjs')?.toString('utf8') !== 'seat code') throw new Error('artifact open mismatch');
    console.log('ARTIFACT OK');
  `, [pathToFileURL(join(scratch, 'sol-ghost', 'light-runtime', 'artifact.mjs')).href]);
  assert.match(outBoot, /"ok":true,"source":"bootstrap"/);
  assert.match(outBoot, /ROUND-TRIP OK/);
  assert.match(outBoot, /ARTIFACT OK/);
  rmSync(out, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  rmSync(device, { recursive: true, force: true });
});
