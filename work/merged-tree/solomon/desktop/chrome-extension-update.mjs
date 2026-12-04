// CHROME CONNECTOR AUTO-UPDATE — keeps the unpacked "Solomon Chrome Connector" folder that Chrome loaded
// current with the copy bundled in this app, so an owner never re-runs setup after an app update.
//
// It rides the app's own update. Nothing is downloaded and no store is involved: the new connector arrives
// inside the new app, and on start main calls syncInstalledExtension(). The bundled copy is accepted only
// when it matches, file by file, the integrity record written at build time (chrome-connector/
// extension-integrity.json, inside the runtime payload, so the app's runtime update manifest hash covers it)
// AND, when that manifest pins one, the connector tree hash in solomon-update-manifest.json — the file the
// update engine signature-checks (server/src/runtime/update-trust.ts). The tree hash is the same algorithm as
// the runtime payload hash (runtime-update-payload.ts): sorted POSIX paths, each "path\n" + bytes + "\n".
//
// Rules: never downgrade; the `key` must be identical (same extension ID, so the owner's grants and stored
// settings carry over); a failed check leaves the installed folder untouched and says why in plain words.
// The swap writes a sibling staging folder, then renames — the old folder keeps working until the rename,
// and the replaced version stays beside it for rollback. Only the recorded folder, its hidden siblings
// (".<name>.updating", ".<name>.previous", ".<name>.rollback"), the install record and Solomon's own native
// host script (both in Solomon's support folder) are ever written, and a sibling is removed only when it
// holds this extension's key. Chrome itself is never driven from here; the extension reloads itself
// (update-handshake.js).
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const INSTALL_RECORD_FILE = 'connector-install.json';
export const INTEGRITY_FILE = 'extension-integrity.json';
export const INTEGRITY_SCHEMA = 'solomon.chrome-extension-integrity.v1';
export const INSTALL_RECORD_SCHEMA = 'solomon.chrome-connector-install.v1';
// The first connector whose service worker reloads itself onto newer files. Replacing anything older needs
// the owner's one click in Chrome, because the running copy cannot know new files arrived.
export const SELF_RELOAD_MIN_VERSION = '0.3.4';

// Finder and Explorer drop these into folders the owner merely opened; they are never part of the extension.
const isOsJunk = (name) => name === '.DS_Store' || name.startsWith('._') || name.toLowerCase() === 'thumbs.db';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ── versions ────────────────────────────────────────────────────────────────────────────────────
// Chrome extension versions: one to four dot-separated integers, each 0..65535.
export function isExtensionVersion(value) {
  return typeof value === 'string' && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value) && value.split('.').every((part) => Number(part) <= 65535);
}
/** <0, 0, >0 like a comparator; NaN when either side is not an extension version. */
export function compareExtensionVersions(a, b) {
  if (!isExtensionVersion(a) || !isExtensionVersion(b)) return Number.NaN;
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 4; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function extensionIdFromKey(key) {
  return [...createHash('sha256').update(Buffer.from(String(key), 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

// ── tree hashing ────────────────────────────────────────────────────────────────────────────────
/** Sorted POSIX relative paths of every regular file. A symlink or other special entry is refused. */
export function listExtensionFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (isOsJunk(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isSymbolicLink()) throw new Error(`the extension contains a link (${rel})`);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(rel);
      else throw new Error(`the extension contains a special file (${rel})`);
    }
  };
  walk(root);
  return files.sort();
}

export function hashExtensionTree(root) {
  const tree = createHash('sha256');
  const files = {};
  for (const rel of listExtensionFiles(root)) {
    const bytes = readFileSync(join(root, ...rel.split('/')));
    files[rel] = sha256(bytes);
    tree.update(rel, 'utf8'); tree.update('\n', 'utf8'); tree.update(bytes); tree.update('\n', 'utf8');
  }
  return { treeHash: tree.digest('hex'), files };
}

/** The connector pin desktop/generate-runtime-update-manifest.mjs adds to the app's update manifest. */
export function pinFromIntegrity(integrity) {
  return { version: integrity.version, treeHash: integrity.treeHash, ...(integrity.nativeHost?.sha256 ? { nativeHostSha256: integrity.nativeHost.sha256 } : {}) };
}

/** Build-time record (desktop/build-desktop-assets.mjs writes it into the runtime payload). */
export function buildExtensionIntegrity({ extensionDir, nativeHostPath = null }) {
  const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
  if (!isExtensionVersion(manifest.version)) throw new Error(`Chrome connector manifest version "${manifest.version}" is not a Chrome extension version.`);
  if (!manifest.key) throw new Error('Chrome connector manifest has no key; its extension ID would change.');
  const { treeHash, files } = hashExtensionTree(extensionDir);
  return {
    schema: INTEGRITY_SCHEMA,
    name: manifest.name,
    version: manifest.version,
    extensionId: extensionIdFromKey(manifest.key),
    keySha256: sha256(Buffer.from(manifest.key, 'utf8')),
    treeHash,
    files,
    ...(nativeHostPath ? { nativeHost: { sha256: sha256(readFileSync(nativeHostPath)) } } : {}),
  };
}

/**
 * Load the trust inputs main needs: the build-time record and, when present, the connector pin inside the
 * app's runtime update manifest. A missing record is not an error to hide: the caller holds the update.
 */
export function loadBundleTrust({ integrityPath, updateManifestPath }) {
  let integrity = null;
  let pinned = null;
  try { integrity = JSON.parse(readFileSync(integrityPath, 'utf8')); } catch { /* reported by verifyBundledExtension */ }
  try {
    const manifest = JSON.parse(readFileSync(updateManifestPath, 'utf8'));
    const pin = manifest?.chromeExtension;
    if (pin && typeof pin === 'object') pinned = { version: pin.version, treeHash: pin.treeHash, nativeHostSha256: pin.nativeHostSha256 ?? null, signed: Boolean(manifest.signature?.value) };
  } catch { /* an app built before the pin existed: the build-time record alone */ }
  return { integrity, pinned };
}

/** Check a bundled tree against its record (and pin). Pure apart from reading the tree. */
export function verifyBundledExtension({ dir, integrity, pinned = null }) {
  const fail = (reason) => ({ ok: false, reason });
  if (!integrity || integrity.schema !== INTEGRITY_SCHEMA || typeof integrity.treeHash !== 'string' || !integrity.files || typeof integrity.files !== 'object') {
    return fail('the app has no build-time fingerprint for its Chrome connector, so the new copy could not be checked.');
  }
  if (pinned && (pinned.treeHash !== integrity.treeHash || pinned.version !== integrity.version)) {
    return fail('the Chrome connector fingerprint in the app update does not match the one built with it.');
  }
  let manifest;
  let actual;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    actual = hashExtensionTree(dir);
  } catch (error) {
    return fail(`the bundled Chrome connector could not be read (${String(error?.message ?? error).slice(0, 120)}).`);
  }
  if (manifest.version !== integrity.version) return fail('the bundled Chrome connector is not the version the app was built with.');
  if (!manifest.key || sha256(Buffer.from(manifest.key, 'utf8')) !== integrity.keySha256) return fail('the bundled Chrome connector has a different identity than the one the app was built with.');
  const expected = Object.keys(integrity.files).sort();
  const present = Object.keys(actual.files);
  const missing = expected.filter((rel) => !actual.files[rel]);
  const extra = present.filter((rel) => !integrity.files[rel]);
  const changed = expected.filter((rel) => actual.files[rel] && actual.files[rel] !== integrity.files[rel]);
  if (missing.length || extra.length || changed.length) {
    const what = [...changed.map((f) => `${f} changed`), ...missing.map((f) => `${f} missing`), ...extra.map((f) => `${f} unexpected`)].slice(0, 3).join(', ');
    return fail(`the bundled Chrome connector does not match its build-time fingerprint (${what}).`);
  }
  if (actual.treeHash !== integrity.treeHash) return fail('the bundled Chrome connector does not match its build-time fingerprint.');
  return { ok: true, version: manifest.version, treeHash: actual.treeHash, manifest };
}

// ── access (what Chrome would ask the owner to approve) ─────────────────────────────────────────
/** Every permission, host pattern and content-script match the manifest asks for, as sorted strings. */
export function extensionAccess(manifest) {
  const list = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
  const out = new Set([
    ...list(manifest?.permissions).map((p) => `permission:${p}`),
    ...list(manifest?.optional_permissions).map((p) => `optional-permission:${p}`),
    ...list(manifest?.host_permissions).map((h) => `host:${h}`),
    ...list(manifest?.optional_host_permissions).map((h) => `optional-host:${h}`),
    ...(Array.isArray(manifest?.content_scripts) ? manifest.content_scripts.flatMap((s) => list(s?.matches).map((m) => `content:${m}`)) : []),
    ...list(manifest?.externally_connectable?.matches).map((m) => `external:${m}`),
  ]);
  return [...out].sort();
}
export function addedAccess(previousManifest, nextManifest) {
  const before = new Set(extensionAccess(previousManifest));
  return extensionAccess(nextManifest).filter((item) => !before.has(item));
}

// ── install record ──────────────────────────────────────────────────────────────────────────────
function atomicWriteFile(path, text, mode = 0o600) {
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  const fd = openSync(temp, 'w', mode);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
}
export function readInstallRecord(supportDir) {
  try {
    const record = JSON.parse(readFileSync(join(supportDir, INSTALL_RECORD_FILE), 'utf8'));
    if (record?.schema !== INSTALL_RECORD_SCHEMA || typeof record.folder !== 'string' || !isAbsolute(record.folder)) return null;
    return record;
  } catch { return null; }
}
export function writeInstallRecord(supportDir, record) {
  mkdirSync(supportDir, { recursive: true, mode: 0o700 });
  const clean = { schema: INSTALL_RECORD_SCHEMA, ...record, folder: resolve(record.folder) };
  atomicWriteFile(join(supportDir, INSTALL_RECORD_FILE), `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}
/** Setup calls this right after copying the folder the owner will pick in "Load unpacked". */
export function recordInstalledFolder({ supportDir, folder, manifest, now = () => new Date().toISOString() }) {
  return writeInstallRecord(supportDir, { folder, extensionId: extensionIdFromKey(manifest.key), version: manifest.version, recordedAt: now() });
}

// ── the swap ────────────────────────────────────────────────────────────────────────────────────
export function siblingPaths(folder) {
  const parent = dirname(folder);
  const name = basename(folder);
  return { staging: join(parent, `.${name}.updating`), previous: join(parent, `.${name}.previous`), aside: join(parent, `.${name}.rollback`) };
}
function readManifestAt(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
}
/** Ours = a real directory holding our extension key, or an empty one we created. Anything else is left alone. */
function isOurs(dir, key) {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    if (readManifestAt(dir)?.key === key) return true;
    return readdirSync(dir).filter((n) => !isOsJunk(n)).length === 0;
  } catch { return false; }
}
function removeOurs(dir, key) {
  if (!existsSync(dir)) return true;
  if (!isOurs(dir, key)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Finish or undo a swap a crash interrupted. The install record says a swap was under way; if the loaded
 * folder is then missing, the version that was there is put back (previous, or the rollback aside), so
 * Chrome always finds a working connector. A folder the owner removed themselves (no swap under way) is not
 * brought back. A half-written staging folder is discarded.
 */
export function recoverInterruptedSwap(folder, key, swapInProgress = false) {
  const { staging, previous, aside } = siblingPaths(folder);
  const actions = [];
  if (swapInProgress && !existsSync(folder)) {
    if (isOurs(previous, key) && readManifestAt(previous)) { renameSync(previous, folder); actions.push('restored-previous'); }
    else if (isOurs(aside, key) && readManifestAt(aside)) { renameSync(aside, folder); actions.push('restored-rollback-aside'); }
  }
  if (existsSync(aside) && isOurs(aside, key)) {
    if (!existsSync(previous)) { renameSync(aside, previous); actions.push('kept-rollback-aside'); }
    else { rmSync(aside, { recursive: true, force: true }); actions.push('removed-rollback-aside'); }
  }
  if (existsSync(staging) && removeOurs(staging, key)) actions.push('removed-stale-staging');
  return actions;
}

function writeFileDurably(path, bytes) {
  const fd = openSync(path, 'w', 0o644);
  try { writeSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}
function fsyncDir(dir) {
  try { const fd = openSync(dir, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* not supported on every OS */ }
}

/**
 * Copy exactly the files the record lists, checking each one's hash as it is read (so a file changed
 * between the check and the copy cannot slip in), manifest.json first. Returns the staged tree hash.
 */
function stageVerifiedCopy({ source, staging, integrity }) {
  mkdirSync(staging, { recursive: false, mode: 0o755 });
  const order = Object.keys(integrity.files).sort((a, b) => (a === 'manifest.json' ? -1 : b === 'manifest.json' ? 1 : a < b ? -1 : a > b ? 1 : 0));
  for (const rel of order) {
    if (rel.split('/').some((part) => part === '..' || part === '' || part === '.')) throw new Error(`unsafe path in the fingerprint (${rel})`);
    const bytes = readFileSync(join(source, ...rel.split('/')));
    if (sha256(bytes) !== integrity.files[rel]) throw new Error(`${rel} changed while it was being copied`);
    const target = join(staging, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileDurably(target, bytes);
  }
  fsyncDir(staging);
  return hashExtensionTree(staging).treeHash;
}

// Seams for the crash-recovery proofs: a test can stop the swap at a named step. Production passes nothing.
const NO_FAULTS = Object.freeze({ afterStage() {}, afterMoveAside() {} });

function holdStatus({ reason, installed, bundledVersion, folder }) {
  return { state: 'held', reason, version: installed ?? null, bundledVersion: bundledVersion ?? null, folder };
}

/**
 * Bring the folder Chrome loaded up to the bundled connector. Returns a status for chromeConnectorLine().
 * `legacyFolder` adopts an install made before the location was recorded (same key, setup's default spot).
 */
export function syncInstalledExtension({
  bundledDir,
  supportDir,
  integrity,
  pinned = null,
  nativeHostSource = null,
  legacyFolder = null,
  now = () => new Date().toISOString(),
  faults = NO_FAULTS,
}) {
  let record = readInstallRecord(supportDir);
  const bundledManifest = readManifestAt(bundledDir);
  if (!record && legacyFolder && bundledManifest?.key && readManifestAt(legacyFolder)?.key === bundledManifest.key && existsSync(join(supportDir, 'chrome-native-host.mjs'))) {
    record = recordInstalledFolder({ supportDir, folder: legacyFolder, manifest: readManifestAt(legacyFolder), now });
  }
  if (!record) return { state: 'not-set-up', version: null, bundledVersion: bundledManifest?.version ?? null };
  const folder = record.folder;
  const key = bundledManifest?.key;
  if (!key) return holdStatus({ reason: 'the app carries no readable Chrome connector.', installed: record.version, folder });

  const recovered = recoverInterruptedSwap(folder, key, Boolean(record.swapInProgress));
  if (record.swapInProgress) record = writeInstallRecord(supportDir, { ...record, swapInProgress: null, version: readManifestAt(folder)?.version ?? record.version });
  const installedManifest = readManifestAt(folder);
  if (!installedManifest) return { state: 'missing', version: null, bundledVersion: bundledManifest.version, folder, recovered };
  if (installedManifest.key !== key) return holdStatus({ reason: `the folder at ${folder} is not the Solomon Chrome Connector, so it was left alone.`, installed: installedManifest.version, bundledVersion: bundledManifest.version, folder });

  const installed = installedManifest.version;
  const bundledVersion = bundledManifest.version;
  const hostRefresh = refreshNativeHost({ supportDir, nativeHostSource, integrity, pinned });
  const order = compareExtensionVersions(bundledVersion, installed);
  const declined = Boolean(record.declinedVersion) && compareExtensionVersions(bundledVersion, record.declinedVersion) <= 0;
  if (!(order > 0) || declined) {
    // Never downgrade, and never re-apply a version the owner rolled back from.
    const pendingClick = record.pendingClick && compareExtensionVersions(record.pendingClick.version, installed) === 0 ? record.pendingClick : null;
    return {
      state: pendingClick ? 'needs-click' : 'up-to-date',
      version: installed,
      bundledVersion,
      folder,
      recovered,
      hostRefresh,
      addedAccess: pendingClick?.addedAccess ?? [],
      ...(order < 0 ? { note: `the installed connector (${installed}) is newer than the one in this app (${bundledVersion}); left as is.` } : {}),
      ...(declined && order > 0 ? { note: `${bundledVersion} was rolled back; it is not re-applied.` } : {}),
    };
  }

  const check = verifyBundledExtension({ dir: bundledDir, integrity, pinned });
  if (!check.ok) return { ...holdStatus({ reason: check.reason, installed, bundledVersion, folder }), recovered, hostRefresh };
  if (check.manifest.key !== installedManifest.key) return holdStatus({ reason: 'the new Chrome connector has a different identity, so it was not installed.', installed, bundledVersion, folder });

  const { staging, previous } = siblingPaths(folder);
  try {
    if (!removeOurs(staging, key)) return holdStatus({ reason: `an unexpected folder is in the way (${staging}).`, installed, bundledVersion, folder });
    const stagedHash = stageVerifiedCopy({ source: bundledDir, staging, integrity });
    if (stagedHash !== integrity.treeHash) {
      removeOurs(staging, key);
      return holdStatus({ reason: 'the copied Chrome connector did not match its fingerprint; nothing was replaced.', installed, bundledVersion, folder });
    }
    faults.afterStage();
    if (!removeOurs(previous, key)) {
      removeOurs(staging, key);
      return holdStatus({ reason: `an unexpected folder is in the way (${previous}).`, installed, bundledVersion, folder });
    }
    // From here until the record is rewritten, a crash is recovered on the next start (recoverInterruptedSwap).
    record = writeInstallRecord(supportDir, { ...record, swapInProgress: 'update' });
    renameSync(folder, previous);
    faults.afterMoveAside();
    renameSync(staging, folder);
    fsyncDir(dirname(folder));
  } catch (error) {
    // Put the working connector back if the rename pair was cut short; leave nothing half-done.
    try { recoverInterruptedSwap(folder, key, true); writeInstallRecord(supportDir, { ...record, swapInProgress: null }); } catch { /* the next start retries */ }
    return { ...holdStatus({ reason: `the Chrome connector could not be replaced (${String(error?.message ?? error).slice(0, 120)}).`, installed, bundledVersion, folder }), hostRefresh };
  }

  const added = addedAccess(installedManifest, check.manifest);
  // The running copy reloads itself only from SELF_RELOAD_MIN_VERSION on, and never into new access.
  const selfReload = compareExtensionVersions(installed, SELF_RELOAD_MIN_VERSION) >= 0 && added.length === 0;
  const pendingClick = selfReload ? null : { version: bundledVersion, addedAccess: added, reason: added.length ? 'new-access' : 'old-connector' };
  writeInstallRecord(supportDir, { ...record, swapInProgress: null, version: bundledVersion, previousVersion: installed, updatedAt: now(), pendingClick, declinedVersion: null });
  return {
    state: selfReload ? 'updated' : 'needs-click',
    version: bundledVersion,
    previousVersion: installed,
    bundledVersion,
    folder,
    recovered,
    hostRefresh,
    addedAccess: added,
    selfReload,
    checkedAgainst: pinned ? (pinned.signed ? 'signed-update-manifest' : 'update-manifest') : 'build-record',
  };
}

/** Chrome now runs the installed version (the bridge heartbeat says so): the one-click request is done. */
export function clearPendingClick(supportDir, runningVersion) {
  const record = readInstallRecord(supportDir);
  if (!record?.pendingClick || !(compareExtensionVersions(runningVersion, record.pendingClick.version) >= 0)) return false;
  writeInstallRecord(supportDir, { ...record, pendingClick: null });
  return true;
}

/**
 * The native host Chrome starts is Solomon's own script in Solomon's own support folder (setup put it
 * there). It carries the version handshake, so it is kept current the same way: verified against the
 * build record (and the pin in the app's update manifest, when there is one), written beside it, renamed
 * into place. Never created when setup was not run.
 */
export function refreshNativeHost({ supportDir, nativeHostSource, integrity, pinned = null }) {
  const target = join(supportDir, 'chrome-native-host.mjs');
  const expected = integrity?.nativeHost?.sha256;
  if (!nativeHostSource || !existsSync(target) || !expected) return 'skipped';
  if (pinned && (pinned.treeHash !== integrity.treeHash || (pinned.nativeHostSha256 && pinned.nativeHostSha256 !== expected))) return 'held-fingerprint-mismatch';
  try {
    const bytes = readFileSync(nativeHostSource);
    if (sha256(bytes) !== expected) return 'held-fingerprint-mismatch';
    if (sha256(readFileSync(target)) === expected) return 'current';
    const temp = join(supportDir, `.chrome-native-host.mjs.${process.pid}.updating`);
    writeFileDurably(temp, bytes);
    renameSync(temp, target);
    return 'updated';
  } catch { return 'failed'; }
}

/**
 * Put the previous version back and keep the replaced one aside. The record remembers the version rolled
 * back from, so the next start does not simply re-apply it; a newer app version updates as usual.
 */
export function rollbackInstalledExtension({ supportDir, now = () => new Date().toISOString() }) {
  let record = readInstallRecord(supportDir);
  if (!record) return { ok: false, reason: 'The Chrome connector is not set up on this Mac.' };
  const folder = record.folder;
  const current = readManifestAt(folder);
  const { previous, aside } = siblingPaths(folder);
  const older = readManifestAt(previous);
  if (!current?.key || !older || older.key !== current.key) return { ok: false, reason: 'No earlier Chrome connector is kept to roll back to.' };
  if (existsSync(aside) && !removeOurs(aside, current.key)) return { ok: false, reason: `An unexpected folder is in the way (${aside}).` };
  record = writeInstallRecord(supportDir, { ...record, swapInProgress: 'rollback' });
  renameSync(folder, aside);
  renameSync(previous, folder);
  renameSync(aside, previous);
  writeInstallRecord(supportDir, { ...record, swapInProgress: null, version: older.version, previousVersion: current.version, updatedAt: now(), pendingClick: null, declinedVersion: current.version });
  return { ok: true, version: older.version, rolledBackFrom: current.version };
}

// ── plain words for the owner ───────────────────────────────────────────────────────────────────
export const CHROME_RELOAD_STEPS = 'open Extensions → Manage Extensions and press the reload arrow on Solomon Chrome Connector';
export function chromeConnectorLine(status) {
  switch (status?.state) {
    case 'up-to-date': return `Chrome connector: up to date (${status.version})`;
    case 'updated': return `Chrome connector: updated to ${status.version}`;
    case 'needs-click':
      return `Chrome connector ${status.version} needs one click in Chrome: ${CHROME_RELOAD_STEPS}${status.addedAccess?.length ? ', then allow the new access Chrome asks for' : ''}.`;
    case 'held': return `Chrome connector update held: ${status.reason}${status.version ? ` Your current connector (${status.version}) keeps working.` : ''}`;
    case 'missing': return 'Chrome connector: its folder is gone. Use Set up Chrome connector to put it back.';
    case 'not-set-up': return 'Chrome connector: not set up on this Mac.';
    default: return 'Chrome connector: not checked yet.';
  }
}
/** The short reason for the launch bar's attention list (it shows "label — reason"). */
export function chromeConnectorAttention(status) {
  if (status?.state === 'needs-click') return { id: 'chrome-connector', label: 'Chrome connector', reason: `needs one click: Manage Extensions → reload Solomon Chrome Connector${status.addedAccess?.length ? ', allow new access' : ''}` };
  if (status?.state === 'held') return { id: 'chrome-connector', label: 'Chrome connector', reason: `update held: ${status.reason}` };
  return null;
}
