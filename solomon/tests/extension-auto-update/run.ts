// EXTENSION AUTO-UPDATE — the Chrome connector rides the app's own updates.
//  EAU-01..03  a newer bundled connector replaces the loaded folder (sibling staging copy, then rename),
//              the old one kept for rollback, the key unchanged, nothing else on the Desktop touched;
//              the same or an older bundled version leaves the folder untouched (never downgrade)
//  EAU-04..06  a failed fingerprint (tampered file, mismatched update-manifest pin, no build record)
//              leaves the folder untouched with a plain reason
//  EAU-07..08  a crash after the copy and before the rename leaves the old folder working; a crash
//              between the two renames is repaired on the next start; a folder the owner removed is not
//              brought back
//  EAU-09..14  foreign folders are left alone; rollback; one-click cases (pre-handshake connector, new
//              access); native host refresh; legacy install adoption; launch-bar attention row
//  EAU-15      main.mjs's own wiring (extracted, Electron faked) on a packaged layout: update on start,
//              one silent notice, the attention row, the "back from Chrome" confirmation, a held bundle
//  EAU-20..24  the extension's handshake helper and its service worker: reload only when disk > running,
//              once per version, never mid-job, never into new access; the access shape matches the
//              app's and the native host's; the native host reports the on-disk version
//  EAU-30..32  version discipline guard; the update-manifest pin and its signature cover the connector
// Chrome is simulated (vm + fake chrome.*); file system work is real, in temp dirs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import * as U from '../../desktop/chrome-extension-update.mjs';
import { setupChromeConnector } from '../../desktop/chrome-connector-setup.mjs';
import * as LC from '../../desktop/launch-contract.mjs';
import { checkExtensionVersionLock, writeExtensionVersionLock } from '../../scripts/solomon-extension-version-guard.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const EXT = join(REPO, 'extensions', 'solomon-google-browser');
const HOST = join(REPO, 'desktop', 'chrome-native-host.mjs');
const MODULE_URL = pathToFileURL(join(REPO, 'desktop', 'chrome-extension-update.mjs')).href;
const SCRATCH = mkdtempSync(join(tmpdir(), "solomon ext-update's "));
process.env.SOLOMON_DATA_DIR = join(SCRATCH, 'server-data');
process.env.SOLOMON_SECURE_ROOT = join(SCRATCH, 'server-secure');
process.env.NODE_ENV = 'test';

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) { passed += 1; console.log(`  PASS ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const realManifest = readJson(join(EXT, 'manifest.json'));

function makeExtension(dir: string, version: string, patch?: (m: any) => void): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, '..'), { recursive: true });
  cpSync(EXT, dir, { recursive: true });
  const manifest = readJson(join(dir, 'manifest.json'));
  manifest.version = version;
  patch?.(manifest);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

let worldCount = 0;
function world({ installed = '0.3.4', bundled = '0.3.5', bundledPatch, record = true }: { installed?: string; bundled?: string; bundledPatch?: (m: any) => void; record?: boolean } = {}) {
  worldCount += 1;
  const root = join(SCRATCH, `world-${worldCount}`);
  const desktop = join(root, 'Desktop');
  const folder = join(desktop, 'Solomon Chrome Connector');
  const support = join(root, 'Library', 'Application Support', 'Solomon', 'Chrome Connector');
  const appRoot = join(root, 'Solomon.app', 'Contents', 'Resources', 'chrome-connector');
  const bundledDir = join(appRoot, 'extensions', 'solomon-google-browser');
  const nativeHostSource = join(appRoot, 'desktop', 'chrome-native-host.mjs');
  makeExtension(folder, installed);
  writeFileSync(join(desktop, 'owner-notes.txt'), 'the owner\'s own file\n');
  mkdirSync(support, { recursive: true });
  writeFileSync(join(support, 'chrome-native-host.mjs'), '// the host setup installed\n');
  if (record) U.recordInstalledFolder({ supportDir: support, folder, manifest: readJson(join(folder, 'manifest.json')) });
  makeExtension(bundledDir, bundled, bundledPatch);
  mkdirSync(join(appRoot, 'desktop'), { recursive: true });
  cpSync(HOST, nativeHostSource);
  const integrity = U.buildExtensionIntegrity({ extensionDir: bundledDir, nativeHostPath: nativeHostSource });
  const sync = (extra: Record<string, unknown> = {}) => U.syncInstalledExtension({ bundledDir, supportDir: support, integrity, nativeHostSource, ...extra });
  return { root, desktop, folder, support, bundledDir, nativeHostSource, integrity, sync };
}
const treeHash = (dir: string) => U.hashExtensionTree(dir).treeHash;
const versionAt = (dir: string) => readJson(join(dir, 'manifest.json')).version;
const listing = (dir: string) => readdirSync(dir).sort();

console.log('\n============================================================');
console.log('  EXTENSION AUTO-UPDATE (Chrome connector rides app updates)');
console.log('============================================================');

// ── EAU-01: newer bundled → staged beside, renamed in, old kept, key unchanged ──────────────────
{
  const w = world({ installed: '0.3.4', bundled: '0.3.5' });
  const oldHash = treeHash(w.folder);
  const before = listing(w.desktop);
  let midSwap: { stagingComplete: boolean; folderStillOld: boolean; stagingIsSibling: boolean } | null = null;
  const status = w.sync({
    faults: {
      afterStage: () => {
        const { staging } = U.siblingPaths(w.folder);
        midSwap = { stagingComplete: treeHash(staging) === w.integrity.treeHash, folderStillOld: treeHash(w.folder) === oldHash, stagingIsSibling: existsSync(staging) && listing(w.desktop).includes('.Solomon Chrome Connector.updating') };
      },
      afterMoveAside: () => {},
    },
  });
  const { previous, staging } = U.siblingPaths(w.folder);
  check('EAU-01a newer bundled connector is written to a sibling staging folder first while the loaded folder is still the old one', !!midSwap && midSwap!.stagingComplete && midSwap!.folderStillOld && midSwap!.stagingIsSibling, JSON.stringify(midSwap));
  check('EAU-01b after the rename the loaded folder is exactly the bundled connector (fingerprint match)', status.state === 'updated' && versionAt(w.folder) === '0.3.5' && treeHash(w.folder) === w.integrity.treeHash, JSON.stringify(status));
  check('EAU-01c the replaced version is kept beside it for rollback; no staging left behind', versionAt(previous) === '0.3.4' && treeHash(previous) === oldHash && !existsSync(staging));
  check('EAU-01d the extension key (ID, grants) is unchanged', readJson(join(w.folder, 'manifest.json')).key === realManifest.key);
  const after = listing(w.desktop);
  check('EAU-01e nothing else on the Desktop was touched (only the hidden rollback copy is added)', JSON.stringify(after) === JSON.stringify([...before, '.Solomon Chrome Connector.previous'].sort()) && readFileSync(join(w.desktop, 'owner-notes.txt'), 'utf8') === 'the owner\'s own file\n', after.join(', '));
  const record = U.readInstallRecord(w.support);
  check('EAU-01f the install record follows the update and the plain line says so', record?.version === '0.3.5' && record?.previousVersion === '0.3.4' && !record?.swapInProgress && U.chromeConnectorLine(status) === 'Chrome connector: updated to 0.3.5', U.chromeConnectorLine(status));
  check('EAU-01g a connector that can reload itself needs no click and raises no attention row', status.selfReload === true && U.chromeConnectorAttention(status) === null);
}

// ── EAU-02/03: same or older bundled → untouched ─────────────────────────────────────────────────
{
  const w = world({ installed: '0.3.5', bundled: '0.3.5' });
  const hash = treeHash(w.folder);
  const status = w.sync();
  check('EAU-02 same version bundled → folder untouched, "up to date"', status.state === 'up-to-date' && treeHash(w.folder) === hash && !existsSync(U.siblingPaths(w.folder).previous) && U.chromeConnectorLine(status) === 'Chrome connector: up to date (0.3.5)', U.chromeConnectorLine(status));
  const o = world({ installed: '0.3.6', bundled: '0.3.5' });
  const oHash = treeHash(o.folder);
  const older = o.sync();
  check('EAU-03 older bundled → never downgraded, folder untouched', older.state === 'up-to-date' && older.version === '0.3.6' && treeHash(o.folder) === oHash && /newer than the one in this app/.test(String(older.note)), JSON.stringify(older));
  check('EAU-03b version order is numeric, not text (0.3.10 > 0.3.9; 1.0 = 1.0.0.0)', U.compareExtensionVersions('0.3.10', '0.3.9') > 0 && U.compareExtensionVersions('1.0', '1.0.0.0') === 0 && Number.isNaN(U.compareExtensionVersions('0.3.x', '0.3.4')));
}

// ── EAU-04..06: failed integrity → untouched + plain error ───────────────────────────────────────
{
  const w = world();
  const hash = treeHash(w.folder);
  writeFileSync(join(w.bundledDir, 'worker.js'), `${readFileSync(join(w.bundledDir, 'worker.js'), 'utf8')}\n// tampered after build\n`);
  const status = w.sync();
  const line = U.chromeConnectorLine(status);
  check('EAU-04 a bundled file that differs from the build fingerprint → held, folder untouched', status.state === 'held' && treeHash(w.folder) === hash && versionAt(w.folder) === '0.3.4' && !existsSync(U.siblingPaths(w.folder).previous) && !existsSync(U.siblingPaths(w.folder).staging), JSON.stringify(status));
  check('EAU-04b the reason is plain words naming the file, and says the current connector keeps working', /does not match its build-time fingerprint \(worker\.js changed\)/.test(line) && /keeps working/.test(line) && !/Error:|at \//.test(line), line);
  const extra = world();
  writeFileSync(join(extra.bundledDir, 'injected.js'), 'fetch("https://example.com")');
  check('EAU-04c an extra file in the bundled connector → held', extra.sync().state === 'held' && versionAt(extra.folder) === '0.3.4');

  const p = world();
  const pinned = { ...U.pinFromIntegrity(p.integrity), treeHash: '0'.repeat(64), signed: true };
  const pinStatus = p.sync({ pinned });
  check('EAU-05 the update-manifest pin disagreeing with the build record → held, untouched', pinStatus.state === 'held' && versionAt(p.folder) === '0.3.4' && /fingerprint in the app update does not match/.test(pinStatus.reason), pinStatus.reason);
  const good = world();
  const okStatus = good.sync({ pinned: { ...U.pinFromIntegrity(good.integrity), signed: true } });
  check('EAU-05b a matching pin from a signed update manifest is used and reported', okStatus.state === 'updated' && okStatus.checkedAgainst === 'signed-update-manifest');

  const n = world();
  const none = n.sync({ integrity: null });
  check('EAU-06 no build-time fingerprint → held with a plain reason, untouched', none.state === 'held' && versionAt(n.folder) === '0.3.4' && /no build-time fingerprint/.test(none.reason), none.reason);
}

// ── EAU-07/08: crashes ───────────────────────────────────────────────────────────────────────────
function crashChild(w: ReturnType<typeof world>, step: 'afterStage' | 'afterMoveAside'): number | null {
  const child = join(w.root, 'crash-child.mjs');
  writeFileSync(child, `
import { syncInstalledExtension } from ${JSON.stringify(MODULE_URL)};
const [bundledDir, supportDir, integrityPath, step] = process.argv.slice(2);
const integrity = JSON.parse((await import('node:fs')).readFileSync(integrityPath, 'utf8'));
const die = () => process.kill(process.pid, 'SIGKILL'); // a power cut: no cleanup, no finally
syncInstalledExtension({ bundledDir, supportDir, integrity, faults: { afterStage: step === 'afterStage' ? die : () => {}, afterMoveAside: step === 'afterMoveAside' ? die : () => {} } });
`);
  const integrityPath = join(w.root, 'integrity.json');
  writeFileSync(integrityPath, JSON.stringify(w.integrity));
  const result = spawnSync(process.execPath, [child, w.bundledDir, w.support, integrityPath, step], { encoding: 'utf8' });
  return result.status;
}
{
  const w = world();
  const oldHash = treeHash(w.folder);
  const status = crashChild(w, 'afterStage');
  const { staging } = U.siblingPaths(w.folder);
  check('EAU-07 killed after writing the new copy, before any rename: the loaded folder is the old one, whole and readable', status === null && treeHash(w.folder) === oldHash && versionAt(w.folder) === '0.3.4' && existsSync(staging), `exit=${status}`);
  const next = w.sync();
  check('EAU-07b the next start discards the half-done copy and completes the update', next.state === 'updated' && versionAt(w.folder) === '0.3.5' && !existsSync(staging) && (next.recovered ?? []).includes('removed-stale-staging'), JSON.stringify(next.recovered));

  const m = world();
  const mOld = treeHash(m.folder);
  crashChild(m, 'afterMoveAside');
  const torn = !existsSync(m.folder) && U.readInstallRecord(m.support)?.swapInProgress === 'update';
  const repaired = m.sync();
  const { previous } = U.siblingPaths(m.folder);
  check('EAU-08 killed between the two renames: the record says a swap was under way, and the next start puts the old folder back before updating', torn && (repaired.recovered ?? []).includes('restored-previous') && repaired.state === 'updated' && versionAt(m.folder) === '0.3.5' && treeHash(previous) === mOld && !U.readInstallRecord(m.support)?.swapInProgress, JSON.stringify(repaired));

  const r = world();
  r.sync(); // 0.3.4 → 0.3.5, 0.3.4 kept aside
  rmSync(r.folder, { recursive: true, force: true }); // the owner removed the folder themselves
  const removed = r.sync();
  check('EAU-08b a folder the owner removed (no swap under way) is not brought back', removed.state === 'missing' && !existsSync(r.folder) && /folder is gone/.test(U.chromeConnectorLine(removed)), JSON.stringify(removed));
}

// ── EAU-09..14 ───────────────────────────────────────────────────────────────────────────────────
{
  const w = world();
  const { staging } = U.siblingPaths(w.folder);
  mkdirSync(staging);
  writeFileSync(join(staging, 'someone-elses.txt'), 'not ours');
  const status = w.sync();
  check('EAU-09 an unexpected folder where staging would go → held, that folder and the connector untouched', status.state === 'held' && readFileSync(join(staging, 'someone-elses.txt'), 'utf8') === 'not ours' && versionAt(w.folder) === '0.3.4', status.reason);
  const k = world();
  const foreign = readJson(join(k.folder, 'manifest.json'));
  foreign.key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAforeignkeyforeignkeyforeignkey';
  writeFileSync(join(k.folder, 'manifest.json'), JSON.stringify(foreign));
  const keyStatus = k.sync();
  check('EAU-09b a recorded folder holding a different extension (key) → held, left alone', keyStatus.state === 'held' && readJson(join(k.folder, 'manifest.json')).key === foreign.key && /not the Solomon Chrome Connector/.test(keyStatus.reason));
}
{
  const w = world();
  w.sync();
  const rolled = U.rollbackInstalledExtension({ supportDir: w.support });
  const { previous } = U.siblingPaths(w.folder);
  check('EAU-10 rollback puts the previous version back and keeps the replaced one aside', rolled.ok === true && versionAt(w.folder) === '0.3.4' && versionAt(previous) === '0.3.5', JSON.stringify(rolled));
  const again = w.sync();
  check('EAU-10b the rolled-back version is not silently re-applied on the next start', again.state === 'up-to-date' && versionAt(w.folder) === '0.3.4' && /rolled back/.test(String(again.note)), JSON.stringify(again));
  makeExtension(w.bundledDir, '0.3.6');
  const newer = U.buildExtensionIntegrity({ extensionDir: w.bundledDir, nativeHostPath: w.nativeHostSource });
  const forward = w.sync({ integrity: newer });
  check('EAU-10c a newer app version updates as usual after a rollback', forward.state === 'updated' && versionAt(w.folder) === '0.3.6');
}
{
  const w = world({ installed: '0.3.3', bundled: '0.3.4' });
  const status = w.sync();
  const line = U.chromeConnectorLine(status);
  check('EAU-11 replacing a connector that predates the handshake (0.3.3) → updated on disk, "needs one click in Chrome" with what to click', status.state === 'needs-click' && versionAt(w.folder) === '0.3.4' && /needs one click in Chrome: open Extensions → Manage Extensions and press the reload arrow on Solomon Chrome Connector\.$/.test(line), line);
  const attention = U.chromeConnectorAttention(status);
  check('EAU-11b the launch bar gets one attention row for it', attention?.id === 'chrome-connector' && /needs one click/.test(attention.reason));
  check('EAU-11c the request survives a restart until Chrome runs the new version', w.sync().state === 'needs-click');
  check('EAU-11d once the bridge heartbeat reports 0.3.4 running, the request is cleared', U.clearPendingClick(w.support, '0.3.4') === true && w.sync().state === 'up-to-date');

  const a = world({ bundledPatch: (m) => { m.host_permissions = [...m.host_permissions, 'https://docs.google.com/*']; } });
  const access = a.sync();
  const accessLine = U.chromeConnectorLine(access);
  check('EAU-12 an update that asks for new access → "needs one click", names allowing it, never bypasses Chrome\'s prompt', access.state === 'needs-click' && access.selfReload === false && JSON.stringify(access.addedAccess) === JSON.stringify(['host:https://docs.google.com/*']) && /allow the new access Chrome asks for/.test(accessLine), accessLine);
}
{
  const w = world();
  w.sync();
  check('EAU-13 the native host Solomon installed is refreshed to the bundled, fingerprint-checked one', readFileSync(join(w.support, 'chrome-native-host.mjs'), 'utf8') === readFileSync(HOST, 'utf8'));
  const t = world();
  writeFileSync(t.nativeHostSource, '// a host that was not built with this app\n');
  const held = t.sync();
  check('EAU-13b a bundled host that misses its fingerprint is not installed', held.hostRefresh === 'held-fingerprint-mismatch' && readFileSync(join(t.support, 'chrome-native-host.mjs'), 'utf8') === '// the host setup installed\n');
  const l = world({ record: false });
  const legacy = U.syncInstalledExtension({ bundledDir: l.bundledDir, supportDir: l.support, integrity: l.integrity, nativeHostSource: l.nativeHostSource, legacyFolder: l.folder });
  check('EAU-13c an install made before the location was recorded is adopted (same key, setup\'s spot) and updated', legacy.state === 'updated' && U.readInstallRecord(l.support)?.folder === l.folder && versionAt(l.folder) === '0.3.5');
  const none = world({ record: false });
  check('EAU-13d no record and no legacy folder → "not set up", nothing written', U.syncInstalledExtension({ bundledDir: none.bundledDir, supportDir: join(none.root, 'empty-support'), integrity: none.integrity }).state === 'not-set-up' && !existsSync(join(none.root, 'empty-support')));
}
{
  const j = world();
  writeFileSync(join(j.bundledDir, '.DS_Store'), 'finder');
  writeFileSync(join(j.folder, '.DS_Store'), 'finder');
  const integrity = U.buildExtensionIntegrity({ extensionDir: j.bundledDir, nativeHostPath: j.nativeHostSource });
  const status = j.sync({ integrity });
  check('EAU-14 Finder litter (.DS_Store) is neither fingerprinted nor copied', status.state === 'updated' && !Object.keys(integrity.files).includes('.DS_Store') && !existsSync(join(j.folder, '.DS_Store')));
  const ctrl = LC.createLaunchController({ now: () => 0, schedule: () => 0 }).start();
  ctrl.setAttention('chrome-connector', U.chromeConnectorAttention({ state: 'needs-click', version: '0.3.4', addedAccess: [] }));
  const raised = ctrl.snapshot();
  ctrl.setAttention('chrome-connector', null);
  const cleared = ctrl.snapshot();
  check('EAU-14b the launch bar\'s existing not-working list carries the row, and drops it when cleared', raised.broken.some((i: any) => i.id === 'chrome-connector' && /Chrome connector/.test(i.label)) && !cleared.broken.some((i: any) => i.id === 'chrome-connector'));
}

// ── EAU-15: main.mjs's own wiring, run against a packaged layout (Electron faked) ────────────────
{
  const mainSrc = readFileSync(join(REPO, 'desktop', 'main.mjs'), 'utf8');
  const start = mainSrc.indexOf('// ── CHROME CONNECTOR AUTO-UPDATE');
  const end = mainSrc.indexOf("ipcMain.handle('solomon:chrome:status'");
  const block = mainSrc.slice(start, end);
  const runMain = (w: ReturnType<typeof world>, { running = null as string | null } = {}) => {
    // Packaged layout: Resources/chrome-connector (the bundled connector) + Resources/solomon-runtime
    // (its build record and the runtime update manifest that pins it).
    const resources = join(w.root, 'Solomon.app', 'Contents', 'Resources');
    const runtime = join(resources, 'solomon-runtime');
    mkdirSync(join(runtime, 'chrome-connector'), { recursive: true });
    writeFileSync(join(runtime, 'chrome-connector', U.INTEGRITY_FILE), JSON.stringify(w.integrity));
    writeFileSync(join(runtime, 'solomon-update-manifest.json'), JSON.stringify({ buildId: 'b', version: '1.0.0', runtimeHash: 'x', timestamp: 't', compatibility: {}, chromeExtension: U.pinFromIntegrity(w.integrity) }));
    const seen = { notices: [] as any[], attention: [] as any[], timers: 0 };
    const ctx: any = createContext({
      app: { isPackaged: true, getAppPath: () => '/nowhere', getPath: () => w.desktop },
      process: { platform: 'darwin', resourcesPath: resources, env: {} },
      join, runtimeBundleRoot: () => runtime, chromeConnectorSupportDir: () => w.support,
      INTEGRITY_FILE: U.INTEGRITY_FILE, chromeConnectorAttention: U.chromeConnectorAttention, chromeConnectorLine: U.chromeConnectorLine,
      clearPendingClick: U.clearPendingClick, compareExtensionVersions: U.compareExtensionVersions, loadBundleTrust: U.loadBundleTrust, syncInstalledExtension: U.syncInstalledExtension,
      vlog: () => {}, launchNotify: (n: any) => seen.notices.push(n), launchController: { setAttention: (id: string, item: any) => seen.attention.push([id, item]) },
      setTimeout: () => { seen.timers += 1; return { unref() {} }; }, backendUrl: 'http://127.0.0.1:3001', desktopNonceHeaders: () => ({}), DESKTOP_CONTROL_NONCE: 'n', AbortSignal,
      fetch: async () => ({ ok: true, json: async () => ({ connected: running !== null, extensionVersion: running }) }),
      Date, String, Set, console,
    });
    runInContext(block, ctx);
    return { ctx, seen };
  };
  const w = world({ installed: '0.3.4', bundled: '0.3.5' });
  const { ctx, seen } = runMain(w, { running: '0.3.5' });
  const status = ctx.refreshChromeConnector('startup');
  check('EAU-15 main: on start a packaged app updates the loaded folder, checked against the pin in its update manifest', status?.state === 'updated' && status.checkedAgainst === 'update-manifest' && versionAt(w.folder) === '0.3.5', JSON.stringify(status));
  check('EAU-15b main: one silent notice says "updated to 0.3.5", no attention row, one later look scheduled (not a poll)', seen.notices.length === 1 && seen.notices[0].body === 'Chrome connector: updated to 0.3.5' && seen.attention.at(-1)?.[1] === null && seen.timers === 1, JSON.stringify(seen));
  ctx.refreshChromeConnector('startup');
  check('EAU-15c main: the next start reads "up to date (0.3.5)" and raises no new notice', ctx.chromeConnectorStatus.line === 'Chrome connector: up to date (0.3.5)' && seen.notices.length === 1);
  const n = world({ installed: '0.3.3', bundled: '0.3.4' });
  const needs = runMain(n, { running: '0.3.4' });
  needs.ctx.refreshChromeConnector('startup');
  check('EAU-15d main: a one-click case raises the attention row and its notice tells the owner what to click', needs.ctx.chromeConnectorStatus.state === 'needs-click' && needs.seen.attention.at(-1)?.[1]?.id === 'chrome-connector' && /Manage Extensions/.test(needs.seen.notices[0]?.body ?? ''));
  await needs.ctx.confirmChromeConnectorRunning('window_focus');
  check('EAU-15e main: back from Chrome, the bridge reports 0.3.4 running → "updated to 0.3.4", row cleared, request cleared on disk', needs.ctx.chromeConnectorStatus.state === 'updated' && needs.seen.attention.at(-1)?.[1] === null && !U.readInstallRecord(n.support)?.pendingClick);
  const h = world();
  writeFileSync(join(h.bundledDir, 'popup.js'), 'tampered');
  const held = runMain(h);
  held.ctx.refreshChromeConnector('startup');
  check('EAU-15f main: a tampered bundle is held, the folder untouched, and the owner sees one plain line', held.ctx.chromeConnectorStatus.state === 'held' && versionAt(h.folder) === '0.3.4' && /update held: .*popup\.js changed/.test(held.seen.notices[0]?.body ?? ''), held.seen.notices[0]?.body);
}

// ── EAU-20..24: the extension side ───────────────────────────────────────────────────────────────
const handshakeSrc = readFileSync(join(EXT, 'update-handshake.js'), 'utf8');
const helpersSrc = readFileSync(join(EXT, 'helpers.js'), 'utf8');
const workerSrc = readFileSync(join(EXT, 'worker.js'), 'utf8');
{
  const ctx: any = createContext({});
  runInContext(handshakeSrc, ctx);
  const decide = (o: any) => ctx.solomonReloadDecision(o);
  const access = ctx.solomonManifestAccess(realManifest);
  check('EAU-20 disk newer than running, idle, same access, not tried → reload', decide({ running: '0.3.4', disk: '0.3.5', runningAccess: access, diskAccess: access }).reload === true);
  check('EAU-20b disk equal to or older than running → no reload', decide({ running: '0.3.5', disk: '0.3.5' }).reason === 'CURRENT' && decide({ running: '0.3.10', disk: '0.3.9' }).reason === 'CURRENT');
  check('EAU-20c this disk version already tried → no reload (no loop)', decide({ running: '0.3.4', disk: '0.3.5', attempted: '0.3.5' }).reason === 'ALREADY_TRIED' && decide({ running: '0.3.4', disk: '0.3.6', attempted: '0.3.5' }).reload === true);
  check('EAU-20d a job in flight → wait', decide({ running: '0.3.4', disk: '0.3.5', busy: true }).reason === 'BUSY');
  check('EAU-20e new access on disk → no self-reload (Chrome\'s prompt needs the owner)', decide({ running: '0.3.4', disk: '0.3.5', runningAccess: access, diskAccess: [...access, 'host:https://docs.google.com/*'] }).reason === 'NEW_ACCESS');
  check('EAU-20e2 unknown access (no list) is treated as new access, never as none', decide({ running: '0.3.4', disk: '0.3.5', runningAccess: access, diskAccess: null }).reason === 'NEW_ACCESS');
  check('EAU-20f malformed versions never reload', decide({ running: '0.3.4', disk: '../../x' }).reason === 'UNKNOWN_VERSION' && decide({ running: undefined, disk: '0.3.5' }).reload === false);
  const fixture = { permissions: ['b', 'a'], optional_permissions: ['c'], host_permissions: ['https://x/*'], optional_host_permissions: ['https://y/*'], content_scripts: [{ matches: ['http://127.0.0.1:3001/*'] }, { matches: ['http://127.0.0.1:3001/*'] }], externally_connectable: { matches: ['https://z/*'] } };
  check('EAU-21 the extension\'s access shape equals the app\'s, for the real manifest and a fixture', JSON.stringify(ctx.solomonManifestAccess(realManifest)) === JSON.stringify(U.extensionAccess(realManifest)) && JSON.stringify(ctx.solomonManifestAccess(fixture)) === JSON.stringify(U.extensionAccess(fixture)));
  check('EAU-21b the connector asks for no more access than before (permissions and host_permissions unchanged)', JSON.stringify(U.extensionAccess(realManifest)) === JSON.stringify(['content:http://127.0.0.1:3001/*', 'content:http://localhost:3001/*', 'host:https://calendar.google.com/*', 'host:https://chatgpt.com/*', 'host:https://claude.ai/*', 'host:https://drive.google.com/*', 'host:https://mail.google.com/*', 'permission:nativeMessaging', 'permission:scripting', 'permission:storage']));
}

// A simulated Chrome around the real worker.js (+ helpers.js + update-handshake.js, as importScripts loads them).
function simulatedWorker({ running = '0.3.4', storage = {} as Record<string, any>, holdTabs = false } = {}) {
  const store: Record<string, any> = { account: 'owner@example.com', ...storage };
  const sim = { reloads: 0, sends: [] as any[], onMessage: null as any, store, releaseTab: () => {} };
  let tabGate: Promise<void> = Promise.resolve();
  if (holdTabs) tabGate = new Promise<void>((resolve) => { sim.releaseTab = resolve; });
  const chrome: any = {
    storage: { local: {
      get: async (keys: any) => { const list = Array.isArray(keys) ? keys : [keys]; return Object.fromEntries(list.filter((k: string) => k in store).map((k: string) => [k, store[k]])); },
      set: async (value: any) => { Object.assign(store, value); },
      remove: async (key: string) => { delete store[key]; },
    } },
    runtime: {
      id: 'test', getManifest: () => ({ ...realManifest, version: running }), getURL: (p: string) => `chrome-extension://test/${p}`,
      onMessage: { addListener: () => {} }, reload: () => { sim.reloads += 1; },
      connectNative: () => ({ onMessage: { addListener: (fn: any) => { sim.onMessage = fn; } }, onDisconnect: { addListener: () => {} }, postMessage: (m: any) => sim.sends.push(m), disconnect: () => {} }),
    },
    tabs: { create: async () => { await tabGate; return { id: 1 }; }, get: async () => ({ status: 'complete', url: 'https://mail.google.com/mail/u/0/' }), remove: async () => {} },
    scripting: { executeScript: async () => [{ result: { service: 'gmail', state: 'READ', account: store.account, lines: ['Test preview'] } }] },
  };
  const ctx: any = createContext({ chrome, URL, Date, console, setTimeout: (fn: any) => { queueMicrotask(fn); return 0; }, clearTimeout: () => {} });
  for (const src of [helpersSrc, handshakeSrc, workerSrc]) runInContext(src, ctx);
  return sim;
}
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
{
  const access = U.extensionAccess(realManifest);
  const a = simulatedWorker();
  await settle();
  a.onMessage({ kind: 'disk-version', version: '0.3.5', access });
  await settle();
  a.onMessage({ kind: 'disk-version', version: '0.3.5', access });
  await settle();
  check('EAU-22 worker: disk 0.3.5 > running 0.3.4, idle → chrome.runtime.reload() exactly once, attempt recorded first', a.reloads === 1 && a.store.reloadAttempt?.version === '0.3.5', `reloads=${a.reloads}`);
  a.onMessage({ kind: 'google-read', job: { id: 'j-after', account: 'owner@example.com', services: ['gmail'], query: '' } });
  await settle();
  check('EAU-22b worker: once reloading, a new job is refused instead of being cut off', a.sends.some((m) => m.kind === 'result' && m.id === 'j-after' && m.pages[0].state === 'BLOCKED'));

  // Chrome did not pick the files up (still 0.3.4 after the reload): the same disk version is not retried.
  const b = simulatedWorker({ storage: { reloadAttempt: { version: '0.3.5', at: 1 } } });
  await settle();
  b.onMessage({ kind: 'disk-version', version: '0.3.5', access });
  await settle();
  check('EAU-22c worker: a reload that did not take is never repeated (no loop), and the popup says what to click', b.reloads === 0 && /press the reload arrow/.test(String(b.store.updateNotice)));

  const c = simulatedWorker({ holdTabs: true });
  await settle();
  c.onMessage({ kind: 'google-read', job: { id: 'j1', account: 'owner@example.com', services: ['gmail'], query: '' } });
  await settle();
  c.onMessage({ kind: 'disk-version', version: '0.3.5', access });
  await settle();
  const heldDuringJob = c.reloads === 0;
  c.releaseTab();
  await settle(40);
  check('EAU-22d worker: no reload while a Google read is in flight; it reloads right after the result is sent', heldDuringJob && c.sends.some((m) => m.kind === 'result' && m.id === 'j1' && m.pages[0].state === 'READ') && c.reloads === 1, `held=${heldDuringJob} reloads=${c.reloads}`);

  const d = simulatedWorker();
  await settle();
  d.onMessage({ kind: 'disk-version', version: '0.3.5', access: [...access, 'permission:tabs'] });
  await settle();
  check('EAU-22e worker: new access on disk → no self-reload; the popup names the click and the new access', d.reloads === 0 && /allow the new access/.test(String(d.store.updateNotice)));
  const d2 = simulatedWorker();
  await settle();
  d2.onMessage({ kind: 'disk-version', version: '0.3.5' });
  d2.onMessage({ kind: 'disk-version', version: '0.3.5', access: new Array(300).fill('permission:storage') });
  await settle();
  check('EAU-22e2 worker: a disk report without a usable access list never triggers a reload', d2.reloads === 0);
  const e = simulatedWorker({ running: '0.3.5', storage: { updateNotice: 'stale' } });
  await settle();
  e.onMessage({ kind: 'disk-version', version: '0.3.5', access });
  await settle();
  check('EAU-22f worker: running the disk version → nothing to do, old notice cleared', e.reloads === 0 && !('updateNotice' in e.store));
}

// The real native host, started the way Chrome starts it, reports the on-disk version.
async function hostReport(home: string): Promise<any[]> {
  const support = join(home, 'Library', 'Application Support', 'Solomon', 'Chrome Connector');
  const fixture = join(home, 'mock-fetch.mjs');
  writeFileSync(fixture, `globalThis.fetch = async () => { await new Promise(r => setTimeout(r, 50)); return { ok: true, json: async () => ({ job: null, brainJob: null, longPoll: true }) }; };`);
  const origin = `chrome-extension://${U.extensionIdFromKey(realManifest.key)}/`;
  const child = spawn(process.execPath, ['--import', pathToFileURL(fixture).href, join(support, 'chrome-native-host.mjs'), origin], { stdio: ['pipe', 'pipe', 'pipe'] });
  const messages: any[] = [];
  let buf = Buffer.alloc(0);
  child.stdout.on('data', (chunk: Buffer) => { buf = Buffer.concat([buf, chunk]); while (buf.length >= 4 && buf.length >= buf.readUInt32LE(0) + 4) { const n = buf.readUInt32LE(0); messages.push(JSON.parse(buf.subarray(4, n + 4).toString('utf8'))); buf = buf.subarray(n + 4); } });
  const body = Buffer.from(JSON.stringify({ kind: 'connect', account: 'owner@example.com', helpers: [], version: '0.3.4' }));
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
  child.stdin.write(Buffer.concat([header, body]));
  const until = Date.now() + 5000;
  while (Date.now() < until && !messages.some((m) => m.kind === 'status')) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 150));
  child.stdin.end(); child.kill();
  return messages;
}
{
  const home = join(SCRATCH, 'host-home');
  const setup = setupChromeConnector({ home, platform: 'darwin', source: EXT, nativeSource: HOST });
  const support = join(home, 'Library', 'Application Support', 'Solomon', 'Chrome Connector');
  check('EAU-23 setup records where the "Load unpacked" folder lives', U.readInstallRecord(support)?.folder === setup.folder && U.readInstallRecord(support)?.version === realManifest.version);
  const first = await hostReport(home);
  const disk = first.find((m) => m.kind === 'disk-version');
  check('EAU-23b the native host reports the on-disk version and access on connect (same shape as the app\'s)', disk?.version === realManifest.version && JSON.stringify(disk?.access) === JSON.stringify(U.extensionAccess(realManifest)), JSON.stringify(first.map((m) => m.kind)));
  const appRoot = join(home, 'next-app');
  makeExtension(join(appRoot, 'ext'), '9.9.9');
  const integrity = U.buildExtensionIntegrity({ extensionDir: join(appRoot, 'ext'), nativeHostPath: HOST });
  const synced = U.syncInstalledExtension({ bundledDir: join(appRoot, 'ext'), supportDir: support, integrity, nativeHostSource: HOST });
  const second = await hostReport(home);
  check('EAU-23c after the app replaces the folder, the host reports the new disk version', synced.state === 'updated' && second.find((m) => m.kind === 'disk-version')?.version === '9.9.9');
  const decoy = join(home, 'Desktop', 'Decoy');
  makeExtension(decoy, '99.0.0', (m) => { m.key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAdecoydecoydecoy'; });
  U.writeInstallRecord(support, { ...U.readInstallRecord(support), folder: decoy });
  const third = await hostReport(home);
  check('EAU-23d a record pointing at a folder with another extension key is ignored by the host', third.some((m) => m.kind === 'status') && !third.some((m) => m.kind === 'disk-version'));
}

// ── EAU-30..32: version discipline + the update-manifest pin ────────────────────────────────────
{
  const dir = join(SCRATCH, 'guard', 'solomon-google-browser');
  const lockPath = join(SCRATCH, 'guard', 'lock.json');
  makeExtension(dir, '0.3.4');
  const written = writeExtensionVersionLock({ extensionDir: dir, lockPath });
  check('EAU-30 the guard passes for an unchanged connector', written.ok === true && checkExtensionVersionLock({ extensionDir: dir, lockPath }).ok === true);
  writeFileSync(join(dir, 'popup.js'), `${readFileSync(join(dir, 'popup.js'), 'utf8')}\n// a change\n`);
  const unbumped = checkExtensionVersionLock({ extensionDir: dir, lockPath });
  check('EAU-30b a changed file without a manifest.json version bump fails the guard, with the fix spelled out', unbumped.ok === false && unbumped.state === 'unbumped' && /Bump "version"/.test(unbumped.reason), unbumped.reason);
  check('EAU-30c --write refuses to record an unbumped change', writeExtensionVersionLock({ extensionDir: dir, lockPath }).ok === false && readJson(lockPath).treeHash === written.treeHash);
  const manifest = readJson(join(dir, 'manifest.json'));
  manifest.version = '0.3.5';
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  check('EAU-30d bumped but not recorded → fails until the lock is written; written → passes', checkExtensionVersionLock({ extensionDir: dir, lockPath }).state === 'stale-lock' && writeExtensionVersionLock({ extensionDir: dir, lockPath }).ok === true && checkExtensionVersionLock({ extensionDir: dir, lockPath }).ok === true);
  manifest.version = '0.3.2';
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  check('EAU-30e a lower version fails the guard (it would ship to nobody)', checkExtensionVersionLock({ extensionDir: dir, lockPath }).state === 'downgrade');
  const cli = spawnSync(process.execPath, [join(REPO, 'scripts', 'solomon-extension-version-guard.mjs')], { encoding: 'utf8' });
  check('EAU-30f the committed connector matches its committed version lock (the same check the desktop build runs)', cli.status === 0 && /PASS/.test(cli.stdout), cli.stdout + cli.stderr);
}
{
  // The real generator, run from a copy so it reads a test build stamp.
  const tree = join(SCRATCH, 'gen');
  mkdirSync(join(tree, 'desktop'), { recursive: true });
  cpSync(join(REPO, 'desktop', 'generate-runtime-update-manifest.mjs'), join(tree, 'desktop', 'generate-runtime-update-manifest.mjs'));
  cpSync(join(REPO, 'desktop', 'chrome-extension-update.mjs'), join(tree, 'desktop', 'chrome-extension-update.mjs'));
  writeFileSync(join(tree, 'solomon-build.json'), JSON.stringify({ buildId: 'test-build', version: '1.0.0', builtAt: '2026-10-06T00:00:00.000Z' }));
  const runtime = join(tree, 'runtime');
  mkdirSync(join(runtime, 'chrome-connector'), { recursive: true });
  writeFileSync(join(runtime, 'runtime-manifest.json'), '{}');
  const integrity = U.buildExtensionIntegrity({ extensionDir: EXT, nativeHostPath: HOST });
  writeFileSync(join(runtime, 'chrome-connector', U.INTEGRITY_FILE), JSON.stringify(integrity));
  const gen = spawnSync(process.execPath, [join(tree, 'desktop', 'generate-runtime-update-manifest.mjs'), runtime], { encoding: 'utf8' });
  const manifestPath = join(runtime, 'solomon-update-manifest.json');
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : null;
  check('EAU-31 the app\'s runtime update manifest pins the bundled connector (version, tree hash, native host hash)', gen.status === 0 && JSON.stringify(manifest?.chromeExtension) === JSON.stringify(U.pinFromIntegrity(integrity)), gen.stderr);
  const trust = U.loadBundleTrust({ integrityPath: join(runtime, 'chrome-connector', U.INTEGRITY_FILE), updateManifestPath: manifestPath });
  check('EAU-31b main reads the pin and the record, and the real bundled connector verifies against both', trust.pinned?.treeHash === integrity.treeHash && U.verifyBundledExtension({ dir: EXT, integrity: trust.integrity, pinned: trust.pinned }).ok === true);

  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const { signRuntimeUpdateManifest, verifyManifestSignature } = await import('../../server/src/runtime/update-trust.js');
  const signed = signRuntimeUpdateManifest(manifest);
  const verified = verifyManifestSignature(signed);
  const tampered = verifyManifestSignature({ ...signed, chromeExtension: { ...signed.chromeExtension!, treeHash: 'f'.repeat(64) } });
  check('EAU-32 the update signature covers the connector pin: signed verifies, an altered pin does not', verified.verified === true && tampered.verified === false, `${verified.reasonPlain} | ${tampered.reasonPlain}`);
}

console.log('\n------------------------------------------------------------');
console.log(`  EXTENSION AUTO-UPDATE: ${passed} passed, ${failed} failed`);
console.log('  Chrome is simulated: chrome.runtime.reload() re-reading the unpacked folder, Chrome\'s');
console.log('  permission prompt and macOS signing are real-Mac checks, not proven here.');
console.log('------------------------------------------------------------');
try { rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* temp */ }
process.exit(failed === 0 ? 0 : 1);
