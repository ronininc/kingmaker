// VERSION DISCIPLINE for the Solomon Chrome Connector.
//
// The app replaces the folder Chrome loaded only when the bundled manifest.json version is NEWER than the
// installed one (desktop/chrome-extension-update.mjs never downgrades and never re-applies a version), so
// a change shipped under the same version number would silently reach nobody. This guard compares the
// extension's tree fingerprint with the committed lock (extensions/solomon-google-browser.version-lock.json)
// and fails when the files changed but the version did not go up.
//
//   node scripts/solomon-extension-version-guard.mjs          check (also run by desktop/build-desktop-assets.mjs)
//   node scripts/solomon-extension-version-guard.mjs --write  record a bumped version (refused without a bump)
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareExtensionVersions, hashExtensionTree } from '../desktop/chrome-extension-update.mjs';

export const DEFAULT_EXTENSION_DIR = fileURLToPath(new URL('../extensions/solomon-google-browser', import.meta.url));
export const DEFAULT_LOCK_PATH = fileURLToPath(new URL('../extensions/solomon-google-browser.version-lock.json', import.meta.url));
const WRITE_HINT = 'node scripts/solomon-extension-version-guard.mjs --write';

function current(extensionDir) {
  const manifest = JSON.parse(readFileSync(resolve(extensionDir, 'manifest.json'), 'utf8'));
  return { version: manifest.version, treeHash: hashExtensionTree(extensionDir).treeHash };
}
function readLock(lockPath) {
  try { return JSON.parse(readFileSync(lockPath, 'utf8')); } catch { return null; }
}

export function checkExtensionVersionLock({ extensionDir = DEFAULT_EXTENSION_DIR, lockPath = DEFAULT_LOCK_PATH } = {}) {
  const now = current(extensionDir);
  const locked = readLock(lockPath);
  const result = (ok, state, reason) => ({ ok, state, reason, version: now.version, treeHash: now.treeHash, locked });
  if (!locked?.version || !locked?.treeHash) return result(false, 'no-lock', `No Chrome connector version lock at ${lockPath}. Run ${WRITE_HINT}.`);
  const order = compareExtensionVersions(now.version, locked.version);
  if (Number.isNaN(order)) return result(false, 'bad-version', `Chrome connector manifest version "${now.version}" is not a Chrome extension version.`);
  if (order < 0) return result(false, 'downgrade', `Chrome connector manifest.json says ${now.version}, lower than the locked ${locked.version}. Installed connectors are never downgraded, so this would ship to nobody.`);
  if (now.treeHash === locked.treeHash) return result(true, 'current', `Chrome connector ${now.version} matches its version lock.`);
  if (order === 0) {
    return result(false, 'unbumped', `Chrome connector files changed but manifest.json still says ${now.version}. Bump "version" in extensions/solomon-google-browser/manifest.json (installed connectors only update to a newer version), then run ${WRITE_HINT}.`);
  }
  return result(false, 'stale-lock', `Chrome connector is now ${now.version} but the version lock still records ${locked.version}. Run ${WRITE_HINT} and commit the lock with the change.`);
}

export function writeExtensionVersionLock({ extensionDir = DEFAULT_EXTENSION_DIR, lockPath = DEFAULT_LOCK_PATH } = {}) {
  const check = checkExtensionVersionLock({ extensionDir, lockPath });
  if (check.ok) return check;
  if (check.state === 'unbumped' || check.state === 'downgrade' || check.state === 'bad-version') return check; // refused: bump first
  writeFileSync(lockPath, `${JSON.stringify({
    note: 'Fingerprint of extensions/solomon-google-browser at this manifest version. Change a file → bump the version → run scripts/solomon-extension-version-guard.mjs --write.',
    version: check.version,
    treeHash: check.treeHash,
  }, null, 2)}\n`, 'utf8');
  return { ...check, ok: true, state: 'written', reason: `Recorded Chrome connector ${check.version}.` };
}

function isMainModule() {
  try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; }
}
if (isMainModule()) {
  const outcome = process.argv.includes('--write') ? writeExtensionVersionLock() : checkExtensionVersionLock();
  console.log(`[chrome-connector-version] ${outcome.ok ? 'PASS' : 'FAIL'} ${outcome.reason}`);
  process.exit(outcome.ok ? 0 : 1);
}
