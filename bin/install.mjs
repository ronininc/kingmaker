#!/usr/bin/env node
// @ronininc/kingmaker — install-or-diff-update shim.
//
// ONE command does both jobs:
//   fresh machine   -> full pull of the latest release unit, hash-verified, installed
//   existing install -> diff against the latest release manifest, fetch ONLY the parts
//                       that contain changed files, apply only those files, re-verify
//
// ALWAYS-LATEST: nothing about a version is baked into this package. At run time the
// shim resolves the repo's current "latest" GitHub release, downloads that release's
// kingmaker-manifest.json (schema kingmaker.release/1), and works from it. Publishing
// a new release moves the pointer; every installed shim follows on its next run.
//
// MANIFEST CONTRACT (produced by the freeze lane; the door manifest that already
// exists, plus the files[] index the freeze emits from the unit's own SHA256SUMS +
// archive index — see NPM-PUBLISH-PACK.md §5):
//   { schema: 'kingmaker.release/1', tag: 'v4.3.0', version: '4.3.0',
//     units: {
//       linux:   { file, size, sha256, partSize, parts: [{ name, size, sha256 }] },
//       windows: { file, size, sha256, partSize, parts: [{ name, size, sha256 }] } },
//     files: [ { path, sha256, size, unit: 'linux'|'windows',
//                offset,      // byte offset of the file's archive ENTRY (tar header /
//                             // zip local header) inside the unit archive
//                entryBytes } // total archive bytes of that entry (header + data + pad)
//            ] }
//
// DETECTION: the shim keeps its own state at ~/.kingmaker/install-state.json
//   { tag, version, files: { '<path>': '<sha256>' } }
// written after every successful install/update from the manifest it applied.
// State present + install root present  => update mode. Otherwise => fresh mode.
//
// DIFF: changed = manifest.files whose sha256 differs from state (or are new);
// removed = state paths absent from the manifest. A changed file needs the parts
// spanning [offset, offset+entryBytes). Only those parts download (each sha256-
// verified against the manifest). Each changed file's entry is sliced out of the
// downloaded parts, extracted to staging, and its content sha256 verified against
// the manifest BEFORE anything is written into the install root. If verification
// of any file fails, nothing is applied and the install is left untouched.
// End state is verified: every changed file re-hashed on disk == manifest.
//
// PLATFORMS: linux -> linux unit; win32 -> windows unit (install.ps1);
// darwin -> macos unit (the payload's POSIX install.sh under /bin/sh --yes —
// F-12/F-15 B3; the 4.4.0 release carries the macos unit). A release with no
// unit for the machine's platform exits 3 rather than pointing the machine
// at another platform's archive.
//
// SEAMS (testing/support; unset in normal use): KINGMAKER_PLATFORM overrides
// the platform so a lane can be exercised on any host; KINGMAKER_RELEASE_DIR
// points at a local directory in the release layout (kingmaker-manifest.json
// + its part files) instead of GitHub; KINGMAKER_HOME overrides the state
// dir. `install --dry-run` resolves, downloads, verifies every hash,
// extracts to staging and verifies every file of the unit against the
// manifest — then stops before the unit installer runs and before any
// state is written.
//
// THE SEALED LANE (the download-path ruling, 2026-10-29): a release cut
// with the bake's --seal-manifest --seal-parts travels as Scripture Armor
// packages only — the manifest and every payload part sealed (bin/
// armor-open.mjs opens them; the format is the public v4 package format).
// Resolution prefers the sealed set: KINGMAKER_DOWNLOAD_BASE (default
// https://ronininc.org/download/kingmaker-release, the CRM download path)
// is asked for the release pin first; a valid pin there means the latest
// release is sealed, and the manifest + parts are fetched as sealed assets
// and unsealed IN MEMORY — the unsealed manifest is never written to disk,
// and unsealed part bytes land only in this shim's private work dir (0600,
// wiped after the run) on their way to becoming the installed product
// files. A local KINGMAKER_RELEASE_DIR carrying the sealed set resolves
// the same way. Releases cut before the seal (or a download path with no
// pin) resolve through the plain GitHub lane exactly as before.
//
// THE SEALED COMMAND (bin/sealed-command.mjs): invoked with a
// ronin.install-command/1 envelope (env RONIN_INSTALL_COMMAND_ENVELOPE or
// --command-envelope-file), the shim unseals the command spec in memory
// and executes its steps internally. The install command string is never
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
import { bindingGate, parseDeviceRecord } from './device-binding.mjs';
import { openSealedWithPin, parsePin } from './armor-open.mjs';
import { commandSpecFromInvocation, specArgvForPackage } from './sealed-command.mjs';

// ── CONFIG — the only block that changes between freeze generations ────────────
// The effective platform: the real one, unless the KINGMAKER_PLATFORM test
// seam overrides it. Every platform decision below reads PLATFORM, never
// process.platform directly, so a lane can be exercised on any host.
const PLATFORM = process.env.KINGMAKER_PLATFORM || process.platform;

/** Pure: the manifest unit key for a platform. */
export function unitKeyFor(platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return 'linux';
}

/** Pure: where the engine tree lives per platform. darwin keeps the shim's
 *  long-standing ~/.local/share home (the path the Mac purge lists). */
export function installRootFor(platform) {
  return platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'Kingmaker', 'engine')
    : path.join(os.homedir(), '.local', 'share', 'kingmaker-engine');
}

/** Pure: the unit's own install step per platform — the extracted tree's
 *  installer script, invoked the way that platform runs it. On darwin the
 *  payload's POSIX install.sh runs under /bin/sh with --yes (the unattended
 *  product flow: link the CLI, install the missing pieces it names). */
export function installStepFor(platform, root) {
  if (platform === 'win32') { const script = path.join(root, 'install.ps1'); return { cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], cwd: root, script }; }
  if (platform === 'darwin') { const script = path.join(root, 'install.sh'); return { cmd: '/bin/sh', args: [script, '--yes'], cwd: root, script }; }
  const script = path.join(root, 'install.sh');
  return { cmd: 'bash', args: [script], cwd: root, script };
}

const CONFIG = {
  repo: 'ronininc/kingmaker',
  manifestAsset: 'kingmaker-manifest.json',
  // The CRM download path the sealed lane resolves through (Part B of the
  // download-path build): <base>/pin, <base>/manifest, <base>/manifest-key,
  // <base>/assets/<name>. Configurable for fixture servers and mirrors.
  downloadBase: (process.env.KINGMAKER_DOWNLOAD_BASE || 'https://ronininc.org/download/kingmaker-release').replace(/\/+$/, ''),
  stateDir: process.env.KINGMAKER_HOME || path.join(os.homedir(), '.kingmaker'),
  // Must match the unit installer's own layout (install.sh installs here on Linux;
  // the freeze lane confirms install.ps1's root on Windows — NPM-PUBLISH-PACK §5).
  installRoot: installRootFor(PLATFORM),
};
// POINTER-SWAP (rf4 -> rf5): NONE in this file. The shim follows GitHub's "latest
// release" pointer at run time; when the rf5-built v4.3.0 release is published as
// latest (superseding any rf4 rehearsal pre-release), every shim follows on its
// next run. The swap is a publish-side act, recorded in NPM-PUBLISH-PACK §6.
// ───────────────────────────────────────────────────────────────────────────────

const STATE_FILE = path.join(CONFIG.stateDir, 'install-state.json');
const WORK_DIR = path.join(CONFIG.stateDir, 'work');

function log(msg) {
  console.error(`[kingmaker] ${msg}`);
}

function fail(msg, code = 1) {
  console.error(`[kingmaker] ${msg}`);
  process.exit(code);
}

function httpGet(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    // https in production; plain http exists for local fixture servers and
    // LAN mirrors of the download path (KINGMAKER_DOWNLOAD_BASE).
    const get = String(url).startsWith('http:') ? httpGetRaw : httpsGet;
    get(url, { headers: { 'User-Agent': 'kingmaker-npm-shim', ...headers } }, (res) => {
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

/** GET a URL into a Buffer; throws on any non-200 (a sealed asset that is
 *  not served is a hard failure, never an empty download). */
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

// The sealed set's asset names (the bake's hand-out set, lib/release-parts-seal.mjs
// + lib/release-manifest-seal.mjs in the Kingmaker tree).
const SEALED_ASSET = {
  pin: 'kingmaker-manifest-pin.json',
  manifest: 'kingmaker-manifest.json.scripture',
  manifestKey: 'kingmaker-manifest.key.scripture',
};

/**
 * A sealed-source context: everything fetchPart needs to unseal parts from
 * one source — the pin, the escrow package text (fetched once, lazily), and
 * a sealed-bytes getter. Two sources implement it: a local release dir and
 * the CRM download path. The escrow for the parts is the pin's parts.keyFile
 * when the pin names one (a parts-only bake), else the manifest key file —
 * in a both-flags bake they are the same package under the manifest name.
 */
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
  if (manifest.schema !== 'kingmaker.release/1') {
    throw new Error(`unexpected manifest schema: ${manifest.schema}`);
  }
  return manifest;
}

/**
 * The CRM download path: ask it for the latest release's pin. A valid pin
 * means the release travels sealed — fetch the sealed manifest + its key
 * package and unseal the manifest IN MEMORY (it is never written to disk).
 * Returns null when the path carries no sealed set (route not deployed, or
 * the latest release predates the seal) so the caller falls back to the
 * plain GitHub lane; a pin that arrives but does not open is NOT a
 * fallback — the sealed manifest's open failing is fatal.
 */
async function resolveViaDownloadPath() {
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
  // Local release source (KINGMAKER_RELEASE_DIR): a directory in the release
  // layout. Parts read from it pass through fetchPart's sha256 gate exactly
  // like downloaded ones — the seam changes where bytes come from, never
  // whether they are verified. A local dir carrying the sealed set resolves
  // sealed: with a sealed manifest, the manifest itself is unsealed in
  // memory; with a plaintext manifest + a pin, the parts still unseal.
  const localDir = process.env.KINGMAKER_RELEASE_DIR;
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
  // The sealed lane first: the CRM download path serves the latest
  // release's sealed set when it has one.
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
// matching hash for this device. $KINGMAKER_DEVICE_RECORD overrides the
// path (support/testing seam). Absent record = this machine was never
// activated through a Launcher; the gate in device-binding.mjs decides
// what that means for a given manifest. A record that exists but does not
// parse is a hard failure — never a silent pass.
function loadDeviceRecord() {
  const p = process.env.KINGMAKER_DEVICE_RECORD || path.join(CONFIG.stateDir, 'device.json');
  if (!existsSync(p)) return null;
  try {
    return parseDeviceRecord(JSON.parse(readFileSync(p, 'utf8')), p);
  } catch (e) {
    throw new Error(`device record at ${p} is unreadable or invalid: ${e.message}. Nothing installed.`);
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

function saveState(manifest, unitKey) {
  const files = {};
  // Only the installed unit's files: recording every unit's files would make
  // a later diff treat the other platforms' paths as removals.
  for (const f of manifest.files) if (!unitKey || f.unit === unitKey) files[f.path] = f.sha256;
  mkdirSync(CONFIG.stateDir, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ tag: manifest.tag, version: manifest.version, unit: unitKey ?? null, files }, null, 2));
}

// ── Part handling ──────────────────────────────────────────────────────────────

/**
 * Fetch one part as its SEALED asset and unseal it in memory. The sealed
 * bytes are hash-checked against the pin's parts row before opening (the
 * sums the route/GitHub see); the opened bytes are hash-checked against
 * the manifest's part row — the existing part-hash gate, applied to what
 * the seal contained. Only then do the plaintext bytes land, at `dest`
 * inside the shim's private work dir (0600; the work dir is wiped after
 * every run), on their way to becoming the installed product files. A
 * tampered sealed part fails the package open and is fatal: nothing is
 * written, nothing is applied.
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
// The unit's top level sits either at the extraction root or in one
// subfolder (the 4.4 unit wraps the tree in a single root folder, and the
// manifest's files[] paths are relative to that folder). Resolve it once,
// the same way for the fresh, diff and dry-run lanes.
async function stageRootOf(stage) {
  const entries = await readDirNames(stage);
  return entries.length === 1 && (await isDir(path.join(stage, entries[0]))) ? path.join(stage, entries[0]) : stage;
}

// Download + verify + reassemble + extract a unit into WORK_DIR/unit.
// Returns { stage, root } with root = the tree the manifest's files[]
// paths are relative to. Nothing outside WORK_DIR is touched here.
async function downloadAndStage(release, manifest, unitKey, unit) {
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
  return { stage, root: await stageRootOf(stage) };
}

async function freshInstall(release, manifest, unitKey, unit) {
  const { root } = await downloadAndStage(release, manifest, unitKey, unit);
  const step = installStepFor(PLATFORM, root);
  if (!existsSync(step.script)) {
    throw new Error(`the ${unitKey} unit carries no ${path.basename(step.script)} at its root — the release is malformed. Nothing installed.`);
  }
  await run(step.cmd, step.args, { cwd: step.cwd });
  saveState(manifest, unitKey);
  log(`Kingmaker ${manifest.version} installed (${manifest.tag}).`);
}

// Dry run: the full fresh lane — resolve, download, verify the unit hash,
// extract, and verify EVERY file of this platform's unit against the
// manifest — stopping before the unit installer runs and before any state
// is written. Proves a lane end to end against a real release.
async function dryRunInstall(release, manifest, unitKey, unit) {
  const { root } = await downloadAndStage(release, manifest, unitKey, unit);
  const rows = manifest.files.filter((f) => f.unit === unitKey);
  for (const f of rows) {
    const landed = path.join(root, f.path);
    if (!existsSync(landed)) throw new Error(`dry run: extraction did not produce ${f.path}.`);
    const got = await sha256File(landed);
    if (got !== f.sha256) throw new Error(`dry run: file ${f.path} hash mismatch (got ${got}, manifest says ${f.sha256}).`);
  }
  const step = installStepFor(PLATFORM, CONFIG.installRoot);
  log(`dry run OK: ${unitKey} unit of Kingmaker ${manifest.version} resolved; unit hash + all ${rows.length} file hashes verified against the manifest.`);
  log(`would extract to ${CONFIG.installRoot} and run: ${step.cmd} ${step.args.join(' ')}`);
  log('dry run: the unit installer was NOT run and no install state was written.');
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
async function diffUpdate(release, manifest, unitKey, unit, state) {
  const wanted = new Map(manifest.files.filter((f) => f.unit === unitKey).map((f) => [f.path, f]));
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
  saveState(manifest, unitKey);
  log(`updated to ${manifest.tag}; end state verified against the release manifest.`);
}

// ── Main ───────────────────────────────────────────────────────────────────────
async function main(args = process.argv.slice(2)) {
  const dryRun = args.includes('--dry-run');
  const arg = args.find((a) => !a.startsWith('--'));
  if (arg === '--version' || args.includes('--version')) {
    const s = loadState();
    console.log(s ? `${s.version} (${s.tag})` : 'not installed');
    return;
  }
  if (arg && !['install', 'update'].includes(arg)) {
    console.error('usage: kingmaker [install|update] [--dry-run] | kingmaker --version  (no argument = install or update, as needed)');
    process.exit(2);
  }
  const unitKey = unitKeyFor(PLATFORM);
  log(`resolving the latest Kingmaker release (${PLATFORM} → ${unitKey} unit)…`);
  const { release, manifest } = await resolveLatest();
  const unit = manifest.units?.[unitKey];
  if (!unit) {
    fail(`release ${manifest.tag ?? manifest.version} carries no ${unitKey} unit — nothing to install on ${PLATFORM}. Nothing was installed.`, 3);
  }
  log(`latest is ${manifest.tag}.`);

  // Two-key gate (item 14): a device-bound release installs only where the
  // Launcher's carried hash matches — checked before any part is fetched.
  const binding = bindingGate({ deviceRecord: loadDeviceRecord(), manifest });
  log(binding.mode === 'device'
    ? `device binding verified against the launcher record (${binding.deviceId}).`
    : 'release-wide build (no per-device binding).');

  if (dryRun) {
    await dryRunInstall(release, manifest, unitKey, unit);
    rmSync(WORK_DIR, { recursive: true, force: true });
    return;
  }
  const state = loadState();
  if (state && existsSync(CONFIG.installRoot)) {
    await diffUpdate(release, manifest, unitKey, unit, state);
  } else {
    await freshInstall(release, manifest, unitKey, unit);
  }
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
    // never printed, logged, or written.
    const spec = await commandSpecFromInvocation(process.argv.slice(2));
    if (spec) {
      const argv = specArgvForPackage(spec, '@ronininc/kingmaker');
      log('running the install under Scripture Armor\u2019s shield (sealed command; the command is never shown).');
      await main(argv);
      return;
    }
    await main();
  })().catch((err) => fail(`failed: ${err.message}`));
}
