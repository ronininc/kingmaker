#!/usr/bin/env tsx
// STAGED DELETE BY VOICE — find → ask → stage in the Desktop's To Delete folder → "delete them" → the Trash.
//
//   SD-01 names and versions: semver, dates, v2, (1), copy, final, build numbers, prereleases, app bundle versions;
//         families rank by version then mtime; "all except the latest" keeps only the newest.
//   SD-02 selections: all except the latest (N), keep the newest, the oldest (N), everything but / only <version>,
//         spoken "four point two", the duplicates, all of them, the first/third, "not the newest", "only 4.2, not 4.5".
//   SD-03 requests: subject / kind / place / selection; vague requests ("delete my files") ask what and where; other
//         lanes' words ("delete the 3pm meeting", "remove the background") are never claimed; answers merge.
//   SD-04 safety: system paths, /Library, ~/Library, dot-files, .git, node_modules, outside the home, inside an app
//         bundle, the To Delete folder and the top-level folders are all refused; Apple's apps never become candidates.
//   SD-05 search on a temp home: app bundle versions from Info.plist; never ~/Library, a git tree, node_modules, a
//         hidden folder or the inside of an app bundle.
//   SD-06 staging moves the items and writes a manifest (original paths, sizes, device + inode, sha256, time).
//   SD-07 "put them back" restores them byte-identical (files and a whole app bundle); the empty folder goes away.
//   SD-08 "delete them" trashes ONLY what was staged; something else dropped in the folder is left alone.
//   SD-09 staging refuses a changed file, a protected path and an item that needs admin rights: nothing moves.
//   SD-10 the REAL authority spine + agent loop + turn interceptor, end to end (owner voice and typed console).
//   SD-11 ambiguity asks a question (no proposal, nothing moves); the answer resolves through the slot store; "no,
//         only 4.2" replaces a pending read-back.
//   SD-12 a vague request asks instead of matching broadly; the answer is merged in.
//   SD-13 a non-owner can't list, can't confirm and can't trash; a local program may only propose.
//   SD-14 the effect model: the staged trash is GREEN, staging YELLOW whatever the file names; Empty Trash stays RED.
//   SD-15 installers per family except the newest; byte-identical duplicates only.
//
// Hermetic: temp folders only (never the real home), a fake Trash, Spotlight off.
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/staged-delete-by-voice/run.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'staged-delete-')));
process.env.SOLOMON_RUNTIME_ROOT = SCRATCH;
process.env.SOLOMON_DATA_DIR = join(SCRATCH, 'data');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_CS_ENFORCE = '1';
delete process.env.SOLOMON_CS_DIRECT_COMMAND_APPROVAL;
mkdirSync(join(SCRATCH, 'data', 'sqlite'), { recursive: true });

const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (e) { const detail = e instanceof Error ? (e.stack ?? e.message) : String(e); results.push({ name, ok: false, detail }); console.log(`FAIL ${name}\n     ${detail.split("\n").slice(0, 30).join('\n     ')}`); }
}

// ── a temp Mac ─────────────────────────────────────────────────────────────────────────────────────────
interface World { root: string; home: string; apps: string; trash: string; roots: { home: string; applications: string[] }; trashed: string[][] }
let worldN = 0;
function makeWorld(): World {
  const root = join(SCRATCH, `w${++worldN}`);
  const home = join(root, 'home');
  const apps = join(root, 'Applications');
  for (const d of ['Desktop', 'Downloads', 'Documents', 'Library']) mkdirSync(join(home, d), { recursive: true });
  mkdirSync(apps, { recursive: true });
  const trash = join(root, 'Trash');
  mkdirSync(trash, { recursive: true });
  return { root, home, apps, trash, roots: { home, applications: [apps] }, trashed: [] };
}
let tick = Date.parse('2026-01-01T00:00:00Z') / 1000;
function file(path: string, content: string | Buffer, ageOrder?: number): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  const t = ageOrder !== undefined ? Date.parse('2026-01-01T00:00:00Z') / 1000 + ageOrder * 3600 : (tick += 60);
  utimesSync(path, t, t);
  return path;
}
function app(w: World, name: string, version: string, bundleId = `org.example.${name.replace(/\W+/g, '').toLowerCase()}`, dir = w.apps): string {
  const p = join(dir, name);
  file(join(p, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key>\n<string>${bundleId}</string>\n<key>CFBundleShortVersionString</key>\n<string>${version}</string>\n</dict></plist>\n`);
  file(join(p, 'Contents', 'MacOS', name.replace(/\.app$/, '')), `#!/bin/sh\necho ${name} ${version}\n`);
  file(join(p, 'Contents', 'Resources', 'blender.py'), `print("${version}")\n`.repeat(50));
  return p;
}
function fakeTrasher(w: World) {
  return {
    available: () => true,
    async trash(paths: string[]) {
      w.trashed.push([...paths]);
      return paths.map((p) => {
        try { renameSync(p, join(w.trash, `${w.trashed.length}-${p.split('/').pop()}`)); return { path: p, ok: true }; } catch { return { path: p, ok: false }; }
      });
    },
  };
}
function sha(path: string): string { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
function treeHash(dir: string): string {
  const h = createHash('sha256');
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = join(d, e.name); h.update(relative(dir, p)); if (e.isDirectory()) walk(p); else h.update(readFileSync(p)); } };
  walk(dir);
  return h.digest('hex');
}
const STAGING = (w: World) => join(w.home, 'Desktop', 'Sol Ghost — To Delete');

/** The world most checks use: Blender apps, installers, reports with copies, exports with a copy. */
function richWorld(): World {
  const w = makeWorld();
  app(w, 'Blender 4.2.app', '4.2', 'org.blenderfoundation.blender');
  app(w, 'Blender 4.5.app', '4.5', 'org.blenderfoundation.blender');
  app(w, 'Blender.app', '5.0', 'org.blenderfoundation.blender');
  app(w, 'Safari.app', '19.0', 'com.apple.Safari');
  const dl = join(w.home, 'Downloads');
  file(join(dl, 'blender-4.2.0-macos-arm64.dmg'), 'dmg 4.2'.repeat(1000), 1);
  file(join(dl, 'blender-4.5.1-macos-arm64.dmg'), 'dmg 4.5'.repeat(1000), 2);
  file(join(dl, 'blender-5.0.0-macos-arm64.dmg'), 'dmg 5.0'.repeat(1000), 3);
  file(join(dl, 'zoom-6.1.0.dmg'), 'zoom 6.1'.repeat(500), 4);
  file(join(dl, 'zoom-6.2.0.dmg'), 'zoom 6.2'.repeat(500), 5);
  const docs = join(w.home, 'Documents');
  file(join(docs, 'Report.pdf'), 'REPORT v1 bytes', 1);
  file(join(docs, 'Report (1).pdf'), 'REPORT v1 bytes', 2);
  file(join(docs, 'Report copy.pdf'), 'REPORT v1 bytes', 3);
  file(join(docs, 'Report v2.pdf'), 'REPORT v2 different', 4);
  file(join(w.home, 'Desktop', 'export_final.mp4'), 'EXPORT bytes', 1);
  file(join(w.home, 'Desktop', 'export_final (1).mp4'), 'EXPORT bytes', 2);
  file(join(w.home, 'Desktop', 'export_draft.mp4'), 'DRAFT bytes', 3);
  // Never candidates:
  file(join(w.home, 'Library', 'Application Support', 'Blender', 'blender-settings.blend'), 'settings');
  file(join(docs, 'blender-addon', '.git', 'HEAD'), 'ref: main');
  file(join(docs, 'blender-addon', 'blender_tool.py'), 'code');
  file(join(docs, 'node_modules', 'blender-lib', 'index.js'), 'code');
  file(join(w.home, 'Downloads', '.hidden', 'blender-secret.dmg'), 'hidden');
  return w;
}

async function main(): Promise<void> {
  const V = await import('../../server/src/runtime/control-surface/providers/files/versions.ts');
  const R = await import('../../server/src/runtime/control-surface/providers/files/request.ts');
  const S = await import('../../server/src/runtime/control-surface/providers/files/safety.ts');
  const F = await import('../../server/src/runtime/control-surface/providers/files/search.ts');
  const P = await import('../../server/src/runtime/control-surface/providers/files/plan.ts');
  const G = await import('../../server/src/runtime/control-surface/providers/files/staging.ts');

  await check('SD-01 names and versions: semver, dates, v2, (1), copy, final, builds, prereleases, bundle versions; latest = last', () => {
    const b = V.parseName('Blender 4.2.app');
    assert.deepEqual([b.version, b.base, b.ext], [[4, 2], 'blender', '.app']);
    const dmg = V.parseName('blender-4.2.0-macos-arm64.dmg');
    assert.deepEqual([dmg.version, dmg.base, dmg.ext, dmg.versionText], [[4, 2, 0], 'blender macos arm64', '.dmg', '4.2.0']);
    assert.deepEqual([V.parseName('Report (1).pdf').copyIndex, V.parseName('Report (1).pdf').base], [1, 'report']);
    assert.deepEqual([V.parseName('Report copy 2.pdf').copyIndex, V.parseName('Report copy.pdf').copyIndex, V.parseName('Report copy.pdf').base], [2, 1, 'report']);
    const shot = V.parseName('Screenshot 2026-10-01 at 10.22.33 PM.png');
    assert.deepEqual([shot.date, shot.version, shot.base, shot.timeSeconds], ['2026-10-01', null, 'screenshot', 22 * 3600 + 22 * 60 + 33]);
    assert.deepEqual(V.parseName('export_v2.mp4').version, [2]);
    assert.equal(V.parseName('Export final final.mov').finalCount, 2);
    assert.equal(V.parseName('Export final final.mov').base, 'export');
    assert.equal(V.parseName('tool-build 1234.zip').build, 1234);
    assert.equal(V.parseName('backup_20261001.tar.gz').date, '2026-10-01');
    assert.equal(V.parseName('backup_20261001.tar.gz').ext, '.tar.gz');
    const beta = V.parseName('Thing 2.0-beta1.dmg');
    assert.deepEqual([beta.version, beta.prerelease, beta.base], [[2, 0], -2, 'thing']);
    assert.deepEqual(V.parseName('Blender.app', { bundleVersion: '5.0.1' }).version, [5, 0, 1]);
    assert.equal(V.parseName('Blender 4.2').ext, '', '"4.2" is not an extension');
    assert.ok(V.compareRank({ parsed: beta, mtimeMs: 2 }, { parsed: V.parseName('Thing 2.0.dmg'), mtimeMs: 1 }) < 0, 'beta < release');
    assert.ok(V.compareRank({ parsed: V.parseName('a 4.10.dmg'), mtimeMs: 1 }, { parsed: V.parseName('a 4.9.dmg'), mtimeMs: 2 }) > 0, '4.10 > 4.9 (numeric, not text)');
    assert.equal(V.versionMatches(V.parseName('x 4.2.3.dmg'), '4.2'), true);
    assert.equal(V.versionMatches(V.parseName('x 4.25.dmg'), '4.2'), false);
    assert.equal(V.versionMatches(V.parseName('x 5.dmg'), '5.0'), true);
    // Families + "all except the latest".
    const cand = (name: string, mtimeMs: number, bundleVersion?: string) => ({ path: `/x/${name}`, name, isDir: name.endsWith('.app'), isApp: name.endsWith('.app'), size: 10, sizeApprox: false, ino: mtimeMs, dev: 1, mtimeMs, location: 'Applications', bundleId: null, parsed: V.parseName(name, { bundleVersion }) });
    const fams = P.groupFamilies([cand('Blender.app', 1, '5.0'), cand('Blender 4.5.app', 3), cand('Blender 4.2.app', 2)]);
    assert.equal(fams.length, 1);
    assert.deepEqual(fams[0]!.members.map((m) => m.parsed.versionText), ['4.2', '4.5', '5.0'], 'ranked by version, not mtime or name');
  });

  await check('SD-02 selections: except the latest (N), keep the newest, oldest (N), but/only <version>, spoken numbers, duplicates, all, ordinals', () => {
    const S2 = (t: string) => R.parseSelection(t);
    assert.deepEqual(S2('all except the latest'), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2('all except the latest version'), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2('everything but the newest two'), { kind: 'all_except_latest', keep: 2 });
    assert.deepEqual(S2('all but the two most recent'), { kind: 'all_except_latest', keep: 2 });
    assert.deepEqual(S2('keep the newest'), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2("don't delete the latest one"), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2('not the newest one'), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2('everything but 4.5'), { kind: 'except_versions', versions: ['4.5'] });
    assert.deepEqual(S2('keep 5.0 and 4.5'), { kind: 'except_versions', versions: ['5.0', '4.5'] });
    assert.deepEqual(S2('only four point two'), { kind: 'only_versions', versions: ['4.2'] });
    assert.deepEqual(S2('4.2 and 4.5'), { kind: 'only_versions', versions: ['4.2', '4.5'] });
    assert.deepEqual(S2('only 4.2, not 4.5'), { kind: 'only_versions', versions: ['4.2'] });
    assert.deepEqual(S2('version two'), { kind: 'only_versions', versions: ['2'] });
    assert.deepEqual(S2('five point oh'), { kind: 'only_versions', versions: ['5.0'] });
    assert.deepEqual(S2('the oldest two'), { kind: 'oldest', count: 2 });
    assert.deepEqual(S2('the two oldest'), { kind: 'oldest', count: 2 });
    assert.deepEqual(S2('the oldest one'), { kind: 'oldest', count: 1 });
    assert.deepEqual(S2('the duplicates'), { kind: 'duplicates' });
    assert.deepEqual(S2('all of them'), { kind: 'all' });
    assert.deepEqual(S2('both'), { kind: 'all' });
    assert.deepEqual(S2('the first one'), { kind: 'ordinal', indexes: [0] });
    assert.deepEqual(S2('the first and the third'), { kind: 'ordinal', indexes: [0, 2] });
    assert.deepEqual(S2('the first two'), { kind: 'ordinal', indexes: [0, 1] });
    assert.deepEqual(S2('my old versions'), { kind: 'all_except_latest', keep: 1 });
    assert.deepEqual(S2('the newest one'), { kind: 'latest', count: 1 });
    assert.equal(S2('blender'), null);
  });

  await check('SD-03 requests: subject/kind/place/selection; vague asks; other lanes never claimed; answers merge', () => {
    const req = (t: string) => { const p = R.parseCleanupRequest(t); assert.ok(p && p.type === 'request', `${t} → ${JSON.stringify(p)}`); return p.request; };
    const a = req('delete my old Blender versions');
    assert.deepEqual([a.subject, a.selection, a.strength, a.kind, a.location], [['blender'], { kind: 'all_except_latest', keep: 1 }, 'weak', null, null]);
    assert.equal(req('delete my old Blender apps').strength, 'strong');
    const b = req('Solomon, please clean up the installers in Downloads except the newest');
    assert.deepEqual([b.subject, b.kind, b.location, b.selection], [[], 'installer', 'downloads', { kind: 'all_except_latest', keep: 1 }]);
    const c = req('delete the duplicate exports');
    assert.deepEqual([c.subject, c.selection], [['export'], { kind: 'duplicates' }]);
    const d = req('get rid of the old Zoom installers on my desktop');
    assert.deepEqual([d.subject, d.kind, d.location], [['zoom'], 'installer', 'desktop']);
    assert.equal(req('delete Blender').strength, 'weak');
    assert.deepEqual(req('delete Blender 4.2').selection, { kind: 'only_versions', versions: ['4.2'] });
    for (const t of ['delete my files', 'clean up my computer', 'delete everything', 'delete all my stuff', 'delete this folder']) assert.deepEqual(R.parseCleanupRequest(t), { type: 'vague', location: null, raw: t }, t);
    assert.deepEqual(R.parseCleanupRequest('clean up my Downloads'), { type: 'vague', location: 'downloads', raw: 'clean up my Downloads' });
    for (const t of ['delete the 3pm meeting', 'remove the background from this photo', 'delete that', 'delete them', 'open Blender', 'what are my goals', 'delete my old notes', 'remove the header from the site', 'yes, go ahead',
      'remove the old versions of the header', 'remove Slack from my dock', 'remove duplicate rows', 'delete the old versions of this page']) {
      assert.equal(R.parseCleanupRequest(t), null, t);
    }
    assert.deepEqual(R.parseStagedCommand('delete them'), { action: 'trash', explicit: false });
    assert.deepEqual(R.parseStagedCommand('Ghost, put them back'), { action: 'restore', explicit: false });
    assert.deepEqual(R.parseStagedCommand('empty the to delete folder'), { action: 'trash', explicit: true });
    assert.deepEqual(R.parseStagedCommand('delete everything in the To Delete folder'), { action: 'trash', explicit: true });
    assert.deepEqual(R.parseStagedCommand('put back the staged files'), { action: 'restore', explicit: true });
    assert.equal(R.parseStagedCommand('delete my files'), null);
    assert.equal(R.parseStagedCommand('empty the trash'), null, 'emptying the Trash is never this');
    const base = req('delete Blender');
    assert.deepEqual(R.mergeAnswer(base, 'all except the latest')?.selection, { kind: 'all_except_latest', keep: 1 });
    assert.equal(R.mergeAnswer(base, 'the installers')?.kind, 'installer');
    assert.equal(R.mergeAnswer(base, 'the ones in Downloads')?.location, 'downloads');
    assert.deepEqual(R.mergeAnswer(base, 'delete them all')?.selection, { kind: 'all' });
    assert.equal(R.mergeAnswer(base, 'what time is it'), null);
    assert.equal(R.mergeAnswer(base, 'open Safari'), null);
    assert.equal(R.mergeAnswer(base, 'hmm'), null);
    const vague = { raw: 'delete my files', subject: [], subjectDisplay: '', kind: null, location: null, selection: null, strength: 'strong' as const };
    const m = R.mergeAnswer(vague, 'the Blender installers in Downloads');
    assert.deepEqual([m?.subject, m?.kind, m?.location], [['blender'], 'installer', 'downloads']);
  });

  await check('SD-04 safety: system, /Library, ~/Library, dot-files, .git, node_modules, outside home, inside bundles, top folders refused', () => {
    const home = '/Users/owner';
    const roots = { home, applications: ['/Applications', `${home}/Applications`] };
    const refused = ['/System/Library/CoreServices/Finder.app', '/Library/Preferences/x.plist', '/usr/bin/zsh', '/etc/hosts', '/private/etc/hosts', '/opt/homebrew/x',
      `${home}/Library/Application Support/Blender`, `${home}/.ssh/id_ed25519`, `${home}/Documents/proj/.git/config`, `${home}/.Trash/x`, home, `${home}/Desktop`,
      `${home}/Downloads`, `${home}/Desktop/Sol Ghost — To Delete`, `${home}/Desktop/Sol Ghost — To Delete/x.dmg`, '/Applications/Blender.app/Contents/MacOS/Blender',
      '/Applications/notes.txt', '/Applications', '/Users/someone-else/Downloads/x.dmg', `${home}/Documents/node_modules/x`, 'Downloads/x.dmg',
      `${home}/Downloads/../Library/x`, `${home}/Documents/My.photoslibrary/x.jpg`, '/Applications/Utilities/Folder/Deep.app'];
    for (const p of refused) assert.ok(S.protectedReason(p, roots), `refused: ${p}`);
    for (const p of [`${home}/Downloads/blender-4.2.0.dmg`, '/Applications/Blender 4.2.app', '/Applications/Blender/Blender.app', `${home}/Applications/Tool.app`, `${home}/Documents/old/report.pdf`]) {
      assert.equal(S.protectedReason(p, roots), null, `allowed: ${p}`);
    }
    assert.equal(S.isAppleBundleId('com.apple.Safari'), true);
    assert.equal(S.isAppleBundleId('org.blenderfoundation.blender'), false);
  });

  const w5 = richWorld();
  await check('SD-05 search: plist versions; never ~/Library, a git tree, node_modules, a hidden folder, Apple apps or bundle insides', async () => {
    const appsReq = (R.parseCleanupRequest('delete my old Blender apps') as { request: import('../../server/src/runtime/control-surface/providers/files/request.ts').CleanupRequest }).request;
    const r1 = await F.findCandidates(appsReq, w5.roots, { mdfind: null });
    assert.deepEqual(r1.candidates.map((c) => [c.name, c.parsed.versionText]).sort(), [['Blender 4.2.app', '4.2'], ['Blender 4.5.app', '4.5'], ['Blender.app', '5.0']]);
    assert.ok(r1.candidates.every((c) => c.isApp && c.size > 0));
    const any = (R.parseCleanupRequest('delete my old Blender versions') as { request: import('../../server/src/runtime/control-surface/providers/files/request.ts').CleanupRequest }).request;
    const r2 = await F.findCandidates(any, w5.roots, { mdfind: null });
    const names = r2.candidates.map((c) => c.name).sort();
    assert.deepEqual(names, ['Blender 4.2.app', 'Blender 4.5.app', 'Blender.app', 'blender-4.2.0-macos-arm64.dmg', 'blender-4.5.1-macos-arm64.dmg', 'blender-5.0.0-macos-arm64.dmg']);
    for (const c of r2.candidates) assert.equal(S.protectedReason(c.path, w5.roots), null);
    const safari = (R.parseCleanupRequest('delete Safari app') as { request: import('../../server/src/runtime/control-surface/providers/files/request.ts').CleanupRequest }).request;
    assert.equal((await F.findCandidates(safari, w5.roots, { mdfind: null })).candidates.length, 0, "Apple's own app is never a candidate");
    // Spotlight hits are re-checked like walked ones.
    const fakeSpot = async () => [join(w5.home, 'Documents', 'blender-addon', 'blender_tool.py'), join(w5.home, 'Documents', 'node_modules', 'blender-lib', 'index.js'), join(w5.home, 'Library', 'Application Support', 'Blender', 'blender-settings.blend'), '/etc/blender.conf'];
    const r3 = await F.findCandidates({ ...any, location: 'documents' }, w5.roots, { mdfind: fakeSpot });
    assert.deepEqual(r3.candidates.map((c) => c.name), [], 'git tree / node_modules / Library / outside hits all dropped');
  });

  await check('SD-06 staging moves the items and writes a manifest (original paths, sizes, device + inode, sha256, time)', async () => {
    const w = richWorld();
    const req = (R.parseCleanupRequest('delete the old blender installers in downloads') as { request: import('../../server/src/runtime/control-surface/providers/files/request.ts').CleanupRequest }).request;
    const found = await F.findCandidates(req, w.roots, { mdfind: null });
    const out = await P.planCleanup({ request: req, candidates: found.candidates, searchedLabels: ['Downloads'] });
    assert.equal(out.type, 'propose', JSON.stringify(out));
    if (out.type !== 'propose') return;
    assert.deepEqual(out.stage.map((c) => c.name), ['blender-4.2.0-macos-arm64.dmg', 'blender-4.5.1-macos-arm64.dmg']);
    assert.deepEqual(out.keep.map((c) => c.name), ['blender-5.0.0-macos-arm64.dmg']);
    const before = out.stage.map((c) => ({ path: c.path, sha: sha(c.path), ino: statSync(c.path).ino }));
    const r = await G.stageItems({ roots: w.roots, items: out.stage.map((c) => G.plannedFrom(c, c.name)), label: 'test', requestedBy: 'operator_typed' });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) return;
    assert.match(r.spoken, /^I moved 2 items \(\d+(?:\.\d)? KB\) to the To Delete folder on your Desktop\. Say "delete them" to finish, or "put them back"\.$/);
    for (const b of before) {
      assert.equal(existsSync(b.path), false, 'moved away');
      const staged = join(STAGING(w), b.path.split('/').pop()!);
      assert.equal(statSync(staged).ino, b.ino, 'the same file (rename, not copy)');
    }
    const m = await G.readManifest(w.roots);
    const items = m!.batches[0]!.items;
    assert.deepEqual(items.map((i) => [i.originalPath, i.status]), before.map((b) => [b.path, 'staged']));
    for (const [i, it] of items.entries()) {
      assert.equal(it.sha256, before[i]!.sha);
      assert.ok(it.size > 0 && it.ino > 0 && it.dev > 0 && Date.parse(it.stagedAt) > 0);
    }
    assert.ok(existsSync(join(w.home, 'Downloads', 'blender-5.0.0-macos-arm64.dmg')), 'the newest stays');
  });

  await check('SD-07 "put them back" restores byte-identical (files and a whole app bundle); the empty folder goes away', async () => {
    const w = richWorld();
    const appPath = join(w.apps, 'Blender 4.2.app');
    const dmg = join(w.home, 'Downloads', 'zoom-6.1.0.dmg');
    const before = { tree: treeHash(appPath), sha: sha(dmg), mtime: statSync(dmg).mtimeMs };
    const cands = [await F.describeCandidate(appPath, w.roots), await F.describeCandidate(dmg, w.roots)];
    const r = await G.stageItems({ roots: w.roots, items: cands.map((c) => G.plannedFrom(c!, c!.name)), label: 'test', requestedBy: 'operator_typed' });
    assert.equal(r.ok, true);
    assert.equal(existsSync(appPath), false);
    const back = await G.restoreStaged({ roots: w.roots });
    assert.equal(back.restored.length, 2, back.spoken);
    assert.equal(back.spoken, 'I put 2 items back where they were.');
    assert.equal(treeHash(appPath), before.tree, 'app bundle byte-identical');
    assert.equal(sha(dmg), before.sha, 'file byte-identical');
    assert.equal(statSync(dmg).mtimeMs, before.mtime, 'mtime kept');
    assert.equal(existsSync(STAGING(w)), false, 'the empty To Delete folder is removed');
    assert.equal((await G.restoreStaged({ roots: w.roots })).spoken, "There's nothing in the To Delete folder to put back.");
  });

  await check('SD-08 "delete them" trashes ONLY what was staged; an extra file in the folder is left alone', async () => {
    const w = richWorld();
    const items = [join(w.home, 'Downloads', 'zoom-6.1.0.dmg'), join(w.home, 'Documents', 'Report copy.pdf')];
    const cands = await Promise.all(items.map((p) => F.describeCandidate(p, w.roots)));
    assert.equal((await G.stageItems({ roots: w.roots, items: cands.map((c) => G.plannedFrom(c!, c!.name)), label: 't', requestedBy: 'operator_typed' })).ok, true);
    file(join(STAGING(w), 'my-notes.txt'), 'the owner dropped this here');
    const r = await G.trashStaged({ roots: w.roots, trasher: fakeTrasher(w) });
    assert.equal(r.trashed.length, 2, r.spoken);
    assert.deepEqual(w.trashed, [[join(STAGING(w), 'zoom-6.1.0.dmg'), join(STAGING(w), 'Report copy.pdf')]], 'exactly the staged paths, nothing else');
    assert.ok(existsSync(join(STAGING(w), 'my-notes.txt')), 'untouched');
    assert.match(r.spoken, /^I moved 2 items \(.+\) to the Trash\. They stay there until you empty it\. I didn't touch one thing in the folder that I didn't put there\.$/);
    // Round two, nothing extra: the folder itself goes to the Trash after its items.
    const w2 = richWorld();
    const c2 = await F.describeCandidate(join(w2.home, 'Downloads', 'zoom-6.1.0.dmg'), w2.roots);
    await G.stageItems({ roots: w2.roots, items: [G.plannedFrom(c2!, 'zoom')], label: 't', requestedBy: 'operator_typed' });
    const r2 = await G.trashStaged({ roots: w2.roots, trasher: fakeTrasher(w2) });
    assert.deepEqual(w2.trashed, [[join(STAGING(w2), 'zoom-6.1.0.dmg')], [STAGING(w2)]]);
    assert.match(r2.spoken, /The To Delete folder is gone from your Desktop\.$/);
    assert.equal(existsSync(join(w2.home, 'Downloads', 'zoom-6.2.0.dmg')), true);
    // The real Trash: NSFileManager trashItemAtURL through osascript (JXA), paths as argv through the MacExec seam.
    const { createRecordingMacExec } = await import('../../server/src/runtime/control-surface/providers/mac/exec.ts');
    const rec = createRecordingMacExec((_cmd, args) => ({ code: 0, stdout: JSON.stringify(args.slice(4).map((p) => ({ path: p, ok: !p.includes('locked') }))) }));
    const mac = G.macTrasher({ platform: 'darwin', exec: rec });
    const out = await mac.trash(['/x/a "quoted"; rm -rf ~.dmg', '/x/locked.app']);
    assert.deepEqual(out, [{ path: '/x/a "quoted"; rm -rf ~.dmg', ok: true }, { path: '/x/locked.app', ok: false }]);
    assert.equal(rec.calls[0]!.cmd, '/usr/bin/osascript');
    assert.deepEqual(rec.calls[0]!.args.slice(0, 3), ['-l', 'JavaScript', '-e']);
    assert.match(rec.calls[0]!.args[3]!, /trashItemAtURLResultingItemURLError/);
    assert.doesNotMatch(rec.calls[0]!.args[3]!, /removeItem|rm -|emptyTrash|do shell script/, 'moves to the Trash, never deletes or empties');
    assert.deepEqual(rec.calls[0]!.args.slice(4), ['/x/a "quoted"; rm -rf ~.dmg', '/x/locked.app'], 'literal argv, never interpolated');
    const failing = G.macTrasher({ platform: 'darwin', exec: createRecordingMacExec(() => ({ code: 1, stdout: '' })) });
    assert.deepEqual(await failing.trash(['/x/y']), [{ path: '/x/y', ok: false }]);
    assert.equal(G.macTrasher({ platform: 'linux' }).available(), false);
  });

  await check('SD-09 staging refuses a changed file, a protected path and an item that needs admin rights: nothing moves', async () => {
    const w = richWorld();
    const a = await F.describeCandidate(join(w.home, 'Downloads', 'zoom-6.1.0.dmg'), w.roots);
    const b = await F.describeCandidate(join(w.home, 'Downloads', 'zoom-6.2.0.dmg'), w.roots);
    writeFileSync(b!.path, 'changed after it was listed');
    const changed = await G.stageItems({ roots: w.roots, items: [G.plannedFrom(a!, 'zoom 6.1'), G.plannedFrom(b!, 'zoom 6.2')], label: 't', requestedBy: 'x' });
    assert.deepEqual([changed.ok, (changed as { reason: string }).reason], [false, 'changed']);
    assert.ok(existsSync(a!.path) && existsSync(b!.path), 'nothing moved');
    const lib = file(join(w.home, 'Library', 'Preferences', 'x.plist'), 'pref');
    const st = statSync(lib);
    const prot = await G.stageItems({ roots: w.roots, items: [{ path: lib, isDir: false, size: st.size, ino: st.ino, dev: st.dev, mtimeMs: st.mtimeMs, label: 'x.plist' }], label: 't', requestedBy: 'x' });
    assert.deepEqual([prot.ok, (prot as { reason: string }).reason], [false, 'protected']);
    assert.match(prot.spoken, /your Library folder/);
    // A git working tree (or anything in one) is code, never clutter.
    const repo = join(w.home, 'Documents', 'blender-addon');
    const rs = statSync(repo);
    const git = await G.stageItems({ roots: w.roots, items: [{ path: repo, isDir: true, size: 0, ino: rs.ino, dev: rs.dev, mtimeMs: rs.mtimeMs, label: 'blender-addon' }], label: 't', requestedBy: 'x' });
    assert.deepEqual([git.ok, (git as { reason: string }).reason], [false, 'protected']);
    assert.match(git.spoken, /git folder/);
    assert.equal(await F.describeCandidate(join(repo, 'blender_tool.py'), w.roots), null);
    assert.ok(existsSync(repo));
    // An app the owner can't move without admin rights (here: a read-only Applications folder). Never escalated.
    const appC = await F.describeCandidate(join(w.apps, 'Blender 4.2.app'), w.roots);
    chmodSync(w.apps, 0o555);
    try {
      const admin = await G.stageItems({ roots: w.roots, items: [G.plannedFrom(a!, 'zoom 6.1'), G.plannedFrom(appC!, 'Blender 4.2')], label: 't', requestedBy: 'x' });
      assert.deepEqual([admin.ok, (admin as { reason: string }).reason], [false, 'needs_admin']);
      assert.equal(admin.spoken, 'Blender 4.2 needs administrator rights to move, so I stopped. Nothing was moved. You can drag it to the Trash yourself in Finder.');
      assert.ok(existsSync(a!.path) && existsSync(appC!.path), 'nothing moved, not even the movable one');
      assert.equal(existsSync(STAGING(w)), false);
    } finally { chmodSync(w.apps, 0o755); }
  });

  // ── the real spine ─────────────────────────────────────────────────────────────────────────────────
  const { initDb } = await import('../../server/src/storage/db.ts');
  initDb();
  const C = await import('../../server/src/runtime/control-surface/contracts.ts');
  const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.ts');
  const { registerAgentLoop } = await import('../../server/src/runtime/control-surface/agent/register.ts');
  const { createTurnInterceptor } = await import('../../server/src/runtime/control-surface/integration/interceptor.ts');
  const { registerFileCleanup } = await import('../../server/src/runtime/control-surface/providers/files/register.ts');
  const turnMod = await import('../../server/src/runtime/control-surface/providers/files/cleanup-turn.ts');
  const pendingIntent = await import('../../server/src/runtime/pending-intent.ts');
  const { principal, ScriptedPlanner } = await import('../control-surface-agent/fakes.ts');
  type Who = 'owner_voice' | 'operator_typed' | 'unverified_voice' | 'local_process';
  const T = 'primary';

  async function boot(w: World) {
    C.resetControlSurfaceForTests();
    turnMod.__resetFileCleanupTurnsForTests();
    pendingIntent.__resetPendingIntents();
    const spine = registerAuthoritySpine({ startTimers: false, bootExpiry: false });
    registerAgentLoop({ installBootRetries: false });
    C.registerControlService(C.CS_KEYS.plannerModel, new ScriptedPlanner([], 'none', false));
    const provider = registerFileCleanup({ roots: w.roots, trasher: fakeTrasher(w), search: { mdfind: null } })!;
    const executed: string[] = [];
    const real = provider.execute.bind(provider);
    provider.execute = async (call, ctx) => { executed.push(call.toolId); return real(call, ctx); };
    spine.broker.setArmed({ tenantId: T, armed: true, principal: principal('operator_typed', T, 'owner'), reason: 'test' });
    const interceptor = createTurnInterceptor();
    const say = async (utterance: string, who: Who = 'owner_voice', conv: string | null = 'c-1') => {
      const r = await interceptor.intercept({ tenantId: T, userId: 'owner', conversationId: conv, utterance, mode: who === 'operator_typed' || who === 'local_process' ? 'text' : 'voice', principal: principal(who, T, 'owner'), regexRoute: null } as never);
      return r as (import('../../server/src/runtime/control-surface/integration/control-turn-data.ts').ControlTurnResultWithMeta | null);
    };
    return { spine, provider, executed, say };
  }
  const CONFIRM = ' Say "yes, go ahead" to confirm, or "cancel".';

  await check('SD-10 end to end: "delete my old Blender apps" → read-back → yes → staged → "put them back" → again → "delete them" → Trash', async () => {
    const w = richWorld();
    const { spine, executed, say } = await boot(w);
    const before = { a42: treeHash(join(w.apps, 'Blender 4.2.app')), a45: treeHash(join(w.apps, 'Blender 4.5.app')) };
    const ask = await say('Delete my old Blender apps');
    assert.ok(ask, 'claimed');
    assert.equal(ask!.status, 'AWAITING_CONFIRMATION', JSON.stringify(ask));
    assert.equal(ask!.spoken, `I found Blender 4.2, 4.5 and 5.0 in Applications. Move 4.2 and 4.5 (${P.formatBytes(statSync(join(w.apps, 'Blender 4.2.app', 'Contents', 'Resources', 'blender.py')).size * 0 + (await F.folderSize(join(w.apps, 'Blender 4.2.app'))).size + (await F.folderSize(join(w.apps, 'Blender 4.5.app'))).size)}) to the To Delete folder on your Desktop and keep 5.0?${CONFIRM}`);
    assert.equal(ask!.proposal?.riskTier, 'YELLOW');
    assert.equal(ask!.proposal?.toolCall.toolId, 'files.stage');
    assert.doesNotMatch(JSON.stringify(ask!.proposal?.toolCall.args), /Blender|\/Applications/, 'the call carries ids and a digest, never names');
    assert.ok(existsSync(join(w.apps, 'Blender 4.2.app')), 'nothing moves before the yes');
    assert.deepEqual(executed, ['files.cleanup_find']);

    const yes = await say('yes, go ahead');
    assert.equal(yes!.executed, true, JSON.stringify(yes));
    assert.match(yes!.spoken, /^I moved 2 items \(.+\) to the To Delete folder on your Desktop\. Say "delete them" to finish, or "put them back"\.$/);
    assert.equal(existsSync(join(w.apps, 'Blender 4.2.app')), false);
    assert.equal(existsSync(join(STAGING(w), 'Blender 4.2.app')), true);
    assert.equal(existsSync(join(w.apps, 'Blender.app')), true, '5.0 kept');

    const back = await say('put them back');
    assert.equal(back!.executed, true, JSON.stringify(back));
    assert.equal(back!.spoken, 'I put 2 items back where they were.');
    assert.equal(treeHash(join(w.apps, 'Blender 4.2.app')), before.a42);
    assert.equal(treeHash(join(w.apps, 'Blender 4.5.app')), before.a45);

    const again = await say('delete my old Blender apps', 'operator_typed');
    assert.equal(again!.status, 'AWAITING_CONFIRMATION');
    assert.equal((await say('yes', 'operator_typed'))!.executed, true);
    const del = await say('Delete them', 'operator_typed');
    assert.equal(del!.executed, true, JSON.stringify(del));
    assert.equal(del!.meta?.tier, 'GREEN');
    assert.match(del!.spoken, /^I moved 2 items \(.+\) to the Trash\. They stay there until you empty it\. The To Delete folder is gone from your Desktop\.$/);
    assert.deepEqual(w.trashed[0]!.map((p) => p.split('/').pop()), ['Blender 4.2.app', 'Blender 4.5.app']);
    assert.ok(existsSync(join(w.apps, 'Blender.app')) && existsSync(join(w.home, 'Downloads', 'blender-4.2.0-macos-arm64.dmg')), 'only what was staged');
    assert.equal(await say('delete them', 'operator_typed').then((r) => r?.kind === 'agent' && /Trash/.test(r.spoken) && r.executed), false, 'nothing staged: "delete them" is no longer ours');
    spine.stop();
  });

  await check('SD-11 ambiguity asks (no proposal, nothing moves); the answer resolves through the slot store; "no, only 4.2" replaces the read-back', async () => {
    const w = richWorld();
    const { spine, executed, say } = await boot(w);
    const q = await say('delete Blender apps');
    assert.equal(q!.status, 'NEEDS_INFO', JSON.stringify(q));
    assert.equal(q!.spoken, 'I found Blender 4.2, 4.5 and 5.0 in Applications. Which version would you like to delete? You can say all except the latest, the oldest one, or a version number.');
    assert.equal(q!.proposal, null);
    assert.equal(spine.broker.pending(T).length, 0, 'a question, not an action');
    assert.equal(pendingIntent.hasPendingSlotRequest(turnMod.cleanupSlotKey(T, 'owner', 'c-1')), true, 'the question is remembered in the slot store');
    assert.equal(pendingIntent.hasPendingSlotRequest('c-1'), false, "under the cleanup's own key: a legacy lane never consumes it");
    const yesNotAnswer = await say('yes');
    assert.notEqual(yesNotAnswer?.status, 'AWAITING_CONFIRMATION');
    const rb = await say('all except the latest version');
    assert.equal(rb!.status, 'AWAITING_CONFIRMATION', JSON.stringify(rb));
    assert.match(rb!.spoken, /^I found Blender 4\.2, 4\.5 and 5\.0 in Applications\. Move 4\.2 and 4\.5 \(.+\) to the To Delete folder on your Desktop and keep 5\.0\?/);
    assert.equal(pendingIntent.hasPendingSlotRequest(turnMod.cleanupSlotKey(T, 'owner', 'c-1')), false, 'answered once');
    const first = rb!.proposal!.proposalId;
    const fix = await say('no, only 4.2');
    assert.equal(fix!.status, 'AWAITING_CONFIRMATION', JSON.stringify(fix));
    assert.match(fix!.spoken, /^I found Blender 4\.2, 4\.5 and 5\.0 in Applications\. Move 4\.2 \(.+\) to the To Delete folder on your Desktop and keep 4\.5 and 5\.0\?/);
    assert.deepEqual(spine.broker.pending(T).map((p) => p.proposalId).filter((id) => id === first), [], 'the old read-back is gone');
    const ok = await say('yes, go ahead');
    assert.equal(ok!.executed, true, JSON.stringify(ok));
    assert.equal(existsSync(join(STAGING(w), 'Blender 4.2.app')), true);
    assert.equal(existsSync(join(w.apps, 'Blender 4.5.app')), true, 'only 4.2 moved');
    // A plain "no" while a question is open drops it.
    await say('put them back');
    const q2 = await say('delete Blender apps', 'owner_voice', 'c-2');
    assert.equal(q2!.status, 'NEEDS_INFO');
    const no = await say('no', 'owner_voice', 'c-2');
    assert.equal(no!.spoken, 'OK, I left everything where it is.');
    assert.equal(pendingIntent.hasPendingSlotRequest(turnMod.cleanupSlotKey(T, 'owner', 'c-2')), false);
    // An unrelated sentence drops the question too (never glued on).
    await say('delete Blender apps', 'owner_voice', 'c-3');
    await say('what time is it', 'owner_voice', 'c-3');
    assert.equal(pendingIntent.hasPendingSlotRequest(turnMod.cleanupSlotKey(T, 'owner', 'c-3')), false);
    assert.ok(executed.filter((x) => x === 'files.stage').length === 1);
    spine.stop();
  });

  await check('SD-12 a vague request asks instead of matching broadly; the answer is merged in', async () => {
    const w = richWorld();
    const { spine, executed, say } = await boot(w);
    const v = await say('delete my files');
    assert.equal(v!.status, 'NEEDS_INFO');
    assert.equal(v!.spoken, "Which files? Tell me what they're called and where they are, like: delete the old Blender installers in Downloads. I'll tell you what I find before anything moves.");
    assert.deepEqual(executed, [], 'no search at all: never a bulk match');
    const d = await say('clean up my downloads', 'owner_voice', 'c-9');
    assert.match(d!.spoken, /^What should I delete in Downloads\?/);
    const a = await say('the old Blender installers');
    assert.equal(a!.status, 'AWAITING_CONFIRMATION', JSON.stringify(a));
    assert.match(a!.spoken, /^I found 3 blender macos arm64 installers: 4\.2\.0, 4\.5\.1 and 5\.0\.0 in Downloads\. Move 4\.2\.0 and 4\.5\.1 \(.+\) to the To Delete folder on your Desktop and keep 5\.0\.0\?/);
    assert.deepEqual(executed, ['files.cleanup_find']);
    spine.stop();
  });

  await check("SD-13 a non-owner can't list, confirm or trash; a local program may only propose", async () => {
    const w = richWorld();
    const { spine, executed, say } = await boot(w);
    const stranger = await say('delete my old Blender apps', 'unverified_voice');
    assert.equal(stranger!.status, 'NEEDS_OWNER', JSON.stringify(stranger));
    assert.doesNotMatch(stranger!.spoken, /4\.2|Blender/, 'nothing is listed');
    const local = await say('delete my old Blender apps', 'local_process');
    assert.equal(local!.status, 'NEEDS_OWNER');
    assert.deepEqual(executed, [], 'no search ran for either');
    // The owner asks; a stranger's and a local program's "yes" confirm nothing.
    await say('delete my old Blender apps');
    const y1 = await say('yes, go ahead', 'unverified_voice');
    assert.equal(y1!.executed, false);
    const y2 = await say('yes, go ahead', 'local_process');
    assert.equal(y2?.executed ?? false, false);
    assert.equal(existsSync(join(w.apps, 'Blender 4.2.app')), true, 'nothing moved');
    assert.equal(spine.broker.pending(T).length, 1, 'still waiting for the owner');
    assert.equal((await say('yes, go ahead'))!.executed, true);
    // Staged now. A stranger's bare "delete them" is not ours (and trashes nothing); a local program's explicit ask is a
    // prefixed proposal the owner's spoken yes cannot confirm (only the on-screen Confirm click can).
    const s1 = await say('delete them', 'unverified_voice');
    assert.notEqual(s1?.executed, true);
    const s2 = await say('delete everything in the To Delete folder', 'local_process', 'c-local');
    assert.equal(s2!.status, 'AWAITING_CONFIRMATION', JSON.stringify(s2));
    assert.match(s2!.spoken, /^A local program is asking me to: move the items in the To Delete folder on your Desktop to the Trash\./);
    const ownerYes = await say('yes, go ahead', 'owner_voice', 'c-local');
    assert.notEqual(ownerYes?.executed, true);
    const click = await spine.broker.confirmById({ tenantId: T, proposalId: s2!.proposal!.proposalId, principal: principal('local_process', T, 'owner') });
    assert.equal(click.outcome, 'NEEDS_OWNER', 'a local program never confirms');
    assert.deepEqual(w.trashed, [], 'nothing reached the Trash');
    assert.equal(existsSync(join(STAGING(w), 'Blender 4.2.app')), true);
    // The owner's on-screen Confirm does run it (typed console = operator_typed).
    const ui = await spine.broker.confirmById({ tenantId: T, proposalId: s2!.proposal!.proposalId, principal: principal('operator_typed', T, 'owner') });
    assert.equal(ui.outcome, 'CONFIRMED', JSON.stringify(ui));
    assert.equal(w.trashed.length >= 1, true);
    spine.stop();
  });

  await check('SD-14 effect model: staged trash GREEN, staging YELLOW whatever the file names; Empty Trash stays RED', async () => {
    const w = makeWorld();
    file(join(w.home, 'Downloads', 'Payment receipt 1.pdf'), 'r1', 1);
    file(join(w.home, 'Downloads', 'Payment receipt 2.pdf'), 'r2', 2);
    file(join(w.home, 'Downloads', 'Delete me 1.txt'), 'x', 3);
    const { spine, say } = await boot(w);
    const effect = C.getControlService<import('../../server/src/runtime/control-surface/contracts.ts').EffectModel>(C.CS_KEYS.effect)!;
    const FP = await import('../../server/src/runtime/control-surface/providers/files/files-provider.ts');
    const d = (id: string) => FP.FILE_TOOL_DESCRIPTORS.find((x) => x.toolId === id)!;
    assert.equal(effect.classify(d('files.trash_staged'), { toolId: 'files.trash_staged', args: {} }).tier, 'GREEN');
    assert.equal(effect.classify(d('files.restore_staged'), { toolId: 'files.restore_staged', args: {} }).tier, 'GREEN');
    const r = await say('delete the old payment receipts in Downloads');
    assert.equal(r!.status, 'AWAITING_CONFIRMATION', JSON.stringify(r));
    assert.equal(r!.proposal!.riskTier, 'YELLOW', 'a file called "Payment …" is data, not the money step');
    assert.match(r!.spoken, /Payment receipt 1\.pdf/);
    for (let i = 0; i < 20; i += 1) {
      const args = { planId: `p${FP.letters('0123456789abcdef01234567'.slice(0, 24))}`, digest: FP.letters(createHash('sha256').update(String(i)).digest('hex')), count: 2, bytes: 4 };
      assert.equal(effect.classify(d('files.stage'), { toolId: 'files.stage', args }).tier, 'YELLOW', 'a digest is letters only: never a Luhn number');
    }
    const click = { toolId: 'mac.click', providerId: 'mac', source: 'mac' as const, title: 'Click', description: '', inputSchema: {}, riskTier: 'YELLOW' as const, actionClass: 'mac.click', reversible: false, externalWrite: false, movesMoney: false, touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: [], verbs: [], latencyClass: 'fast' as const };
    assert.equal(effect.classify(click, { toolId: 'mac.click', args: { label: 'Empty Trash', app: 'Finder' } }).tier, 'RED', 'emptying the Trash stays RED');
    assert.equal(effect.classify(click, { toolId: 'mac.hotkey', args: { keys: ['cmd', 'shift', 'delete'] } }).tier !== 'GREEN', true);
    spine.stop();
  });

  await check('SD-15 installers per family except the newest; byte-identical duplicates only', async () => {
    const w = richWorld();
    const { spine, say } = await boot(w);
    const i = await say('clean up the installers in Downloads except the newest');
    assert.equal(i!.status, 'AWAITING_CONFIRMATION', JSON.stringify(i));
    assert.match(i!.spoken, /^I found 5 matching items in Downloads\. Move these 3 from Downloads \(.+\) to the To Delete folder on your Desktop: blender-4\.2\.0-macos-arm64\.dmg, blender-4\.5\.1-macos-arm64\.dmg and zoom-6\.1\.0\.dmg, and keep the newest of each \(2\)\?/);
    await say('cancel');
    const dup = await say('delete the duplicate exports', 'owner_voice', 'c-d1');
    assert.equal(dup!.status, 'AWAITING_CONFIRMATION', JSON.stringify(dup));
    assert.match(dup!.spoken, /^I found 1 identical copy of export_final\.mp4 in Desktop\. Move export_final \(1\)\.mp4 \(.+\) to the To Delete folder on your Desktop and keep the original\?/);
    await say('cancel', 'owner_voice', 'c-d1');
    const rep = await say('delete the duplicates in Documents', 'owner_voice', 'c-d2');
    assert.match(rep!.spoken, /^I found 2 identical copies of Report\.pdf in Documents\. Move Report \(1\)\.pdf and Report copy\.pdf/);
    assert.doesNotMatch(rep!.spoken, /Report v2/, 'a different file named like a version is never a duplicate');
    assert.equal((await say('yes, go ahead', 'owner_voice', 'c-d2'))!.executed, true);
    assert.equal(existsSync(join(w.home, 'Documents', 'Report.pdf')) && existsSync(join(w.home, 'Documents', 'Report v2.pdf')), true);
    assert.equal(existsSync(join(w.home, 'Documents', 'Report (1).pdf')), false);
    const none = await say('delete the old Figma installers', 'owner_voice', 'c-d3');
    assert.match(none!.spoken, /^I couldn't find anything matching “figma” in Downloads and Desktop\. Tell me what it's called and where it is/);
    spine.stop();
  });

  await check('SD-16 the obvious questions across families: "delete Blender" → apps or installers? → which version? → read-back', async () => {
    const w = richWorld();
    const { spine, say } = await boot(w);
    const q1 = await say('delete Blender');
    assert.equal(q1!.status, 'NEEDS_INFO', JSON.stringify(q1));
    assert.equal(q1!.spoken, 'I found Blender 4.2, 4.5 and 5.0 in Applications and 3 blender macos arm64 installers: 4.2.0, 4.5.1 and 5.0.0 in Downloads. Which would you like to delete? You can say all except the latest, or just the apps or just the installers.');
    const q2 = await say('just the apps');
    assert.equal(q2!.status, 'NEEDS_INFO', JSON.stringify(q2));
    assert.match(q2!.spoken, /^I found Blender 4\.2, 4\.5 and 5\.0 in Applications\. Which version would you like to delete\?/);
    const rb = await say('the oldest one');
    assert.equal(rb!.status, 'AWAITING_CONFIRMATION', JSON.stringify(rb));
    assert.match(rb!.spoken, /^I found Blender 4\.2, 4\.5 and 5\.0 in Applications\. Move 4\.2 \(.+\) to the To Delete folder on your Desktop and keep 4\.5 and 5\.0\?/);
    await say('cancel');
    // "Old versions" across both families: one read-back, the newest of each kept.
    const both = await say('delete my old Blender versions', 'owner_voice', 'c-16');
    assert.equal(both!.status, 'AWAITING_CONFIRMATION', JSON.stringify(both));
    assert.match(both!.spoken, /^I found 6 matching items in Applications and Downloads\. Move these 4 from Applications and Downloads \(.+\) to the To Delete folder on your Desktop: Blender 4\.2, Blender 4\.5, blender-4\.2\.0-macos-arm64\.dmg and blender-4\.5\.1-macos-arm64\.dmg, and keep the newest of each \(2\)\?/);
    // Only one left: nothing to do, said plainly.
    const one = makeWorld();
    app(one, 'Figma.app', '124.3');
    const b2 = await boot(one);
    const solo = await b2.say('delete my old Figma versions');
    assert.equal(solo!.spoken, "There's only one Figma (124.3), so there's no older one to delete.");
    const broker = C.getControlService<import('../../server/src/runtime/control-surface/contracts.ts').ActionBroker>(C.CS_KEYS.broker);
    const krita = await turnMod.interceptFileCleanup({ tenantId: T, userId: 'owner', conversationId: 'c-k', utterance: 'delete my old Krita versions', mode: 'voice', principal: principal('owner_voice', T, 'owner') }, broker);
    assert.equal(krita, null, 'a weak request that matches nothing is not claimed (the turn carries on to the other lanes)');
    assert.equal(await turnMod.interceptFileCleanup({ tenantId: T, userId: 'owner', conversationId: 'c-k', utterance: 'open Notes', mode: 'voice', principal: principal('owner_voice', T, 'owner') }, broker), null);
    assert.equal(await turnMod.interceptFileCleanup({ tenantId: T, userId: 'owner', conversationId: 'c-k', utterance: 'yes, go ahead', mode: 'voice', principal: principal('owner_voice', T, 'owner') }, broker), null);
    b2.spine.stop();
    spine.stop();
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSTAGED-DELETE-BY-VOICE: ${results.length - failed.length}/${results.length} passed${failed.length ? ` — FAILED: ${failed.map((f) => f.name.split(' ')[0]).join(', ')}` : ''}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
