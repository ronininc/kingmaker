// Tests for scripts/release-gate.mjs — the staged release gate.
// Run: node test/release-gate.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildManifest, splitStream } from '../lib/release-manifest.mjs';
import { decideSignature, treeHash, verifyStagedRelease } from '../scripts/release-gate.mjs';

const PIN = '4C75DB94DFBE6CA6F87EFA56A5C5F0D6C9244AD1';
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed += 1; console.log(`  ok - ${name}`); };

function makeApp(dir, { engineText = 'engine-v1' } = {}) {
  const app = join(dir, 'Kingmaker.app');
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'MacOS', 'KingmakerEngine'), engineText);
  writeFileSync(join(app, 'Contents', 'Resources', 'payload-note.txt'), 'payload');
  symlinkSync('MacOS/KingmakerEngine', join(app, 'Contents', 'engine-link'));
  return app;
}

async function makeRelease(appDir, outDir, { partSize = 700 } = {}) {
  const parent = dirname(appDir);
  const tgz = join(outDir, 'app.tar.gz');
  const r = spawnSync('tar', ['-czf', tgz, '-C', parent, 'Kingmaker.app'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const split = await splitStream(createReadStream(tgz), { partSize, outDir, archive: 'Kingmaker-9.9.9.tar.gz' });
  const manifest = buildManifest({
    version: '9.9.9', tag: 'v9.9.9',
    app: { bundleId: 'com.ronininc.solghost', version: '9.9.9' },
    archive: { name: 'Kingmaker-9.9.9.tar.gz', size: split.size, sha256: split.sha256 },
    parts: split.parts, partSize,
    launcher: { sourceRepo: 'fixture/launcher', sourceCommit: 'b'.repeat(40), name: 'Ronin Launcher.app', format: 'zip', required: true, version: '0.3.1', archive: 'Ronin-Launcher.zip', sha256: 'a'.repeat(64), size: 123 },
  });
  return { manifest, split };
}

const rootProbe = { strictOk: true, pinVerified: true, verifiedPin: PIN, requirementText: `designated => identifier "com.ronininc.solghost" and certificate root = H"${PIN}"`, detailsText: 'Authority=Kingmaker Release\nIdentifier=com.ronininc.solghost\nflags=0x10000(runtime)' };
const leafProbe = { strictOk: true, pinVerified: true, verifiedPin: PIN, requirementText: `designated => identifier "com.ronininc.solghost" and certificate leaf = H"${PIN}"`, detailsText: 'Authority=Kingmaker Release\nIdentifier=com.ronininc.solghost\nflags=0x10000(runtime)' };

/* decideSignature — the installer's own test, replicated */
{
  ok('root-form requirement passes (the self-signed phrasing)', decideSignature(rootProbe, PIN).ok);
  ok('leaf-form requirement passes', decideSignature(leafProbe, PIN).ok);
  const wrong = decideSignature({ ...rootProbe, pinVerified: false, requirementText: `certificate root = H"${'B'.repeat(40)}"` }, PIN);
  ok('wrong signer refused', !wrong.ok && wrong.problems.some((p) => p.includes('not the pinned')));
  const adhoc = decideSignature({ ...rootProbe, detailsText: 'Signature=adhoc' }, PIN);
  ok('adhoc refused', !adhoc.ok && adhoc.problems.some((p) => p.includes('ad-hoc')));
  const noProbe = decideSignature(null, PIN);
  ok('missing probe refuses (fail-closed)', !noProbe.ok);
  const strictFail = decideSignature({ ...rootProbe, strictOk: false }, PIN);
  ok('strict verify failure refused', !strictFail.ok);
}

/* treeHash determinism */
{
  const d = mkdtempSync(join(tmpdir(), 'gate-tree-'));
  const app = makeApp(d);
  const h1 = treeHash(app).hash;
  const h2 = treeHash(app).hash;
  ok('treeHash is deterministic', h1 === h2);
}

/* Full gate — happy path, then the 0.4.2 failure shape */
{
  const d = mkdtempSync(join(tmpdir(), 'gate-full-'));
  const srcParent = join(d, 'src'); mkdirSync(srcParent, { recursive: true });
  const app = makeApp(srcParent);
  const relDir = join(d, 'release'); mkdirSync(relDir, { recursive: true });
  const { manifest } = await makeRelease(app, relDir);

  const good = await verifyStagedRelease({ manifest, partsDir: relDir, sourceApp: app, stageDir: join(d, 'stage1'), pin: PIN, probe: rootProbe });
  ok('staged release passes end to end', good.ok === true && good.problems.length === 0);

  // The 0.4.2 shape: the archive was built from a DIFFERENT app than the one inspected.
  const otherParent = join(d, 'other'); mkdirSync(otherParent, { recursive: true });
  const otherApp = makeApp(otherParent, { engineText: 'engine-v2-STALE' });
  const stale = await verifyStagedRelease({ manifest, partsDir: relDir, sourceApp: otherApp, stageDir: join(d, 'stage2'), pin: PIN, probe: rootProbe });
  ok('stale payload refused', stale.ok === false && stale.problems.some((p) => p.includes('KingmakerEngine')));

  // Wrong signer on the staged app.
  const wrongSig = await verifyStagedRelease({ manifest, partsDir: relDir, sourceApp: app, stageDir: join(d, 'stage3'), pin: PIN, probe: { ...rootProbe, pinVerified: false, requirementText: `certificate leaf = H"${'C'.repeat(40)}"` } });
  ok('wrong signer refused at the gate', wrongSig.ok === false);

  // A corrupted part never reaches extraction.
  const part0 = join(relDir, manifest.parts[0].name);
  const bytes = readFileSync(part0); bytes[10] ^= 0xff; writeFileSync(part0, bytes);
  const corrupt = await verifyStagedRelease({ manifest, partsDir: relDir, sourceApp: app, stageDir: join(d, 'stage4'), pin: PIN, probe: rootProbe });
  ok('corrupted part refused by verifyParts', corrupt.ok === false && corrupt.checks.parts.ok === false);
}

/* The app was given back before the parts were unpacked: its listing or its fingerprint still holds the parts to it */
{
  const d = mkdtempSync(join(tmpdir(), 'gate-back-'));
  const packed = async (name, change = () => {}) => {
    const parent = join(d, name), relDir = join(d, `${name}-release`); mkdirSync(relDir, { recursive: true });
    const app = makeApp(parent); chmodSync(join(app, 'Contents/MacOS/KingmakerEngine'), 0o755);
    const sourceTree = treeHash(app); change(app);
    const { manifest } = await makeRelease(app, relDir); rmSync(app, { recursive: true });
    return { manifest, partsDir: relDir, sourceTree, stageDir: join(d, `${name}-stage`), pin: PIN, probe: rootProbe };
  };
  const same = await packed('same');
  ok('the same app passes against its listing', (await verifyStagedRelease({ ...same, expectedAppTreeSha256: same.sourceTree.hash })).ok === true);
  ok('the same app passes against its fingerprint alone', (await verifyStagedRelease({ ...same, sourceTree: undefined, expectedAppTreeSha256: same.sourceTree.hash })).ok === true);
  const other = await verifyStagedRelease({ ...same, sourceTree: undefined, expectedAppTreeSha256: 'f'.repeat(64) });
  ok('an app with another fingerprint is refused', other.ok === false && other.problems.some((p) => p.includes('not the one in the receipt')));
  const both = await verifyStagedRelease({ ...same, expectedAppTreeSha256: 'f'.repeat(64) });
  ok('the fingerprint counts even when the listing agrees', both.ok === false && both.problems.some((p) => p.includes('not the one in the receipt')));
  const nothing = await verifyStagedRelease({ ...same, sourceTree: undefined });
  ok('with nothing to compare it with, it is refused', nothing.ok === false && nothing.problems.some((p) => p.includes('nothing to compare')));
  for (const [what, change, says] of [
    ['other bytes', (a) => writeFileSync(join(a, 'Contents/MacOS/KingmakerEngine'), 'engine-v2'), 'Contents/MacOS/KingmakerEngine: content differs'],
    ['a file too many', (a) => writeFileSync(join(a, 'Contents/extra'), 'x'), 'an extra Contents/extra'],
    ['a file too few', (a) => rmSync(join(a, 'Contents/Resources/payload-note.txt')), 'is missing Contents/Resources/payload-note.txt'],
    ['a program that can no longer be started', (a) => chmodSync(join(a, 'Contents/MacOS/KingmakerEngine'), 0o644), 'Contents/MacOS/KingmakerEngine: cannot be started'],
  ]) {
    const r = await packed(what.replaceAll(' ', '-'), change), v = await verifyStagedRelease(r);
    ok(`${what} in the parts: refused by name`, v.ok === false && v.problems.some((p) => p.includes(says)));
    ok(`${what}: nothing is left unpacked`, !existsSync(r.stageDir));
  }
}

// ---- a script ends with its code: by itself when nothing is left to do, and soon when something was left open ----
{
  const ends = (more) => { const at = Date.now(), r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { endWith } from ${JSON.stringify(new URL('../scripts/release-gate.mjs', import.meta.url).href)}; endWith(3); ${more}`], { encoding: 'utf8', timeout: 60_000 }); return { code: r.status, said: r.stdout.trim(), took: Date.now() - at }; };
  const quiet = ends("setImmediate(() => console.log('still there'));"), open = ends('setInterval(() => {}, 1000);');
  ok('a script that is done ends by itself, and is not cut off', quiet.code === 3 && quiet.said === 'still there');
  ok('one that left something open still ends, with the same code', open.code === 3 && open.took >= 3000);
}

console.log(`release-gate: ${passed} checks passed`);
