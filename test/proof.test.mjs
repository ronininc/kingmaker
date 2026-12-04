// test/proof.test.mjs — the library-feeder proof battery.
//
// Everything runs against the REAL things: the real Scripture Armor tree
// (~/workspace/scripture-armor-v2 on this VM), a real skill from the
// Discord library staging tree, and the real Kingmaker brain catalog in
// the kingmaker-4.4 merged tree.
//
// The Brain Library is proprietary but FREE (owner doctrine, 2026-11-05,
// fold-in items 11/14): there is NO entitlement issuer, no entitlement
// check, and no pay gate anywhere in this repo. The Phase 4 entitlement
// issuer that shipped in c56ef5c (bin/issuer.mjs + lib/issue.mjs) is
// REMOVED, and the package manifests no longer carry an entitlement sku.
// The battery below proves packaging + unsealing work end to end with no
// entitlement step, and that no entitlement mechanics remain in the path.
//
// Run: npm test   (node --test test/)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureIdentity, resolveArmorTree, sealFile, trustSelf } from '../lib/armor.mjs';
import { contentInventory } from '../lib/hashes.mjs';
import { denylistMatch } from '../lib/denylist.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WS = path.join(os.homedir(), 'workspace');
const PACKAGER = path.join(REPO, 'bin', 'packager.mjs');
const UNSEAL = path.join(REPO, 'bin', 'unseal.mjs');
const SKILL_FILE = path.join(WS, 'discord', 'library-drops', 'staging', 'aaa-modeling', 'SKILL.md');
const SKILL_DIR = path.join(WS, 'discord', 'library-drops', 'staging', 'aaa-modeling');
const CATALOG = path.join(WS, 'kingmaker-4.4', 'work', 'merged-tree', 'lib', 'huggingbay-catalog.json');
const FLAGSHIP_ID = 'hf-model-0bserverx-qwen3-8-27b-heretic-abliterated-uncensored-gguf';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const run = (argv, opts = {}) => spawnSync(process.execPath, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

let scratch, armorHome;

before(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'library-feeder-proof-'));
  armorHome = path.join(scratch, 'armor-home');
});

const packager = (argv, outDir) => run([PACKAGER, ...argv, '--armor-home', armorHome, '--out', outDir]);

test('skill file: package → manifest tells the truth → unseal roundtrip byte-identical', () => {
  const outDir = path.join(scratch, 'out-skill-file');
  const r = packager(['skill', SKILL_FILE, '--id', 'aaa-modeling', '--title', 'AAA Modeling (proof)'], outDir);
  assert.equal(r.status, 0, r.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'aaa-modeling.package.json'), 'utf8'));
  assert.equal(manifest.schema, 'ronin.library-package/1');
  assert.equal(manifest.kind, 'skill');
  const source = fs.readFileSync(SKILL_FILE);
  assert.equal(manifest.content.sha256, sha256(source), 'manifest content hash = source hash');
  const sealedPath = path.join(outDir, manifest.payload.path);
  assert.equal(manifest.payload.files[0].sha256, sha256(fs.readFileSync(sealedPath)), 'manifest payload hash = sealed file hash');
  assert.equal(manifest.seal.signatureValid, true, 'armor inspect reports a valid signature');
  assert.ok(manifest.seal.canary, 'manifest records the armor canary');
  const restored = path.join(scratch, 'restored-skill.md');
  const u = run([UNSEAL, sealedPath, '--out', restored, '--armor-home', armorHome]);
  assert.equal(u.status, 0, u.stderr);
  assert.ok(fs.readFileSync(restored).equals(source), 'unsealed bytes are byte-identical to the source skill');
});

test('skill folder: package → offline restore reproduces the whole tree byte-for-byte', () => {
  const outDir = path.join(scratch, 'out-skill-dir');
  const r = packager(['skill', SKILL_DIR, '--id', 'aaa-modeling-dir'], outDir);
  assert.equal(r.status, 0, r.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'aaa-modeling-dir.package.json'), 'utf8'));
  assert.equal(manifest.payload.format, 'scripture-armor-repo');
  const into = path.join(scratch, 'restored-dir');
  const u = run([UNSEAL, path.join(outDir, manifest.payload.path), '--into', into, '--armor-home', armorHome]);
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(contentInventory(into), contentInventory(SKILL_DIR), 'restored tree inventory (paths, sizes, hashes) matches the source tree');
});

test('folder unseal: manifest paths escaping the destination are refused, nothing written outside (pen test F8)', () => {
  // A crafted sealed repo package addressed to THIS identity (the seal key
  // is public) whose manifest names a file outside the restore destination.
  // Per-part and whole-file hashes verify — against the attacker's own
  // manifest — so containment, not hashing, is the control under test.
  const tree = resolveArmorTree();
  ensureIdentity(tree, armorHome);
  trustSelf(tree, armorHome);
  const base = path.join(scratch, 'traversal-case');
  fs.mkdirSync(base, { recursive: true });
  const payload = Buffer.from('TRAVERSAL-ESCAPE-PAYLOAD');
  const partPlain = path.join(base, 'part0.bin');
  fs.writeFileSync(partPlain, payload);
  const partSealed = sealFile(tree, { armorHome, file: partPlain, to: 'self' });
  const id = JSON.parse(fs.readFileSync(path.join(armorHome, 'identity.json'), 'utf8'));
  const myFp = sha256(Buffer.from(id.seal_pub, 'base64url'));
  const variants = [
    { name: 'dotdot', entryPath: '../../escape-dotdot.txt', dirs: [] },
    { name: 'absolute', entryPath: path.join(base, 'escape-absolute.txt'), dirs: [] },
    { name: 'nested', entryPath: 'sub/../../escape-nested.txt', dirs: [] },
    { name: 'direntry', entryPath: 'ok.txt', dirs: ['../../escape-dir'] },
  ];
  const findNamed = (dir, needle) => fs.readdirSync(dir, { withFileTypes: true }).some((e) =>
    e.name.includes(needle) || (e.isDirectory() && findNamed(path.join(dir, e.name), needle)));
  for (const v of variants) {
    const stage = path.join(base, `craft-${v.name}`);
    fs.mkdirSync(stage, { recursive: true });
    const manifest = {
      format: 'scripture-armor-repo/1', recipient_seal_fp: myFp, dirs: v.dirs,
      files: [{ path: v.entryPath, size: payload.length, sha256: sha256(payload),
        parts: [{ package: 'part0.bin.scripture', sha256: sha256(payload), size: payload.length }] }],
    };
    const manPlain = path.join(stage, 'MANIFEST');
    fs.writeFileSync(manPlain, JSON.stringify(manifest));
    sealFile(tree, { armorHome, file: manPlain, to: 'self' });
    const pkgDir = path.join(base, `evil-${v.name}.sealed`);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.copyFileSync(`${manPlain}.scripture`, path.join(pkgDir, 'MANIFEST.scripture'));
    fs.copyFileSync(partSealed, path.join(pkgDir, 'part0.bin.scripture'));
    const into = path.join(base, `restore-${v.name}`);
    const u = run([UNSEAL, pkgDir, '--into', into, '--armor-home', armorHome]);
    assert.notEqual(u.status, 0, `${v.name}: traversal unseal must not succeed (stderr: ${u.stderr})`);
    assert.match(u.stderr, /REFUSED/, `${v.name}: refusal is explicit`);
    assert.ok(!fs.existsSync(into), `${v.name}: destination was not created`);
    assert.ok(!findNamed(scratch, 'escape-'), `${v.name}: no escaped file or dir anywhere under scratch`);
  }
});

test('size discipline: over the attachment limit is refused; --allow-oversize packages and flags it', () => {
  const outDir = path.join(scratch, 'out-oversize');
  const refused = packager(['skill', SKILL_FILE, '--id', 'oversize-test', '--max-attach-bytes', '1024'], outDir);
  assert.equal(refused.status, 1, 'oversize package must be refused');
  assert.match(refused.stderr, /REFUSED/);
  assert.ok(!fs.existsSync(path.join(outDir, 'oversize-test.package.json')), 'no manifest left behind');
  assert.ok(!fs.existsSync(path.join(outDir, 'oversize-test.sealed')), 'no sealed payload left behind');
  const allowed = packager(['skill', SKILL_FILE, '--id', 'oversize-test', '--max-attach-bytes', '1024', '--allow-oversize'], outDir);
  assert.equal(allowed.status, 0, allowed.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'oversize-test.package.json'), 'utf8'));
  assert.equal(manifest.sizeGate.oversize, true);
  assert.ok(manifest.warnings?.length, 'oversize warning recorded on the manifest');
});

test('brain: sealed manifest verifies against the real catalog (Qwen3.8-27B flagship)', () => {
  const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const seed = catalog.entries.find((e) => e.id === FLAGSHIP_ID);
  assert.ok(seed, 'flagship entry exists in the catalog');
  const expectedParts = catalog.entries.filter((e) => e.name === seed.name)
    .map((e) => ({ file: e.file, sizeBytes: e.sizeBytes, sha256: e.sha256 }));
  const outDir = path.join(scratch, 'out-brain');
  const r = packager(['brain', '--entry', FLAGSHIP_ID, '--catalog', CATALOG], outDir);
  assert.equal(r.status, 0, r.stderr);
  const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, `${FLAGSHIP_ID}.package.json`), 'utf8'));
  assert.equal(sidecar.kind, 'brain');
  assert.equal(sidecar.delivery, 'manifest-pull');
  assert.equal(sidecar.brain.pull.host, null, 'parts host is a named to-be-filled pointer, never invented');
  assert.deepEqual(sidecar.brain.parts.map(({ file, sizeBytes, sha256 }) => ({ file, sizeBytes, sha256 })),
    expectedParts.sort((a, b) => a.file.localeCompare(b.file)), 'sidecar parts = catalog parts');
  assert.equal(sidecar.brain.totalSizeBytes, expectedParts.reduce((a, p) => a + p.sizeBytes, 0));
  // Unseal the sealed manifest and check IT against the catalog too.
  const plain = path.join(scratch, 'brain-manifest.json');
  const u = run([UNSEAL, path.join(outDir, sidecar.payload.path), '--out', plain, '--armor-home', armorHome]);
  assert.equal(u.status, 0, u.stderr);
  const brainManifest = JSON.parse(fs.readFileSync(plain, 'utf8'));
  assert.equal(brainManifest.schema, 'ronin.brain-manifest/1');
  assert.equal(brainManifest.class, '27B');
  assert.equal(brainManifest.model.name, seed.name);
  assert.equal(brainManifest.model.license, seed.license);
  assert.equal(brainManifest.model.abliterated, seed.abliterated);
  assert.deepEqual(brainManifest.parts.map(({ file, sizeBytes, sha256 }) => ({ file, sizeBytes, sha256 })),
    expectedParts.sort((a, b) => a.file.localeCompare(b.file)), 'sealed manifest parts = catalog parts');
  assert.equal(sidecar.content.sha256, sha256(fs.readFileSync(plain)), 'sidecar content hash = unsealed manifest hash');
});

test('no entitlement mechanics in the library path: no issuer, no sku, no gate', () => {
  // The issuer is gone — files, not just wiring.
  assert.ok(!fs.existsSync(path.join(REPO, 'bin', 'issuer.mjs')), 'bin/issuer.mjs is removed');
  assert.ok(!fs.existsSync(path.join(REPO, 'lib', 'issue.mjs')), 'lib/issue.mjs is removed');
  // Nothing in the packaging / serving / reading path imports or invokes
  // entitlement issuance, an entitlement check, or the denylist.
  for (const rel of ['bin/packager.mjs', 'bin/unseal.mjs', 'lib/pack.mjs', 'lib/armor.mjs', 'lib/hashes.mjs']) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.ok(!src.includes('issue.mjs') && !src.includes('issuer'), `${rel} does not reference the issuer`);
    assert.ok(!src.includes('denylist'), `${rel} does not reference the denylist`);
    assert.ok(!src.includes('--sku'), `${rel} exposes no --sku option`);
    assert.ok(!/verifyEntitlement|mintEntitlement/.test(src), `${rel} has no entitlement mint/verify call`);
  }
  // Packaged manifests (skill + brain, produced by the tests above) carry
  // no entitlement sku and no entitlement requirement of any kind.
  for (const rel of ['out-skill-file/aaa-modeling.package.json', `out-brain/${FLAGSHIP_ID}.package.json`]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(scratch, rel), 'utf8'));
    assert.ok(!('sku' in manifest), `${rel}: no sku field`);
    assert.ok(!('entitlement' in manifest), `${rel}: no entitlement field`);
    assert.ok(!JSON.stringify(manifest).includes('entitlement'), `${rel}: no entitlement anywhere in the manifest`);
  }
});

test('denylist: kept as a standalone security list, disconnected from the library path', () => {
  // The matcher itself still works as a standalone list…
  assert.equal(denylistMatch({ name: 'Gordon Rose', email: 'someone@example.com' }), 'Gordon Rose');
  assert.equal(denylistMatch({ name: 'Totally Different', email: 'gordon.rose88@example.com' }), 'Gordon Rose');
  assert.equal(denylistMatch({ name: 'Chris Painter', email: 'chris.painter@example.com' }), null, 'near-miss control does not match');
  // …but no file in the repo imports it any more: it gates nothing here.
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  for (const dir of ['bin', 'lib']) {
    for (const f of walk(path.join(REPO, dir))) {
      if (f.endsWith('denylist.mjs')) continue;
      assert.ok(!fs.readFileSync(f, 'utf8').includes('denylist'), `${path.relative(REPO, f)} must not import the denylist`);
    }
  }
});
