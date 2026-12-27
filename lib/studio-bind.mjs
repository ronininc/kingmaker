// lib/studio-bind.mjs — bind the Studio stack on the owner's own Mac.
//
// The Studio dependency inventory (catalog/studio-dependencies.json) pins the owned code. The machine bindings that
// used to be proven only on the Studio Mac — the owner key, the website authority, the installed Hermes Agent app and
// the local Kev runtime — are made here, on the Mac that runs Kingmaker, with `kingmaker studio bind`.
//
// What bind does (never fails the install for a missing app or runtime):
//   1. Re-checks every admitted dependency's pinned files against the catalog (fail closed on any mismatch).
//   2. Creates the owner key pair in <state>/studio-bind/ and the role keys in <state>/studio-website/ (0700 dir,
//      0600 files). The owner private key never leaves the Mac and is never written into the receipt or authority.
//   3. Checks the installed Hermes Agent app against its pinned bundle id, team and CDHash. Present and matching:
//      hermes is `bound` and the website authority bundle is written. Missing or changed: hermes is `off` with a
//      short reason and no authority is written.
//   4. Checks an optional local Kev candidate and its pinned runtime files. Only with hermes bound, the capture
//      helper present and every runtime pin matching is kev `bound`; otherwise it is `off` with a reason.
//   5. Writes <state>/studio-bind.json, a receipt signed by the owner key, naming each dependency as `bound` or `off`.
//
// Runtime gate: requireStudioBinding(state, id) refuses any integration that is not `bound` in a valid receipt
// (STUDIO_BINDING_REQUIRED:<id>). A copied payload on another Mac has no receipt there, so nothing Studio-bound runs.
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STUDIO_BIND_SCHEMA = 'kingmaker.studio-bind/1';
export const STUDIO_BIND_FILE = 'studio-bind.json';
export const STUDIO_CATALOG = 'catalog/studio-dependencies.json';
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

/** Read and verify <state>/studio-bind.json. Never throws; a missing or altered receipt is simply not valid. */
export function readStudioBinding(state) {
  try {
    if (!state || !isAbsolute(state)) return { ok: false, reason: 'STUDIO_BIND_STATE_REQUIRED' };
    const receipt = JSON.parse(readPrivate(join(state, STUDIO_BIND_FILE), 64 * 1024).toString('utf8'));
    if (receipt?.schema !== STUDIO_BIND_SCHEMA || typeof receipt.signature !== 'string' ||
        !isHex64(receipt.ownerKeySha256) || !receipt.dependencies || typeof receipt.dependencies !== 'object')
      return { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' };
    const owner = createPublicKey(readPrivate(join(state, 'studio-bind', 'owner.pub'), 8192));
    if (owner.asymmetricKeyType !== 'ed25519' || hash(der(owner)) !== receipt.ownerKeySha256)
      return { ok: false, reason: 'STUDIO_BIND_OWNER_KEY_MISMATCH' };
    const { signature, ...payload } = receipt;
    if (!verify(null, Buffer.from(JSON.stringify(payload)), owner, Buffer.from(signature, 'base64url')))
      return { ok: false, reason: 'STUDIO_BIND_SIGNATURE_INVALID' };
    if (receipt.authoritySha256 !== null) {
      const authority = join(state, 'studio-website', 'authority.json');
      if (!isHex64(receipt.authoritySha256) || hash(readPrivate(authority, 16384)) !== receipt.authoritySha256)
        return { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' };
    }
    return { ok: true, receipt };
  } catch { return { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' }; }
}

/** The run-time gate: an integration runs only when a valid local receipt names it `bound`. */
export function requireStudioBinding(state, id) {
  const check = readStudioBinding(state);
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
 * Throws only when the state is unusable or the pinned Kingmaker source does not match its catalog.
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
  now = () => new Date(),
  rebind = false,
} = {}) {
  if (!state || !isAbsolute(String(state))) throw Error('STUDIO_BIND_STATE_REQUIRED');
  if (!ID.test(tenant)) throw Error('STUDIO_BIND_TENANT_REQUIRED');
  if (instance !== null && !ID.test(instance)) throw Error('STUDIO_BIND_INSTANCE_REQUIRED');
  const { catalog, sha256: catalogSha256 } = catalogAt(root);
  const mismatched = verifyPinnedSources(root, { catalog });
  if (mismatched.length) throw Error(`STUDIO_BIND_SOURCE_MISMATCH:${mismatched.join(',')}`);

  const existing = readStudioBinding(state);
  if (existing.ok && !rebind) return { ok: true, state, receipt: existing.receipt, alreadyBound: true };

  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const bindDir = join(state, 'studio-bind');
  const websiteDir = join(state, 'studio-website');
  // Only Kingmaker's own bind artifacts are cleared, and only without a valid receipt (or on an explicit rebind).
  rmSync(bindDir, { recursive: true, force: true });
  rmSync(websiteDir, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  mkdirSync(bindDir, { mode: 0o700 });
  chmodSync(bindDir, 0o700);

  const owner = generateKeyPairSync('ed25519');
  const ownerPub = pem(owner.publicKey);
  const ownerKeySha256 = hash(der(owner.publicKey));
  const instanceId = instance ?? `local-${ownerKeySha256.slice(0, 16)}`;
  writePrivate(join(bindDir, 'owner.key'), owner.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writePrivate(join(bindDir, 'owner.pub'), ownerPub);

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
    authoritySha256,
    dependencies,
  };
  const receipt = { ...payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), owner.privateKey).toString('base64url') };
  writePrivate(join(state, STUDIO_BIND_FILE), `${JSON.stringify(receipt, null, 2)}\n`);
  return { ok: true, state, receipt };
}

const USAGE = 'usage: kingmaker studio bind [--json] [--tenant ID] [--instance ID] [--kev-candidate FILE] [--kev-facts TEXT] [--rebind]';

/** `kingmaker studio bind` — the one command the launcher pop-up calls after it unpacks the payload. */
export function runStudioBindCommand(args = [], { state, root = ROOT, out = line => console.log(line) } = {}) {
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
    const result = bindStudio({ state, root, tenant: options.tenant, instance: options.instance, kev, rebind: options.rebind });
    if (options.json) out(JSON.stringify(result, null, 2));
    else {
      out(result.alreadyBound ? 'Studio stack is already bound on this Mac.' : 'Studio stack bound on this Mac.');
      out(`Owner key fingerprint: ${result.receipt.ownerKeySha256}`);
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
