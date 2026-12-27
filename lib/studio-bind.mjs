// lib/studio-bind.mjs — bind the Studio stack on the owner's own Mac.
//
// The Studio dependency inventory (catalog/studio-dependencies.json) pins the owned code. The machine bindings that
// used to be proven only on the Studio Mac — the owner key, the website authority, the installed Hermes Agent app and
// the local Kev runtime — are made here, on the Mac that runs Kingmaker, with `kingmaker studio bind`.
//
// What bind does (never fails the install for a missing app or runtime):
//   1. Re-checks every admitted dependency's pinned files against the catalog (fail closed on any mismatch).
//   2. Takes the owner key from the owner-key anchor: the login Keychain on macOS (service "Kingmaker Studio Owner",
//      account "owner-key"), created once on the first bind and never overwritten. The anchor is chosen by this code
//      (or the KINGMAKER_STUDIO_OWNER_ANCHOR file override), never from the state folder or the receipt. The owner
//      private key is never written into the state folder, the receipt or the authority.
//   3. Checks the installed Hermes Agent app against its pinned bundle id, team and CDHash. Present and matching:
//      hermes is `bound` and the website authority bundle (role keys in <state>/studio-website/, 0700/0600) is
//      written. Missing or changed: hermes is `off` with a short reason and no authority is written.
//   4. Checks an optional local Kev candidate and its pinned runtime files. Only with hermes bound, the capture
//      helper present and every runtime pin matching is kev `bound`; otherwise it is `off` with a reason.
//   5. Writes <state>/studio-bind.json, a receipt signed by the anchored owner key, naming each dependency as
//      `bound` or `off`. Any plaintext owner key left in <state>/studio-bind/ by schema /1 is removed.
//
// Runtime gate: requireStudioBinding(state, id) refuses any integration that is not `bound` in a valid receipt
// (STUDIO_BINDING_REQUIRED:<id>). A copied payload on another Mac has no receipt and no anchored owner key there, so
// nothing Studio-bound runs. A swapped receipt or a swapped key file inside the state folder does not verify: the
// public key used to check the signature comes only from the anchor.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSecurity } from './keychain-seal.mjs';

export const STUDIO_BIND_SCHEMA = 'kingmaker.studio-bind/2';
export const STUDIO_BIND_FILE = 'studio-bind.json';
export const STUDIO_CATALOG = 'catalog/studio-dependencies.json';
export const STUDIO_OWNER_KEYCHAIN_SERVICE = 'Kingmaker Studio Owner';
export const STUDIO_OWNER_KEYCHAIN_ACCOUNT = 'owner-key';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEPENDENCY_IDS = ['open-jev', 'kev', 'hermes', 'openbot', 'solomon-iteration'];
const HEX64 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{8,80}$/;

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pem = key => key.export({ type: 'spki', format: 'pem' });
const der = key => key.export({ type: 'spki', format: 'der' });
const isHex64 = value => HEX64.test(value ?? '');

function catalogAt(root) {
  const bytes = readFileSync(join(root, STUDIO_CATALOG));
  const catalog = JSON.parse(bytes.toString('utf8'));
  const complete = catalog?.schema === 'kingmaker.studio-dependencies/1' && Array.isArray(catalog.dependencies) &&
    catalog.dependencies.length === DEPENDENCY_IDS.length &&
    DEPENDENCY_IDS.every(id => catalog.dependencies.filter(d => d.id === id).length === 1);
  if (!complete) throw Error('STUDIO_BIND_BAD_CATALOG');
  return { catalog, sha256: hash(bytes) };
}

/** Every pinned source file of the admitted dependencies must still match the catalog. Returns the ids that failed. */
export function verifyPinnedSources(root = ROOT, { catalog } = {}) {
  const deps = catalog?.dependencies ?? catalogAt(root).catalog.dependencies;
  const failed = [];
  for (const dep of deps) {
    if (dep.state === 'excluded') continue;
    for (const item of dep.files ?? []) {
      const path = item?.file ?? '';
      try {
        if (!isHex64(item?.sha256) || path.split('/').some(s => !s || s === '.' || s === '..') ||
            hash(readFileSync(join(root, path))) !== item.sha256) { failed.push(dep.id); break; }
      } catch { failed.push(dep.id); break; }
    }
  }
  return failed;
}

/** Read a private local file (owner's home, no symlink, no group/other access). */
function readPrivate(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) ||
        (st.mode & 0o077) || !st.size || st.size > limit) throw Error('STUDIO_BIND_PRIVATE_INPUT_REQUIRED');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/**
 * Owner-key anchor: a private file outside the Kingmaker state folder. Used for headless runs, tests, and the
 * KINGMAKER_STUDIO_OWNER_ANCHOR override. read() → private key PEM, or null when absent.
 */
export function createFileAnchor(file) {
  if (!isAbsolute(String(file ?? ''))) throw Error('STUDIO_BIND_ANCHOR_PATH_REQUIRED');
  const dir = dirname(file);
  return {
    kind: 'file',
    location: file,
    read() {
      try {
        const st = lstatSync(file);
        if (!st.isFile() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o077))
          return null;
        return readFileSync(file, 'utf8');
      } catch (error) { if (error?.code === 'ENOENT') return null; return null; }
    },
    write(keyPem) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      writeFileSync(file, keyPem, { mode: 0o600, flag: 'wx' });
      chmodSync(file, 0o600);
    },
  };
}

/** Owner-key anchor in the login Keychain: the owner key never sits on disk beside the state it signs. */
export function createKeychainAnchor({ run = runSecurity } = {}) {
  const service = STUDIO_OWNER_KEYCHAIN_SERVICE, account = STUDIO_OWNER_KEYCHAIN_ACCOUNT;
  const quote = value => `"${String(value).replace(/["\\]/g, '')}"`;
  return {
    kind: 'keychain',
    location: `login keychain service "${service}", account "${account}"`,
    read() {
      const r = run(['find-generic-password', '-s', service, '-a', account, '-w']);
      if (r.status === 44) return null; // security(1): item not found
      if (r.status !== 0) throw Error('STUDIO_BIND_ANCHOR_UNAVAILABLE');
      const b64 = r.stdout.trim();
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw Error('STUDIO_BIND_ANCHOR_MALFORMED');
      return Buffer.from(b64, 'base64').toString('utf8');
    },
    write(keyPem) {
      // -i: security reads the command, and so the key, from stdin, never argv. No -U: an existing key is never
      // overwritten. The caller reads back, so a key another process created first is the one that stands.
      run(['-i'], `add-generic-password -s ${quote(service)} -a ${quote(account)} -l ${quote(service)} -w ${Buffer.from(String(keyPem), 'utf8').toString('base64')}\n`);
    },
  };
}

/** The anchor in force. Chosen by code and environment, never by the state folder or the receipt. */
export function defaultOwnerAnchor({ platform = process.platform, env = process.env } = {}) {
  const override = String(env.KINGMAKER_STUDIO_OWNER_ANCHOR ?? '').trim();
  if (override) return createFileAnchor(override);
  if (platform === 'darwin') return createKeychainAnchor();
  return createFileAnchor(join(homedir(), '.solomon-secure', 'studio-owner', 'owner.key'));
}

function anchoredOwnerKey(anchor, { create }) {
  let stored = anchor.read();
  if (stored === null || stored.trim() === '') {
    if (!create) return null;
    const fresh = generateKeyPairSync('ed25519');
    anchor.write(fresh.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    stored = anchor.read();
    if (stored === null || stored.trim() === '') throw Error('STUDIO_BIND_ANCHOR_UNAVAILABLE');
  }
  let privateKey;
  try { privateKey = createPrivateKey(stored); } catch { throw Error('STUDIO_BIND_ANCHOR_MALFORMED'); }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('STUDIO_BIND_ANCHOR_MALFORMED');
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

/** Default app check: codesign strict/deep against the pinned requirement and CDHash. Never runs off macOS. */
export function defaultInspectApplication({ appPath, bundleIdentifier, teamIdentifier, cdhash, platform = process.platform }) {
  if (platform !== 'darwin') return { ok: false, reason: 'NOT_MACOS' };
  if (!appPath || !existsSync(appPath)) return { ok: false, reason: 'APP_NOT_INSTALLED' };
  const requirement = `anchor apple generic and identifier "${bundleIdentifier}" and certificate leaf[subject.OU] = "${teamIdentifier}"`;
  const verifyRun = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, appPath],
    { encoding: 'utf8', timeout: 15000 });
  if (verifyRun.status !== 0) return { ok: false, reason: 'APP_PIN_MISMATCH' };
  const detail = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', appPath], { encoding: 'utf8', timeout: 15000 });
  if (detail.status !== 0) return { ok: false, reason: 'APP_PIN_MISMATCH' };
  const lines = `${detail.stderr ?? ''}\n${detail.stdout ?? ''}`.split('\n');
  return lines.includes(`CDHash=${cdhash}`) ? { ok: true } : { ok: false, reason: 'APP_PIN_MISMATCH' };
}

function defaultAppPath(id) {
  if (id === 'hermes') return '/Applications/Hermes Agent.app';
  if (id === 'openbot') return join(homedir(), 'Applications/OpenBot.app');
  return null;
}

/** The capture helper next to the installed app (Contents/MacOS/KingmakerWebsiteCapture), or null when not built. */
function defaultCaptureHelper() {
  const helper = fileURLToPath(new URL('../../../MacOS/KingmakerWebsiteCapture', import.meta.url));
  try {
    if (!lstatSync(helper).isFile()) return null;
    return { path: helper, sha256: hash(readFileSync(helper)) };
  } catch { return null; }
}

function checkKevRuntime(kev) {
  const runtime = kev?.runtime;
  const pins = [runtime?.launcherSha, runtime?.workerSha, runtime?.pythonSha];
  if (!runtime || !isAbsolute(runtime.launcher ?? '') || !isAbsolute(runtime.python ?? '') || !pins.every(isHex64))
    return { ok: false, reason: 'KEV_RUNTIME_NOT_STAGED' };
  if (typeof kev.localWebsiteFacts !== 'string' || !kev.localWebsiteFacts.trim() ||
      Buffer.byteLength(kev.localWebsiteFacts) > 1536) return { ok: false, reason: 'KEV_FACTS_REQUIRED' };
  const files = [
    [runtime.launcher, runtime.launcherSha, 256 * 1024],
    [join(dirname(runtime.launcher), 'offline_worker.py'), runtime.workerSha, 256 * 1024],
    [runtime.python, runtime.pythonSha, 64 * 1024 * 1024],
  ];
  for (const [path, sha, limit] of files) {
    try {
      const st = lstatSync(path);
      if (!st.isFile() || !st.size || st.size > limit || hash(readFileSync(path)) !== sha)
        return { ok: false, reason: 'KEV_RUNTIME_PIN_MISMATCH' };
    } catch { return { ok: false, reason: 'KEV_RUNTIME_NOT_STAGED' }; }
  }
  return { ok: true, runtime: { launcher: runtime.launcher, launcherSha: runtime.launcherSha, workerSha: runtime.workerSha,
    python: runtime.python, pythonSha: runtime.pythonSha } };
}

/**
 * Read and verify <state>/studio-bind.json against the anchored owner key. Never throws; a missing or altered
 * receipt, a missing anchor, or a receipt signed by any other key is simply not valid.
 */
export function readStudioBinding(state, { anchor } = {}) {
  let resolved = null;
  try {
    if (!state || !isAbsolute(state)) return { ok: false, reason: 'STUDIO_BIND_STATE_REQUIRED' };
    resolved = anchor ?? defaultOwnerAnchor();
    const receipt = JSON.parse(readPrivate(join(state, STUDIO_BIND_FILE), 64 * 1024).toString('utf8'));
    if (receipt?.schema !== STUDIO_BIND_SCHEMA || typeof receipt.signature !== 'string' ||
        !isHex64(receipt.ownerKeySha256) || !receipt.dependencies || typeof receipt.dependencies !== 'object')
      return { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' };
    const owner = anchoredOwnerKey(resolved, { create: false });
    if (!owner) return { ok: false, reason: 'STUDIO_BIND_ANCHOR_MISSING' };
    if (hash(der(owner.publicKey)) !== receipt.ownerKeySha256)
      return { ok: false, reason: 'STUDIO_BIND_OWNER_KEY_MISMATCH' };
    const { signature, ...payload } = receipt;
    if (!verify(null, Buffer.from(JSON.stringify(payload)), owner.publicKey, Buffer.from(signature, 'base64url')))
      return { ok: false, reason: 'STUDIO_BIND_SIGNATURE_INVALID' };
    if (receipt.authoritySha256 !== null) {
      const authority = join(state, 'studio-website', 'authority.json');
      if (!isHex64(receipt.authoritySha256) || hash(readPrivate(authority, 16384)) !== receipt.authoritySha256)
        return { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' };
    }
    return { ok: true, receipt };
  } catch (error) {
    const code = String(error?.message ?? '');
    return { ok: false, reason: /^STUDIO_BIND_ANCHOR_/.test(code) ? code : 'STUDIO_BIND_RECEIPT_INVALID' };
  }
}

/** The run-time gate: an integration runs only when a valid local receipt names it `bound`. */
export function requireStudioBinding(state, id, { anchor } = {}) {
  const check = readStudioBinding(state, { anchor });
  if (!check.ok || check.receipt.dependencies?.[id]?.state !== 'bound') {
    const error = Error(`STUDIO_BINDING_REQUIRED:${id}`);
    error.reason = check.ok ? (check.receipt.dependencies?.[id]?.reason ?? 'NOT_BOUND') : check.reason;
    throw error;
  }
  return check.receipt.dependencies[id];
}

function writePrivate(path, data) {
  writeFileSync(path, data, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
}

/**
 * Bind the Studio stack on this Mac. → { ok: true, state, receipt, alreadyBound? }.
 * Throws when the state is unusable, the anchor cannot hold the owner key, or the pinned source differs from the
 * catalog.
 */
export function bindStudio({
  state,
  root = ROOT,
  tenant = 'local-owner',
  instance = null,
  kev = null,
  captureHelperSha256 = null,
  inspectApplication = defaultInspectApplication,
  captureHelper = defaultCaptureHelper(),
  anchor,
  now = () => new Date(),
  rebind = false,
} = {}) {
  if (!state || !isAbsolute(String(state))) throw Error('STUDIO_BIND_STATE_REQUIRED');
  if (!ID.test(tenant)) throw Error('STUDIO_BIND_TENANT_REQUIRED');
  if (instance !== null && !ID.test(instance)) throw Error('STUDIO_BIND_INSTANCE_REQUIRED');
  const { catalog, sha256: catalogSha256 } = catalogAt(root);
  const mismatched = verifyPinnedSources(root, { catalog });
  if (mismatched.length) throw Error(`STUDIO_BIND_SOURCE_MISMATCH:${mismatched.join(',')}`);

  const keyAnchor = anchor ?? defaultOwnerAnchor();
  const existing = readStudioBinding(state, { anchor: keyAnchor });
  if (existing.ok && !rebind) return { ok: true, state, receipt: existing.receipt, alreadyBound: true };

  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const bindDir = join(state, 'studio-bind');
  const websiteDir = join(state, 'studio-website');
  // Only Kingmaker's own bind artifacts are cleared, and only without a valid receipt (or on an explicit rebind).
  // Removing studio-bind/ also removes the plaintext owner key older /1 receipts kept there.
  rmSync(bindDir, { recursive: true, force: true });
  rmSync(websiteDir, { recursive: true, force: true });
  rmSync(join(state, STUDIO_BIND_FILE), { force: true });
  mkdirSync(state, { recursive: true });

  const owner = anchoredOwnerKey(keyAnchor, { create: true });
  const ownerPub = pem(owner.publicKey);
  const ownerKeySha256 = hash(der(owner.publicKey));
  const instanceId = instance ?? `local-${ownerKeySha256.slice(0, 16)}`;

  const helperSha = isHex64(captureHelperSha256) ? captureHelperSha256 : (captureHelper?.sha256 ?? null);
  if (captureHelperSha256 !== null && !isHex64(captureHelperSha256)) throw Error('STUDIO_BIND_CAPTURE_PIN_INVALID');

  const deps = Object.fromEntries(catalog.dependencies.map(d => [d.id, d]));
  const dependencies = {};

  for (const id of ['open-jev', 'solomon-iteration']) {
    const dep = deps[id];
    dependencies[id] = dep.state === 'admitted' && dep.provenance ? { state: 'bound' } : { state: 'off', reason: 'NOT_ADMITTED' };
  }

  // Hermes: installed app pin + website authority + capture helper.
  let hermes = { state: 'off', reason: 'CAPTURE_HELPER_MISSING' };
  if (helperSha) {
    const app = deps.hermes.installedApplication ?? {};
    const verdict = inspectApplication({ id: 'hermes', appPath: defaultAppPath('hermes'),
      bundleIdentifier: app.bundleIdentifier, teamIdentifier: app.teamIdentifier, cdhash: app.cdhash });
    hermes = verdict?.ok === true ? { state: 'bound' }
      : { state: 'off', reason: String(verdict?.reason || 'APP_NOT_INSTALLED').slice(0, 80) };
  }
  dependencies.hermes = hermes;

  // OpenBot: the adapter is excluded from the payload until a trusted native broker exists, so it is always off.
  dependencies.openbot = { state: 'off', reason: 'OPENBOT_NATIVE_BROKER_MISSING' };

  // Kev: needs the website roles (hermes bound) and every local runtime pin.
  let kevRuntime = null;
  if (deps.kev.state !== 'admitted') dependencies.kev = { state: 'off', reason: 'NOT_ADMITTED' };
  else if (hermes.state !== 'bound') dependencies.kev = { state: 'off', reason: 'WEBSITE_ROLES_UNAVAILABLE' };
  else {
    const checked = checkKevRuntime(kev);
    if (checked.ok) { dependencies.kev = { state: 'bound' }; kevRuntime = checked.runtime; }
    else dependencies.kev = { state: 'off', reason: checked.reason };
  }

  let authoritySha256 = null;
  if (hermes.state === 'bound') {
    mkdirSync(websiteDir, { mode: 0o700 });
    chmodSync(websiteDir, 0o700);
    const roles = {};
    for (const [file, name] of [['observer-signing-key.pem', 'observerPublicKey'],
      ['renderer-signing-key.pem', 'rendererPublicKey'], ['native-provider-signing-key.pem', 'nativeProviderObserverPublicKey']]) {
      const pair = generateKeyPairSync('ed25519');
      roles[name] = pem(pair.publicKey);
      writePrivate(join(websiteDir, file), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    }
    const cfg = {
      scope: 'website-draft-only', instanceId, tenantId: tenant,
      managedWebsiteRoles: true, managedNativeRoleProcesses: true, managedSerial: true,
      approvalPublicKey: ownerPub, captureHelperSha256: helperSha, ...roles,
    };
    if (kevRuntime) {
      const lease = generateKeyPairSync('ed25519');
      // Distinct from the owner/role keys, like the Studio staging rule.
      writePrivate(join(websiteDir, 'kev-intake-signer.json'), JSON.stringify({ privateKey: lease.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
      cfg.kevPreview = { enabled: true, scope: 'website-preview-advisory-only', leasePublicKey: pem(lease.publicKey),
        runtime: kevRuntime, localWebsiteFacts: kev.localWebsiteFacts };
    }
    const authorityBytes = Buffer.from(`${JSON.stringify(cfg, null, 2)}\n`);
    writePrivate(join(websiteDir, 'authority.json'), authorityBytes);
    authoritySha256 = hash(authorityBytes);
  }

  const payload = {
    schema: STUDIO_BIND_SCHEMA,
    version,
    boundAt: now().toISOString(),
    catalogSha256,
    instanceId,
    tenantId: tenant,
    ownerKeySha256,
    ownerKeyAnchor: keyAnchor.kind,
    authoritySha256,
    dependencies,
  };
  const receipt = { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), owner.privateKey).toString('base64url') };
  writePrivate(join(state, STUDIO_BIND_FILE), `${JSON.stringify(receipt, null, 2)}\n`);
  return { ok: true, state, receipt };
}

const USAGE = 'usage: kingmaker studio bind [--json] [--tenant ID] [--instance ID] [--kev-candidate FILE] [--kev-facts TEXT] [--rebind]';

/** `kingmaker studio bind` — the one command the launcher pop-up calls after it unpacks the payload. */
export function runStudioBindCommand(args = [], { state, root = ROOT, anchor, out = line => console.log(line) } = {}) {
  const [verb, ...rest] = args;
  if (verb !== 'bind') { out(USAGE); return verb === 'help' || verb === '--help' || verb === undefined ? 0 : 2; }
  const options = { json: false, rebind: false, tenant: 'local-owner', instance: null, kevCandidate: null, kevFacts: '' };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--rebind') options.rebind = true;
    else if (arg === '--tenant' || arg === '--instance' || arg === '--kev-candidate' || arg === '--kev-facts') {
      const value = rest[++i];
      if (value === undefined) { out(USAGE); return 2; }
      if (arg === '--tenant') options.tenant = value;
      else if (arg === '--instance') options.instance = value;
      else if (arg === '--kev-candidate') options.kevCandidate = value;
      else options.kevFacts = value;
    } else { out(USAGE); return 2; }
  }
  let kev = null;
  if (options.kevCandidate) {
    try {
      const candidate = JSON.parse(readFileSync(options.kevCandidate, 'utf8'));
      kev = { runtime: candidate?.kevPreview?.runtime, localWebsiteFacts: options.kevFacts };
    } catch { out('✗ The Kev candidate file is not readable JSON.'); return 1; }
  }
  try {
    const result = bindStudio({ state, root, tenant: options.tenant, instance: options.instance, kev, anchor, rebind: options.rebind });
    if (options.json) out(JSON.stringify(result, null, 2));
    else {
      out(result.alreadyBound ? 'Studio stack is already bound on this Mac.' : 'Studio stack bound on this Mac.');
      out(`Owner key fingerprint: ${result.receipt.ownerKeySha256} (anchor: ${result.receipt.ownerKeyAnchor})`);
      for (const [id, value] of Object.entries(result.receipt.dependencies))
        out(`  ${id}: ${value.state}${value.reason ? ` (${value.reason})` : ''}`);
      out(`Receipt: ${join(state, STUDIO_BIND_FILE)}`);
    }
    return 0;
  } catch (error) {
    out(`✗ ${String(error?.message || error)}`);
    return 1;
  }
}
