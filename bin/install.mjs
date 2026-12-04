#!/usr/bin/env node
// @ronininc/k-office — the K Office install/update shim.
//
// ONE command does both jobs:
//   fresh machine   -> full pull of the latest K Office release unit, hash-verified, installed
//   existing install -> diff against the latest release manifest, fetch ONLY the parts
//                       that contain changed files, apply only those files, re-verify
//
// K Office is its own product (not a Kingmaker add-on install): its releases are its own
// (schema k-office.release/1, built by the k-office repo's scripts/build-release.mjs), its
// install root is its own, and Kingmaker is neither installed nor touched by this command.
// The two products interoperate over the CRM/dock and the shared office folder — never by
// one installing the other.
//
// GATES, in order, all before a single part is fetched:
//   1. DEVICE (the two-key pattern, bin/device-binding.mjs): a release cut for one device
//      installs only where the Launcher's device record carries the matching hash.
//   2. ENTITLEMENT (Phase 4, bin/entitlement-gate.mjs): K Office is a PAID surface. The
//      install runs only when this installation holds an active K Office entitlement
//      record — ES256-signed, sku addon.k-office, bound to this installation, unexpired,
//      unrevoked. No record (or a forged/expired/wrong-device/revoked one) -> the shim
//      REFUSES cleanly (exit 4) and installs nothing. The entitlement is presented with
//      --entitlement <file> or $K_OFFICE_ENTITLEMENT, or read from the office folder's
//      stored entitlement.json (re-installs/updates). The owner never uses this lane —
//      the owner grant (the k-office repo's install/install.mjs adopt --owner) is his path.
//
// ALWAYS-LATEST: nothing about a version is baked into this package. At run time the shim
// resolves the current "latest" K Office release and its k-office-manifest.json, and works
// from it.
//
// MANIFEST CONTRACT (produced by scripts/build-release.mjs in the k-office repo):
//   { schema: 'k-office.release/1', tag, version, sku: 'addon.k-office',
//     deviceBinding?: { deviceHash },
//     unit: { file, size, sha256, partSize, parts: [{ name, size, sha256 }] },
//     files: [ { path, sha256, size, offset, entryBytes } ] }   // one platform-independent
//                                                              // Node unit; paths are
//                                                              // relative to its root folder
//
// UPDATE DOCTRINE (verify before swap): changed files are sliced out of the downloaded
// parts, staged, and EVERY staged file's hash verified against the manifest BEFORE
// anything is written into the install root. Any mismatch aborts with the running install
// untouched. The end state is re-verified on disk before the new state is recorded.
// A fresh install verifies every file of the unit in staging, then runs the unit's own
// install.sh / install.ps1 over the verified tree.
//
// STATE: the shim keeps its own state at ~/.k-office/ ($K_OFFICE_HOME):
// install-state.json { tag, version, files } and install-receipt.json (unsigned, labeled
// unsigned — the installation's signer seals it at activation).
// The INSTALL ROOT (program files only) is ~/.local/share/k-office (Windows:
// %LOCALAPPDATA%\KOffice\program). The OFFICE FOLDER — seat tokens, ledger, entitlement,
// owner grant — is per-install state in Kingmaker's Files/Office (the host-home rules,
// mirrored below; $K_OFFICE_DIR overrides). This shim never writes office state except:
// storing a presented entitlement as entitlement.json (0600) and recording the install
// identity from the Launcher's device record when the office has none yet.
//
// SEAMS (testing/support; unset in normal use): K_OFFICE_PLATFORM, K_OFFICE_RELEASE_DIR
// (a local directory in the release layout instead of GitHub), K_OFFICE_HOME,
// K_OFFICE_INSTALL_ROOT, K_OFFICE_DIR, K_OFFICE_DEVICE_RECORD, K_OFFICE_ENTITLEMENT,
// K_OFFICE_CERT_KEY (a file holding the entitlement pin), K_OFFICE_CERT_STATUS_URL /
// _KEY (the update host), K_OFFICE_DOWNLOAD_BASE (the sealed lane's base, below).
// `install --dry-run` runs both gates, downloads, verifies every hash, and stops before
// the swap; no state is written.
//
// THE SEALED LANE (the download-path ruling, 2026-10-29 — the same shape as the
// Kingmaker shim's, mirrored): a release whose parts travel as Scripture Armor
// packages (bin/armor-open.mjs opens them) resolves sealed — from a local release
// dir carrying the sealed set (k-office-manifest-pin.json + sealed manifest + key
// + sealed parts), or, when K_OFFICE_DOWNLOAD_BASE names a base implementing the
// download-path route shape (<base>/pin, /manifest, /manifest-key,
// /assets/<name>), from there. The manifest unseals IN MEMORY; parts unseal in
// memory and land only in the shim's private work dir on their way to becoming
// the installed files. Both gates run exactly as before, before any part is
// fetched. DIFFERENCE from the Kingmaker lane, stated plainly: no default base
// exists for K Office — no route serves the k-office repo's releases today, so
// the remote sealed lane engages only when the base is configured; the local
// sealed lane always works. Sealing a K Office release is its build's act
// (the k-office repo's build-release gains the same session seal).
//
// THE SEALED COMMAND (bin/sealed-command.mjs): invoked with a
// ronin.install-command/1 envelope (env RONIN_INSTALL_COMMAND_ENVELOPE or
// --command-envelope-file), the shim unseals the command spec in memory and
// executes its steps internally. The install command string is never
// displayed, logged, or written anywhere.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { get as httpsGet } from 'node:https';
import { get as httpGetRaw } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bindingGate, installReceipt, parseDeviceRecord } from './device-binding.mjs';
import { K_OFFICE_SKU, readStoredEntitlement, verifyOfficeEntitlement } from './entitlement-gate.mjs';
import { openSealedWithPin, parsePin } from './armor-open.mjs';
import { commandSpecFromInvocation, specArgvForPackage } from './sealed-command.mjs';

const PLATFORM = process.env.K_OFFICE_PLATFORM || process.platform;

/** Pure: where the K Office program tree lives per platform. */
export function installRootFor(platform) {
  return platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'KOffice', 'program')
    : path.join(os.homedir(), '.local', 'share', 'k-office');
}

/** Pure: the office folder, by the host-home rules (k-office lib/host-home.mjs, mirrored):
 *  state dir = $SOL_GHOST_HOME else ~/Library/Application Support/sol-ghost; home =
 *  $KINGMAKER_HOME else <state dir>/Files; office = <home>/Office. $K_OFFICE_DIR wins. */
export function officeDirFor(env = process.env, home = os.homedir()) {
  if (String(env.K_OFFICE_DIR ?? '').trim()) return env.K_OFFICE_DIR;
  const stateDir = String(env.SOL_GHOST_HOME ?? '').trim() || path.join(home, 'Library', 'Application Support', 'sol-ghost');
  const kmHome = String(env.KINGMAKER_HOME ?? '').trim() || path.join(stateDir, 'Files');
  return path.join(kmHome, 'Office');
}

/** Pure: the unit's own install step per platform — the extracted tree's installer
 *  script, invoked the way that platform runs it, with K_OFFICE_INSTALL_ROOT in env. */
export function installStepFor(platform, root) {
  if (platform === 'win32') { const script = path.join(root, 'install.ps1'); return { cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], cwd: root, script }; }
  const script = path.join(root, 'install.sh');
  return { cmd: '/bin/sh', args: [script], cwd: root, script };
}

const CONFIG = {
  repo: 'ronininc/k-office',
  manifestAsset: 'k-office-manifest.json',
  // The sealed lane's remote base (route shape: <base>/pin, /manifest,
  // /manifest-key, /assets/<name>). NO default: no route serves this repo's
  // releases yet — see the header. Unset = local sealed lane + GitHub only.
  downloadBase: (process.env.K_OFFICE_DOWNLOAD_BASE || '').replace(/\/+$/, '') || null,
  stateDir: process.env.K_OFFICE_HOME || path.join(os.homedir(), '.k-office'),
  installRoot: process.env.K_OFFICE_INSTALL_ROOT || installRootFor(PLATFORM),
  officeDir: officeDirFor(),
};

const STATE_FILE = path.join(CONFIG.stateDir, 'install-state.json');
const RECEIPT_FILE = path.join(CONFIG.stateDir, 'install-receipt.json');
const WORK_DIR = path.join(CONFIG.stateDir, 'work');

function log(msg) {
  console.error(`[k-office] ${msg}`);
}

function fail(msg, code = 1) {
  console.error(`[k-office] ${msg}`);
  process.exit(code);
}

function httpGet(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    // https in production; plain http exists for local fixture servers and
    // LAN mirrors of the download path (K_OFFICE_DOWNLOAD_BASE).
    const get = String(url).startsWith('http:') ? httpGetRaw : httpsGet;
    get(url, { headers: { 'User-Agent': 'k-office-npm-shim', ...headers } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(httpGet(res.headers.location, headers, redirects + 1));
      }
      resolve(res);
    }).on('error', reject);
  });
}

async function getJson(url, headers = {}) {
  const res = await httpGet(url, { Accept: 'application/vnd.github+json', ...headers });
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error(`GET ${url} -> HTTP ${res.statusCode}`);
  }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function downloadToFile(url, dest) {
  const res = await httpGet(url);
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error(`download ${url} -> HTTP ${res.statusCode}`);
  }
  await new Promise((resolve, reject) => {
    const out = createWriteStream(dest);
    res.pipe(out);
    out.on('finish', () => out.close(resolve));
    out.on('error', reject);
    res.on('error', reject);
  });
}

/** GET a URL into a Buffer; throws on any non-200. */
async function getBuffer(url) {
  const res = await httpGet(url);
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error(`GET ${url} -> HTTP ${res.statusCode}`);
  }
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return Buffer.concat(chunks);
}

const sha256Buf = (buf) => createHash('sha256').update(buf).digest('hex');

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const s = createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...opts });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

// ── Release resolution (run time, never baked in) ──────────────────────────────

// The sealed set's asset names, derived from the manifest asset name the
// same way the bake derives them: <manifest>.scripture (sealed manifest),
// <stem>.key.scripture (its key escrow), <stem>-pin.json (the pin).
const MANIFEST_STEM = CONFIG.manifestAsset.replace(/\.json$/, '');
const SEALED_ASSET = {
  pin: `${MANIFEST_STEM}-pin.json`,
  manifest: `${CONFIG.manifestAsset}.scripture`,
  manifestKey: `${MANIFEST_STEM}.key.scripture`,
};

/** A sealed-source context (mirrors the Kingmaker shim's): the pin, the
 *  escrow package text (fetched once, lazily), and a sealed-bytes getter. */
function sealedContext({ pin, readSealed, readEscrow }) {
  let escrowText = null;
  return {
    pin,
    async getEscrowText() {
      if (escrowText === null) escrowText = await readEscrow(pin.parts?.keyFile || SEALED_ASSET.manifestKey);
      return escrowText;
    },
    readSealed,
  };
}

function localSealedContext(localDir, pin) {
  return sealedContext({
    pin,
    readSealed: (name) => readFile(path.join(localDir, name)),
    readEscrow: async (name) => readFileSync(path.join(localDir, name), 'utf8'),
  });
}

function downloadPathSealedContext(pin) {
  const base = CONFIG.downloadBase;
  return sealedContext({
    pin,
    readSealed: (name) => getBuffer(`${base}/assets/${encodeURIComponent(name)}`),
    readEscrow: async (name) => (name === SEALED_ASSET.manifestKey
      ? (await getBuffer(`${base}/manifest-key`)).toString('utf8')
      : (await getBuffer(`${base}/assets/${encodeURIComponent(name)}`)).toString('utf8')),
  });
}

function checkManifest(manifest) {
  if (manifest.schema !== 'k-office.release/1') {
    throw new Error(`unexpected manifest schema: ${manifest.schema}`);
  }
  return manifest;
}

/**
 * The configured download path (K_OFFICE_DOWNLOAD_BASE): a valid pin there
 * means the latest release travels sealed — unseal its manifest IN MEMORY.
 * Null when no base is configured or the path carries no sealed set, so
 * the caller falls back to the plain GitHub lane. A pin that arrives but
 * does not open is fatal, never a fallback.
 */
async function resolveViaDownloadPath() {
  if (!CONFIG.downloadBase) return null;
  let pin;
  try {
    const res = await httpGet(`${CONFIG.downloadBase}/pin`);
    if (res.statusCode !== 200) { res.resume(); return null; }
    const chunks = [];
    for await (const c of res) chunks.push(c);
    pin = parsePin(Buffer.concat(chunks).toString('utf8'));
  } catch { return null; } // no sealed set on the download path: plain lane
  const ctx = downloadPathSealedContext(pin);
  const escrowText = await ctx.getEscrowText();
  const sealedManifest = (await getBuffer(`${CONFIG.downloadBase}/manifest`)).toString('utf8');
  const opened = openSealedWithPin({ sealedText: sealedManifest, escrowText, pin });
  const manifest = checkManifest(JSON.parse(opened.plaintext.toString('utf8')));
  log(`latest release travels sealed (armor signer ${pin.signerSignFp.slice(0, 16)}…); manifest unsealed in memory.`);
  return { release: { tag_name: manifest.tag ?? `v${manifest.version}`, sealed: ctx }, manifest };
}

async function resolveLatest() {
  // Local release source (K_OFFICE_RELEASE_DIR): a directory in the release
  // layout. Parts read from it pass through fetchPart's sha256 gate exactly
  // like downloaded ones — the seam changes where bytes come from, never
  // whether they are verified. A local dir carrying the sealed set resolves
  // sealed, exactly as in the Kingmaker shim.
  const localDir = process.env.K_OFFICE_RELEASE_DIR;
  if (localDir) {
    const pinPath = path.join(localDir, SEALED_ASSET.pin);
    if (existsSync(pinPath) && existsSync(path.join(localDir, SEALED_ASSET.manifest))) {
      const pin = parsePin(readFileSync(pinPath, 'utf8'));
      const ctx = localSealedContext(localDir, pin);
      const opened = openSealedWithPin({
        sealedText: readFileSync(path.join(localDir, SEALED_ASSET.manifest), 'utf8'),
        escrowText: await ctx.getEscrowText(),
        pin,
      });
      const manifest = checkManifest(JSON.parse(opened.plaintext.toString('utf8')));
      log(`local release dir carries the sealed set; manifest unsealed in memory (signer ${pin.signerSignFp.slice(0, 16)}…).`);
      return { release: { tag_name: manifest.tag ?? `v${manifest.version}`, localDir, sealed: ctx }, manifest };
    }
    const manifest = checkManifest(JSON.parse(readFileSync(path.join(localDir, CONFIG.manifestAsset), 'utf8')));
    const release = { tag_name: manifest.tag ?? `v${manifest.version}`, localDir };
    if (existsSync(pinPath)) {
      release.sealed = localSealedContext(localDir, parsePin(readFileSync(pinPath, 'utf8')));
      log('local release dir carries sealed parts under a pin; parts will unseal in memory.');
    }
    return { release, manifest };
  }
  const sealed = await resolveViaDownloadPath();
  if (sealed) return sealed;
  const api = `https://api.github.com/repos/${CONFIG.repo}/releases/latest`;
  const release = await getJson(api);
  const asset = (release.assets || []).find((a) => a.name === CONFIG.manifestAsset);
  if (!asset) throw new Error(`release ${release.tag_name} carries no ${CONFIG.manifestAsset}`);
  const manifest = checkManifest(await getJson(asset.browser_download_url));
  return { release, manifest };
}

function assetUrl(release, name) {
  const a = (release.assets || []).find((x) => x.name === name);
  if (!a) throw new Error(`release ${release.tag_name} is missing asset ${name}`);
  return a.browser_download_url;
}

// ── Device record (the two-key install's launcher half) ─────────────────────
// The Launcher writes ~/.kingmaker/device.json at activation, carrying the
// matching hash for this device. $K_OFFICE_DEVICE_RECORD overrides the path.
// Absent record = this machine was never activated through a Launcher; the
// gate in device-binding.mjs decides what that means for a given manifest.
// A record that exists but does not parse is a hard failure — never a silent pass.
function loadDeviceRecord() {
  const p = process.env.K_OFFICE_DEVICE_RECORD || path.join(os.homedir(), '.kingmaker', 'device.json');
  if (!existsSync(p)) return null;
  try {
    return parseDeviceRecord(JSON.parse(readFileSync(p, 'utf8')), p);
  } catch (e) {
    throw new Error(`device record at ${p} is unreadable or invalid: ${e.message}. Nothing installed.`);
  }
}

// ── The entitlement gate's local facts ────────────────────────────────────────
// The installation identity the entitlement binds to: the office folder's recorded
// identity when present (install-identity.json, the companion installer's file), else
// the Launcher device record's values (deviceId/deviceHash ARE the launcher's
// installId/deviceSha256 pair). Neither known -> {} and the Phase 4 binding checks
// are skipped for unknown values, exactly as the companion's verifier does.
function loadInstallIdentity(deviceRecord) {
  try {
    const v = JSON.parse(readFileSync(path.join(CONFIG.officeDir, 'install-identity.json'), 'utf8'));
    if (typeof v?.installId === 'string' && v.installId.trim() && typeof v?.deviceSha256 === 'string' && v.deviceSha256.trim()) {
      return { installId: v.installId.trim(), deviceSha256: v.deviceSha256.trim(), source: 'office record' };
    }
  } catch { /* no office identity recorded */ }
  if (deviceRecord) return { installId: deviceRecord.deviceId, deviceSha256: deviceRecord.deviceHash, source: 'launcher device record' };
  return { installId: null, deviceSha256: null, source: null };
}

// The entitlement itself: presented (--entitlement / $K_OFFICE_ENTITLEMENT) or the
// office's stored record. A presented file that does not parse is a refusal, never
// a silent fall-through to "no entitlement".
function loadEntitlement(args) {
  const fileArg = (() => { const i = args.indexOf('--entitlement'); return i >= 0 ? args[i + 1] : null; })();
  const presented = fileArg || process.env.K_OFFICE_ENTITLEMENT || null;
  if (presented) {
    let ent;
    try { ent = JSON.parse(readFileSync(presented, 'utf8')); } catch {
      throw new Error(`entitlement at ${presented} is unreadable or not JSON. Nothing installed.`);
    }
    return { ent, presented: true };
  }
  return { ent: readStoredEntitlement(CONFIG.officeDir), presented: false };
}

async function entitlementGate({ deviceRecord, args }) {
  const identity = loadInstallIdentity(deviceRecord);
  const { ent, presented } = loadEntitlement(args);
  if (!ent) {
    fail(`REFUSED: no entitlement held for ${K_OFFICE_SKU}. K Office is a paid surface — installation ` +
      `needs an active entitlement for this installation (present one with --entitlement <file>). Nothing installed.`, 4);
  }
  // The K_OFFICE_CERT_KEY seam names a FILE holding the pin (the verifier takes PEM
  // content); unset, the package's bundled pin rules.
  let certKeyPem;
  if (process.env.K_OFFICE_CERT_KEY) {
    try { certKeyPem = readFileSync(process.env.K_OFFICE_CERT_KEY, 'utf8'); } catch {
      fail(`REFUSED: the entitlement pin at ${process.env.K_OFFICE_CERT_KEY} is unreadable. Nothing installed.`, 4);
    }
  }
  const config = process.env.K_OFFICE_CERT_STATUS_URL && process.env.K_OFFICE_CERT_STATUS_KEY
    ? { url: process.env.K_OFFICE_CERT_STATUS_URL, key: process.env.K_OFFICE_CERT_STATUS_KEY }
    : null;
  const v = await verifyOfficeEntitlement(ent, {
    sku: K_OFFICE_SKU,
    install: { installId: identity.installId ?? undefined, deviceSha256: identity.deviceSha256 ?? undefined },
    dir: CONFIG.officeDir,
    ...(certKeyPem ? { certKeyPem } : {}),
    revocation: { config },
  });
  if (!v.ok) {
    fail(`REFUSED: entitlement: ${v.reason}. Nothing installed.`, 4);
  }
  log(`entitlement verified for ${K_OFFICE_SKU} (bound to this installation${identity.source ? `, via ${identity.source}` : ''}; expires ${v.claims.expiresAt}).`);
  return { claims: v.claims, ent, presented, identity };
}

// After a successful install: keep the office's facts where the companion reads them.
// A presented entitlement becomes the office's stored record; the identity is recorded
// from the Launcher's device record when the office has none yet. Program files only
// otherwise — seat tokens, the ledger, the owner grant are never the shim's business.
function storeInstallFacts({ gate, deviceRecord }) {
  mkdirSync(CONFIG.officeDir, { recursive: true });
  if (gate.presented) {
    writeFileSync(path.join(CONFIG.officeDir, 'entitlement.json'), JSON.stringify(gate.ent, null, 2), { mode: 0o600 });
    log('entitlement stored as the office record (entitlement.json). It is re-verified at every run; storing is not trusting.');
  }
  if (deviceRecord && !existsSync(path.join(CONFIG.officeDir, 'install-identity.json'))) {
    writeFileSync(path.join(CONFIG.officeDir, 'install-identity.json'), JSON.stringify({
      schema: 'kingmaker.install-identity/1', installId: deviceRecord.deviceId, deviceSha256: deviceRecord.deviceHash,
    }, null, 2), { mode: 0o600 });
    log(`install identity recorded from the launcher device record (${deviceRecord.deviceId}).`);
  }
}

// ── State ──────────────────────────────────────────────────────────────────────
function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveState(manifest) {
  const files = {};
  for (const f of manifest.files) files[f.path] = f.sha256;
  mkdirSync(CONFIG.stateDir, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ tag: manifest.tag, version: manifest.version, files }, null, 2));
}

function saveReceipt({ deviceRecord, manifest }) {
  const receipt = installReceipt({ deviceRecord, manifest, unitKey: 'any', at: new Date().toISOString() });
  mkdirSync(CONFIG.stateDir, { recursive: true });
  writeFileSync(RECEIPT_FILE, JSON.stringify(receipt, null, 2));
}

// ── Part handling ──────────────────────────────────────────────────────────────

/**
 * Fetch one part as its SEALED asset and unseal it in memory — the same
 * contract as the Kingmaker shim's sealed lane: sealed bytes hash-checked
 * against the pin's parts row, opened bytes hash-checked against the
 * manifest's part row, plaintext landing only at `dest` in the private
 * work dir. A tampered sealed part fails the open and is fatal.
 */
async function fetchSealedPart(release, part, dest) {
  const ctx = release.sealed;
  const item = ctx.pin.parts?.items?.find((i) => i.name === part.name);
  const sealedName = item?.sealedName ?? `${part.name}.scripture`;
  log(`fetching ${sealedName} (armor-sealed, ${item?.sealedSize ?? '?'} bytes)…`);
  const sealedBytes = await ctx.readSealed(sealedName);
  if (item?.sealedSha256 && sha256Buf(sealedBytes) !== item.sealedSha256) {
    throw new Error(`sealed part ${sealedName} hash mismatch against the release pin. Nothing applied.`);
  }
  let opened;
  try {
    opened = openSealedWithPin({ sealedText: sealedBytes.toString('utf8'), escrowText: await ctx.getEscrowText(), pin: ctx.pin });
  } catch (e) {
    throw new Error(`sealed part ${sealedName} refused: ${e.message}. Nothing applied.`);
  }
  const got = sha256Buf(opened.plaintext);
  if (got !== part.sha256) {
    throw new Error(`part ${part.name} hash mismatch after unsealing: got ${got}, manifest says ${part.sha256}. Nothing applied.`);
  }
  writeFileSync(dest, opened.plaintext, { mode: 0o600 });
  log(`unsealed ${part.name} in memory; hash verified against the release manifest.`);
  return dest;
}

async function fetchPart(release, unit, part, dir) {
  const dest = path.join(dir, part.name);
  if (existsSync(dest) && (await sha256File(dest)) === part.sha256) return dest;
  if (release.sealed) return fetchSealedPart(release, part, dest);
  if (release.localDir) {
    log(`reading ${part.name} (${part.size} bytes) from the local release dir…`);
    const { copyFile } = await import('node:fs/promises');
    await copyFile(path.join(release.localDir, part.name), dest);
  } else {
    log(`downloading ${part.name} (${part.size} bytes)…`);
    await downloadToFile(assetUrl(release, part.name), dest);
  }
  const got = await sha256File(dest);
  if (got !== part.sha256) {
    rmSync(dest, { force: true });
    throw new Error(`part ${part.name} hash mismatch: got ${got}, manifest says ${part.sha256}. Nothing applied.`);
  }
  return dest;
}

// Read [start, start+length) of the unit archive out of its downloaded split parts.
async function sliceArchiveRange(unit, partsDir, start, length, destFile) {
  const out = createWriteStream(destFile);
  let remaining = length;
  let cursor = start;
  while (remaining > 0) {
    const partIdx = Math.floor(cursor / unit.partSize);
    const part = unit.parts[partIdx];
    if (!part) throw new Error('archive range runs past the last part');
    const partPath = path.join(partsDir, part.name);
    const within = cursor - partIdx * unit.partSize;
    const take = Math.min(remaining, part.size - within);
    const fh = await open(partPath, 'r');
    const buf = Buffer.alloc(take);
    await fh.read(buf, 0, take, within);
    await fh.close();
    out.write(buf);
    cursor += take;
    remaining -= take;
  }
  await new Promise((resolve) => out.end(resolve));
}

function partsSpanning(unit, file) {
  const first = Math.floor(file.offset / unit.partSize);
  const last = Math.floor((file.offset + file.entryBytes - 1) / unit.partSize);
  const set = [];
  for (let i = first; i <= last; i++) set.push(unit.parts[i]);
  return set;
}

// ── Fresh install ──────────────────────────────────────────────────────────────
// The unit's top level sits either at the extraction root or in one subfolder
// (the unit wraps the tree in a single root folder, and the manifest's files[]
// paths are relative to that folder). Resolve it once, the same way for the
// fresh, diff and dry-run lanes.
async function stageRootOf(stage) {
  const entries = await readDirNames(stage);
  return entries.length === 1 && (await isDir(path.join(stage, entries[0]))) ? path.join(stage, entries[0]) : stage;
}

// Download + verify + reassemble + extract the unit into WORK_DIR/unit, then
// verify EVERY file of the unit against the manifest. Nothing outside
// WORK_DIR is touched here — the swap has not begun until this returns.
async function downloadAndStage(release, manifest, unit) {
  const partsDir = path.join(WORK_DIR, 'parts');
  mkdirSync(partsDir, { recursive: true });
  for (const part of unit.parts) await fetchPart(release, unit, part, partsDir);

  const archivePath = path.join(WORK_DIR, unit.file);
  log('reassembling the unit…');
  const out = createWriteStream(archivePath);
  for (const part of unit.parts) {
    const data = await readFile(path.join(partsDir, part.name));
    out.write(data);
  }
  await new Promise((resolve) => out.end(resolve));
  const archiveHash = await sha256File(archivePath);
  if (archiveHash !== unit.sha256) {
    throw new Error(`unit hash mismatch: got ${archiveHash}, manifest says ${unit.sha256}. Nothing installed.`);
  }
  log('unit hash verified against the release manifest.');

  const stage = path.join(WORK_DIR, 'unit');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  await run('tar', ['-xf', archivePath, '-C', stage]);
  const root = await stageRootOf(stage);
  for (const f of manifest.files) {
    const landed = path.join(root, f.path);
    if (!existsSync(landed)) throw new Error(`extraction did not produce ${f.path}. Nothing installed.`);
    const got = await sha256File(landed);
    if (got !== f.sha256) throw new Error(`file ${f.path} hash mismatch in staging: got ${got}, manifest says ${f.sha256}. Nothing installed.`);
  }
  log(`all ${manifest.files.length} file hashes verified in staging.`);
  return { stage, root };
}

async function freshInstall(release, manifest, unit) {
  const { root } = await downloadAndStage(release, manifest, unit);
  const step = installStepFor(PLATFORM, root);
  if (!existsSync(step.script)) {
    throw new Error(`the unit carries no ${path.basename(step.script)} at its root — the release is malformed. Nothing installed.`);
  }
  await run(step.cmd, step.args, { cwd: step.cwd, env: { ...process.env, K_OFFICE_INSTALL_ROOT: CONFIG.installRoot } });
  saveState(manifest);
  log(`K Office ${manifest.version} installed (${manifest.tag}).`);
}

// Dry run: the full fresh lane — gates already passed by main; download,
// verify the unit hash, extract, and verify EVERY file against the manifest —
// stopping before the unit installer runs and before any state is written.
async function dryRunInstall(release, manifest, unit) {
  const { root } = await downloadAndStage(release, manifest, unit);
  const step = installStepFor(PLATFORM, CONFIG.installRoot);
  log(`dry run OK: K Office ${manifest.version} resolved; unit hash + all ${manifest.files.length} file hashes verified against the manifest.`);
  log(`would extract to ${CONFIG.installRoot} and run: ${step.cmd} ${step.args.join(' ')}`);
  log('dry run: the unit installer was NOT run and no install state was written.');
  return root;
}

async function readDirNames(dir) {
  const { readdir } = await import('node:fs/promises');
  return readdir(dir);
}
async function isDir(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

// ── Diff update ────────────────────────────────────────────────────────────────
async function diffUpdate(release, manifest, unit, state) {
  const wanted = new Map(manifest.files.map((f) => [f.path, f]));
  const changed = [];
  for (const [p, f] of wanted) {
    if (state.files[p] !== f.sha256) changed.push(f);
  }
  const removed = Object.keys(state.files).filter((p) => !wanted.has(p));

  if (state.tag === manifest.tag && changed.length === 0 && removed.length === 0) {
    log(`already at the latest release (${manifest.tag}). Nothing to fetch.`);
    return;
  }
  log(`update ${state.tag} -> ${manifest.tag}: ${changed.length} file(s) changed, ${removed.length} removed.`);

  // Fetch only the parts that contain changed files (each verified on arrival).
  const needed = new Map();
  for (const f of changed) for (const part of partsSpanning(unit, f)) needed.set(part.name, part);
  const partsDir = path.join(WORK_DIR, 'parts');
  mkdirSync(partsDir, { recursive: true });
  for (const part of needed.values()) await fetchPart(release, unit, part, partsDir);

  // Extract + verify EVERY changed file into staging before touching the install.
  const stage = path.join(WORK_DIR, 'apply');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  for (const f of changed) {
    const sliceFile = path.join(WORK_DIR, 'entry.bin');
    await sliceArchiveRange(unit, partsDir, f.offset, f.entryBytes, sliceFile);
    const destDir = path.join(stage, path.dirname(f.path));
    mkdirSync(destDir, { recursive: true });
    // The slice is one archive entry, root-folder prefix and all; extract it
    // to its own scratch dir and resolve the unit root the same way the
    // fresh lane does, so the staged file sits at the manifest path.
    const sliceDir = path.join(WORK_DIR, 'slice');
    rmSync(sliceDir, { recursive: true, force: true });
    mkdirSync(sliceDir, { recursive: true });
    await run('tar', ['-xf', sliceFile, '-C', sliceDir]);
    const sliceRoot = await stageRootOf(sliceDir);
    const { cp } = await import('node:fs/promises');
    await cp(path.join(sliceRoot, f.path), path.join(stage, f.path), { force: true });
    const landed = path.join(stage, f.path);
    if (!existsSync(landed)) throw new Error(`extraction did not produce ${f.path}. Nothing applied.`);
    const got = await sha256File(landed);
    if (got !== f.sha256) throw new Error(`file ${f.path} hash mismatch after extraction. Nothing applied.`);
  }

  // Apply: copy staged files into the install root, drop removals, then re-verify.
  const { cp, rm } = await import('node:fs/promises');
  for (const f of changed) {
    const target = path.join(CONFIG.installRoot, f.path);
    mkdirSync(path.dirname(target), { recursive: true });
    await cp(path.join(stage, f.path), target, { force: true });
  }
  for (const p of removed) await rm(path.join(CONFIG.installRoot, p), { force: true });
  for (const f of changed) {
    const got = await sha256File(path.join(CONFIG.installRoot, f.path));
    if (got !== f.sha256) throw new Error(`post-apply verification failed for ${f.path}.`);
  }
  saveState(manifest);
  log(`updated to ${manifest.tag}; end state verified against the release manifest.`);
}

// ── Main ───────────────────────────────────────────────────────────────────────
async function main(args = process.argv.slice(2)) {
  const dryRun = args.includes('--dry-run');
  const entIdx = args.indexOf('--entitlement');
  const arg = args.filter((a, i) => !a.startsWith('--') && i !== entIdx + 1)[0];
  if (arg === '--version' || args.includes('--version')) {
    const s = loadState();
    console.log(s ? `${s.version} (${s.tag})` : 'not installed');
    return;
  }
  if (arg && !['install', 'update'].includes(arg)) {
    console.error('usage: k-office-install [install|update] [--dry-run] [--entitlement <file>] | k-office-install --version  (no argument = install or update, as needed)');
    process.exit(2);
  }
  log('resolving the latest K Office release…');
  const { release, manifest } = await resolveLatest();
  const unit = manifest.unit;
  if (!unit || !Array.isArray(unit.parts) || !Array.isArray(manifest.files)) {
    fail(`release ${manifest.tag ?? manifest.version} is malformed (no unit/files). Nothing installed.`, 3);
  }
  log(`latest is ${manifest.tag}.`);

  // Two-key gate: a device-bound release installs only where the Launcher's
  // carried hash matches — checked before any part is fetched.
  const deviceRecord = loadDeviceRecord();
  const binding = bindingGate({ deviceRecord, manifest });
  log(binding.mode === 'device'
    ? `device binding verified against the launcher record (${binding.deviceId}).`
    : 'release-wide build (no per-device binding).');

  // The Phase 4 charge gate: an active K Office entitlement for THIS
  // installation, or the shim refuses and installs nothing.
  const gate = await entitlementGate({ deviceRecord, args });

  if (dryRun) {
    await dryRunInstall(release, manifest, unit);
    rmSync(WORK_DIR, { recursive: true, force: true });
    return;
  }
  const state = loadState();
  if (state && existsSync(CONFIG.installRoot)) {
    await diffUpdate(release, manifest, unit, state);
  } else {
    await freshInstall(release, manifest, unit);
  }
  storeInstallFacts({ gate, deviceRecord });
  saveReceipt({ deviceRecord, manifest });
  rmSync(WORK_DIR, { recursive: true, force: true });
}

// Run only when executed directly, so tests can import the helpers.
import { pathToFileURL } from 'node:url';
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  (async () => {
    // The sealed-command invocation: an envelope rides the env or a file
    // argument. Unseal it in memory, check it names this package and only
    // this installer's verbs, and run those steps — the command itself is
    // never printed, logged, or written. The entitlement presentation is
    // separate (env/file, as always) and both gates still run inside main.
    const spec = await commandSpecFromInvocation(process.argv.slice(2));
    if (spec) {
      const argv = specArgvForPackage(spec, '@ronininc/k-office');
      log('running the install under Scripture Armor\u2019s shield (sealed command; the command is never shown).');
      await main(argv);
      return;
    }
    await main();
  })().catch((err) => fail(`failed: ${err.message}`));
}
