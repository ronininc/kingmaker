// lib/studio-bind.mjs — bind the Studio stack with the owner's seat key.
//
// The Studio dependency inventory (catalog/studio-dependencies.json) pins the owned code. The Studio stack used to be
// gated at build time on the Studio Mac. Now the seat key (the owner's key, portable: one key used on every node)
// signs a local receipt that names each admitted dependency `bound`. The receipt is the seat's licence for the Studio
// integrations; it is not tied to one Mac and no check on one machine turns an integration off.
//
// What bind does (never fails the install for a missing app or runtime):
//   1. Re-checks every admitted dependency's pinned files against the catalog (fail closed on any mismatch).
//   2. Takes the seat key from the portable seat key file (default ~/.solomon-secure/studio-owner/owner.key; override
//      with KINGMAKER_STUDIO_OWNER_ANCHOR). Created once on the first bind and never overwritten. The owner copies
//      the same key file to every node, so every node signs with the owner's one seat key. The private key is never
//      written into <state>, the receipt or the authority.
//   3. Records what this node has as advisory facts in the receipt (`checks`): the capture helper hash, the installed
//      Hermes Agent app pin verdict, the installed OpenBot app pin verdict, and the local Kev runtime pin verdict.
//      These facts are information only; they do not decide a dependency's state.
//   4. Writes the website authority and role keys in <state>/studio-website/ (0700 dir, 0600 files) when hermes is
//      admitted. A local Kev preview is added only when the local Kev runtime pins match and facts are given.
//   5. Writes <state>/studio-bind.json, the receipt signed by the seat key: every admitted dependency is `bound`
//      (openbot included, with its trusted native broker in lib/studio-openbot-broker.mjs).
//
// Runtime gate: requireStudioBinding(state, id) refuses an integration that is not `bound` in a valid seat receipt
// (STUDIO_BINDING_REQUIRED:<id>). The receipt verifies against the seat key from the seat key file or the override;
// a swapped receipt or a planted key inside the state folder does not verify.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STUDIO_BIND_SCHEMA = 'kingmaker.studio-bind/3';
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

/**
 * The seat key anchor: one private key file that the owner holds and copies to each node. It does not depend on the
 * Kingmaker state folder or on one Mac. read() → private key PEM, or null when absent.
 */
export function createSeatAnchor(file) {
  if (!isAbsolute(String(file ?? ''))) throw Error('STUDIO_BIND_ANCHOR_PATH_REQUIRED');
  const dir = dirname(file);
  return {
    kind: 'seat-key-file',
    location: file,
    read() {
      try {
        const st = lstatSync(file);
        if (!st.isFile() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o077))
          return null;
        return readFileSync(file, 'utf8');
      } catch { return null; }
    },
    write(keyPem) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      writeFileSync(file, keyPem, { mode: 0o600, flag: 'wx' });
      chmodSync(file, 0o600);
    },
  };
}

/** The seat anchor in force: the override, else the portable seat key file in the owner's secure root. */
export function defaultOwnerAnchor({ env = process.env } = {}) {
  const override = String(env.KINGMAKER_STUDIO_OWNER_ANCHOR ?? '').trim();
  if (override) return createSeatAnchor(override);
  return createSeatAnchor(join(homedir(), '.solomon-secure', 'studio-owner', 'owner.key'));
}

function seatKey(anchor, { create }) {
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

/** Default app check: codesign strict/deep against the pinned requirement and CDHash. Advisory, macOS only. */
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
 * Read and verify <state>/studio-bind.json against the seat key. Never throws; a missing or altered receipt, a
 * missing seat key, or a receipt signed by any other key is simply not valid.
 */
export function readStudioBinding(state, { anchor } = {}) {
  try {
    if (!state || !isAbsolute(state)) return { ok: false, reason: 'STUDIO_BIND_STATE_REQUIRED' };
    const resolved = anchor ?? defaultOwnerAnchor();
    const receipt = JSON.parse(readPrivate(join(state, STUDIO_BIND_FILE), 64 * 1024).toString('utf8'));
    if (receipt?.schema !== STUDIO_BIND_SCHEMA || typeof receipt.signature !== 'string' ||
        !isHex64(receipt.ownerKeySha256) || !receipt.dependencies || typeof receipt.dependencies !== 'object')
      return { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' };
    const seat = seatKey(resolved, { create: false });
    if (!seat) return { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISSING' };
    if (hash(der(seat.publicKey)) !== receipt.ownerKeySha256)
      return { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISMATCH' };
    const { signature, ...payload } = receipt;
    if (!verify(null, Buffer.from(JSON.stringify(payload)), seat.publicKey, Buffer.from(signature, 'base64url')))
      return { ok: false, reason: 'STUDIO_BIND_SIGNATURE_INVALID' };
    if (receipt.authoritySha256 !== null) {
      const authority = join(state, 'studio-website', 'authority.json');
      if (!isHex64(receipt.authoritySha256) || hash(readPrivate(authority, 16384)) !== receipt.authoritySha256)
        return { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' };
    }
    return { ok: true, receipt };
  } catch (error) {
    const code = String(error?.message ?? '');
    return { ok: false, reason: /^STUDIO_BIND_SEAT_/.test(code) ? code : 'STUDIO_BIND_RECEIPT_INVALID' };
  }
}

/** The run-time gate: an integration runs only when a valid seat receipt names it `bound`. */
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
 * Bind the Studio stack with the seat key. → { ok: true, state, receipt, alreadyBound? }.
 * Throws when the state is unusable, the seat key cannot be read or created, or the pinned source differs from the
 * catalog. Local app and runtime checks never throw and never turn an admitted dependency off.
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
  // Removing studio-bind/ also removes plaintext key files older schemas kept there.
  rmSync(bindDir, { recursive: true, force: true });
  rmSync(websiteDir, { recursive: true, force: true });
  rmSync(join(state, STUDIO_BIND_FILE), { force: true });
  mkdirSync(state, { recursive: true });

  const owner = seatKey(keyAnchor, { create: true });
  const ownerPub = pem(owner.publicKey);
  const ownerKeySha256 = hash(der(owner.publicKey));
  const instanceId = instance ?? `seat-${ownerKeySha256.slice(0, 16)}`;

  if (captureHelperSha256 !== null && !isHex64(captureHelperSha256)) throw Error('STUDIO_BIND_CAPTURE_PIN_INVALID');
  const helperSha = isHex64(captureHelperSha256) ? captureHelperSha256 : (captureHelper?.sha256 ?? null);

  const deps = Object.fromEntries(catalog.dependencies.map(d => [d.id, d]));
  const dependencies = {};

  // Every admitted dependency is bound by the seat key; no local check turns it off. OpenBot is admitted now
  // that Kingmaker carries its trusted native broker (lib/studio-openbot-broker.mjs).
  for (const id of ['open-jev', 'kev', 'hermes', 'openbot', 'solomon-iteration']) {
    const dep = deps[id];
    dependencies[id] = dep.state === 'admitted' && dep.provenance ? { state: 'bound' } : { state: 'off', reason: 'NOT_ADMITTED' };
  }

  // Advisory facts about this node. They are signed (they are part of the receipt) and never change a state.
  const app = deps.hermes.installedApplication ?? {};
  const appVerdict = helperSha
    ? inspectApplication({ id: 'hermes', appPath: defaultAppPath('hermes'),
        bundleIdentifier: app.bundleIdentifier, teamIdentifier: app.teamIdentifier, cdhash: app.cdhash })
    : { ok: false, reason: 'CAPTURE_HELPER_MISSING' };
  const appCheck = appVerdict?.ok === true ? 'ok' : String(appVerdict?.reason || 'APP_NOT_INSTALLED').slice(0, 80);
  const kevCheck = checkKevRuntime(kev);
  const openbot = deps.openbot.installedApplication ?? {};
  const openbotVerdict = inspectApplication({ id: 'openbot', appPath: defaultAppPath('openbot'),
    bundleIdentifier: openbot.bundleIdentifier, teamIdentifier: openbot.teamIdentifier, cdhash: openbot.cdhash });
  const openbotCheck = openbotVerdict?.ok === true ? 'ok' : String(openbotVerdict?.reason || 'APP_NOT_INSTALLED').slice(0, 80);
  const checks = {
    captureHelperSha256: helperSha,
    hermesApp: appCheck,
    openbotApp: openbotCheck,
    kevRuntime: kevCheck.ok ? 'ok' : kevCheck.reason,
  };

  let authoritySha256 = null;
  if (dependencies.hermes.state === 'bound') {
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
    // The local Kev preview needs this node's own runtime files to match their pins; without them the
    // kev dependency is still bound, but no preview runtime is handed out.
    if (dependencies.kev.state === 'bound' && kevCheck.ok && helperSha) {
      const lease = generateKeyPairSync('ed25519');
      // Distinct from the seat and role keys, like the Studio staging rule.
      writePrivate(join(websiteDir, 'kev-intake-signer.json'), JSON.stringify({ privateKey: lease.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
      cfg.kevPreview = { enabled: true, scope: 'website-preview-advisory-only', leasePublicKey: pem(lease.publicKey),
        runtime: kevCheck.runtime, localWebsiteFacts: kev.localWebsiteFacts };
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
    checks,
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
      out(result.alreadyBound ? 'Studio stack is already bound with the seat key.' : 'Studio stack bound with the seat key.');
      out(`Seat key fingerprint: ${result.receipt.ownerKeySha256} (anchor: ${result.receipt.ownerKeyAnchor})`);
      for (const [id, value] of Object.entries(result.receipt.dependencies))
        out(`  ${id}: ${value.state}${value.reason ? ` (${value.reason})` : ''}`);
      out(`This node: hermes app ${result.receipt.checks.hermesApp}, kev runtime ${result.receipt.checks.kevRuntime}`);
      out(`Receipt: ${join(state, STUDIO_BIND_FILE)}`);
    }
    return 0;
  } catch (error) {
    out(`✗ ${String(error?.message || error)}`);
    return 1;
  }
}
