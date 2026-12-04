// FIRST-RUN NODE INSTALLER — Electron-free engine behind the per-node install pop-ups.
//
// Operator (2026-09-28): "standard install pop-ups for each node to confirm and download; then once fully
// downloaded Solomon is usable." Each node in installer/nodes.json (voice, local brain, knowledge, God's Eye,
// research, Titan, CodeGen) is offered on its own: name, what it does, size, licence, source, Install / Skip.
// Nothing installs without that click.
//
// Rules this module enforces:
//   • EVENTS, NOT POLLING — progress is emitted from data arrival (download chunks, `ollama pull` NDJSON lines,
//     child-process output). There is no timer anywhere in this file.
//   • SHA-256 — every download is hashed while it streams and compared before it is moved into place. A
//     mismatch is quarantined as <dest>.sha-mismatch (kept, never trusted). A step whose manifest checksum is
//     "PENDING" cannot be verified: the pop-up SAYS so, and the node installs only with acceptUnverified.
//   • RESUME — an interrupted download keeps <dest>.part and continues with an HTTP Range request.
//   • OPEN-SOURCE PROGRAMS INSTALL DIRECTLY (operator change 2026-09-29) — Ollama, Blender, Godot, OpenSCAD,
//     FreeCAD are downloaded in-app from the publisher's OFFICIAL release URL only (allowlist below — any other
//     host is rejected at manifest load AND after redirects), pinned to a version, verified against the
//     publisher's own checksum file, and unpacked WITHOUT admin rights into the Solomon tools dir
//     (desktop/managed-tools.mjs). A system install always wins and is never replaced.
//   • DEVICE-AWARE CHOICES — each node's options are ranked for THIS Mac (desktop/device-probe.mjs): exactly
//     one is marked Recommended; anything that will not fit (RAM, CPU architecture, Rosetta, free disk) is
//     shown disabled with the reason. The operator may pick several or none.
//   • NO KEYS — the manifest is scanned for anything credential-shaped and rejected if found. Keys reach the
//     encrypted vault only through the API-key handoff (desktop/key-handoff.mjs).
//   • NEVER DELETES — a file that would be replaced is renamed aside; a DIRTY knowledge index chosen for a
//     fresh download is MOVED into ~/Solomon-Archive/<date>/ by the injected archiver.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { installArchive, managedToolsRoot, registerTool, resolveTool as resolveManagedTool, stripQuarantineOwned, TOOLS as MANAGED_TOOLS } from './managed-tools.mjs';

export const INSTALLER_SCHEMA = 'solomon.installer-nodes/v1';
export const BONDS = Object.freeze(['voice', 'brain', 'knowledge', 'eyes', 'hands']);
const STEP_KINDS = new Set(['download', 'tool', 'ollama', 'program', 'choice', 'knowledge', 'script', 'detect']);
const HEX128 = /^[0-9a-f]{128}$/;
const ARCHIVE_FORMATS = new Set(['dmg', 'zip', 'tgz']);
const HEX64 = /^[0-9a-f]{64}$/;
const NON_HASH_MARKERS = new Set(['PENDING', 'GIT_PINNED', 'NONE_NEEDED']);
const RESOLVED = new Set(['installed', 'skipped']);

// ── manifest ────────────────────────────────────────────────────────────────────────────────────
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /[?&](api_?key|access_token|token|key)=[^&"\s]{8,}/i,
  /"(api[_-]?key|apiKey|secret|password|token|bearer|authorization)"\s*:/i, /\bBearer\s+[A-Za-z0-9._-]{12,}/,
];
/** Anything credential-shaped in a manifest (or any text) → list of matched pattern sources. */
export function scanForSecrets(text) {
  return SECRET_PATTERNS.filter((re) => re.test(String(text))).map((re) => re.source);
}

// ── official sources only ─────────────────────────────────────────────────────────────────────────
/** Publisher release locations. A download URL must start with one of these (host + path prefix). */
export const OFFICIAL_SOURCES = Object.freeze([
  { host: 'github.com', paths: ['/ollama/ollama/releases/download/', '/godotengine/godot/releases/download/', '/FreeCAD/FreeCAD/releases/download/', '/k2-fsa/sherpa-onnx/releases/download/'] },
  { host: 'download.blender.org', paths: ['/release/'] },
  { host: 'files.openscad.org', paths: ['/'] },
  { host: 'huggingface.co', paths: ['/ggerganov/whisper.cpp/resolve/', '/ggml-org/whisper-vad/resolve/'] },
]);
/** CDNs the official hosts redirect to (GitHub release assets, Hugging Face LFS/Xet). */
export const OFFICIAL_REDIRECT_SUFFIXES = Object.freeze(['.githubusercontent.com', '.hf.co', '.huggingface.co', 'download.blender.org']);
export function isOfficialUrl(url) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  return OFFICIAL_SOURCES.some((s) => s.host === u.hostname && s.paths.some((p) => u.pathname.startsWith(p)));
}
export function isOfficialFinalUrl(url) {
  if (!url) return true; // no redirect information (e.g. a test double) — the request URL was already checked
  if (isOfficialUrl(url)) return true;
  let u; try { u = new URL(String(url)); } catch { return false; }
  return u.protocol === 'https:' && OFFICIAL_REDIRECT_SUFFIXES.some((sfx) => u.hostname === sfx.replace(/^\./, '') || u.hostname.endsWith(sfx));
}

// ── device-aware options ────────────────────────────────────────────────────────────────────────
const GB = 1e9;
/** Can THIS device run the option? → { fits, reason } (reason names the limit and this Mac's value). */
/** A download built for macOS only (a .dmg, or a macos/darwin build in the file name). */
export function macOnlyArtifact(url) {
  let file = '';
  try { file = new URL(String(url)).pathname.split('/').pop() ?? ''; } catch { return false; }
  return /\.dmg$/i.test(file) || /(^|[-_.])(macos|darwin|osx)([-_.]|$)/i.test(file);
}
export function fitCheck(opt, device) {
  const r = opt.requires ?? {};
  if (!device) return { fits: true, reason: null };
  if (device.platform && device.platform !== 'darwin' && opt.url && macOnlyArtifact(opt.url)) {
    return { fits: false, reason: `macOS download — this device runs ${device.platform}; install it with the system package manager instead` };
  }
  if (Array.isArray(r.arch) && r.arch.length && !r.arch.includes(device.arch)) {
    return { fits: false, reason: `built for ${r.arch.join('/')} — this Mac is ${device.arch}` };
  }
  if (r.rosetta && device.appleSilicon && !device.rosetta) return { fits: false, reason: 'needs Rosetta 2 on Apple silicon (softwareupdate --install-rosetta)' };
  if (Number.isFinite(r.minRamGB) && device.ramGB < r.minRamGB) {
    return { fits: false, reason: `too large for this device — needs ≥ ${r.minRamGB} GB RAM, this Mac has ${device.ramGB} GB` };
  }
  const needDisk = Number.isFinite(r.minDiskBytes) ? r.minDiskBytes : Math.ceil((opt.bytes ?? 0) * 1.2);
  if (Number.isFinite(device.freeDiskBytes) && device.freeDiskBytes != null && needDisk > device.freeDiskBytes) {
    return { fits: false, reason: `not enough free disk — needs ${formatBytes(needDisk)}, ${formatBytes(device.freeDiskBytes)} free` };
  }
  return { fits: true, reason: null };
}
const inBand = (band, ram) => Array.isArray(band) && ram >= band[0] && ram < band[1];
/**
 * Rank a choice's options for this device. Exactly ONE option is Recommended (when anything fits): the first
 * fitting option whose recommendRamGB band contains this Mac's RAM, else the first fitting option.
 */
export function rankOptions(options, device) {
  const ranked = options.map((o) => ({ ...o, ...fitCheck(o, device) }));
  const ram = device?.ramGB ?? 0;
  const pick = ranked.find((o) => o.fits && inBand(o.recommendRamGB, ram)) ?? ranked.find((o) => o.fits) ?? null;
  return ranked.map((o) => ({ ...o, recommended: pick != null && o.id === pick.id }));
}

export function validateInstallerManifest(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['manifest is not an object'];
  if (m.schema !== INSTALLER_SCHEMA) errors.push(`schema must be ${INSTALLER_SCHEMA}`);
  if (!Array.isArray(m.nodes) || !m.nodes.length) errors.push('nodes[] required');
  const secrets = scanForSecrets(JSON.stringify(m));
  if (secrets.length) errors.push(`manifest contains credential-shaped content (${secrets.join(', ')}) — keys go through the API-key handoff, never a manifest`);
  const ids = new Set();
  for (const [i, n] of (m.nodes ?? []).entries()) {
    const at = `nodes[${i}]${n?.id ? `(${n.id})` : ''}`;
    if (!n || typeof n.id !== 'string' || !/^[a-z0-9-]+$/.test(n.id)) { errors.push(`${at}.id invalid`); continue; }
    if (ids.has(n.id)) errors.push(`${at} duplicate id`);
    ids.add(n.id);
    for (const k of ['name', 'what', 'licence', 'source']) if (typeof n[k] !== 'string' || !n[k].trim()) errors.push(`${at}.${k} required`);
    if (!BONDS.includes(n.bond)) errors.push(`${at}.bond must be one of ${BONDS.join('/')}`);
    if (!(Number.isFinite(n.sizeBytes) && n.sizeBytes >= 0)) errors.push(`${at}.sizeBytes must be a number ≥ 0`);
    if (!Array.isArray(n.steps) || !n.steps.length) { errors.push(`${at}.steps[] required`); continue; }
    for (const [j, s] of n.steps.entries()) {
      const st = `${at}.steps[${j}]`;
      if (!s || typeof s.id !== 'string') { errors.push(`${st}.id required`); continue; }
      if (!STEP_KINDS.has(s.kind)) { errors.push(`${st}.kind unknown (${s.kind})`); continue; }
      const shaOk = (v) => HEX64.test(String(v)) || NON_HASH_MARKERS.has(v);
      if (s.kind === 'download') {
        if (!/^https:\/\//.test(String(s.url))) errors.push(`${st}.url must be https`);
        else if (!isOfficialUrl(s.url)) errors.push(`${st}.url is not an official publisher release location (${new URL(s.url).hostname})`);
        if (!(Number.isInteger(s.bytes) && s.bytes > 0)) errors.push(`${st}.bytes must be a positive integer`);
        if (!(HEX64.test(String(s.sha256)) || s.sha256 === 'PENDING')) errors.push(`${st}.sha256 must be 64-hex or "PENDING"`);
        if (typeof s.dest !== 'string') errors.push(`${st}.dest required`);
      } else if (s.kind === 'ollama') {
        if (typeof s.model !== 'string') errors.push(`${st}.model required`);
        if (!(HEX64.test(String(s.sha256)) || s.sha256 === 'PENDING')) errors.push(`${st}.sha256 must be 64-hex or "PENDING"`);
      } else if (s.kind === 'program') {
        errors.push(...validateProgram(s, st));
      } else if (s.kind === 'choice') {
        if (!Array.isArray(s.options) || !s.options.length) errors.push(`${st}.options[] required`);
        const oids = new Set();
        for (const [k, o] of (s.options ?? []).entries()) {
          const ot = `${st}.options[${k}]${o?.id ? `(${o.id})` : ''}`;
          if (!o || typeof o.id !== 'string' || oids.has(o.id)) { errors.push(`${ot}.id missing or duplicate`); continue; }
          oids.add(o.id);
          if (typeof o.licence !== 'string' || !o.licence) errors.push(`${ot}.licence required`);
          if (!(Number.isInteger(o.bytes) && o.bytes > 0)) errors.push(`${ot}.bytes must be a positive integer`);
          if (o.recommendRamGB != null && !(Array.isArray(o.recommendRamGB) && o.recommendRamGB.length === 2)) errors.push(`${ot}.recommendRamGB must be [min, max)`);
          if (o.kind === 'ollama-model') {
            if (typeof o.model !== 'string') errors.push(`${ot}.model required`);
            if (!(HEX64.test(String(o.sha256)) || o.sha256 === 'PENDING')) errors.push(`${ot}.sha256 must be 64-hex or "PENDING"`);
          } else if (o.kind === 'program') errors.push(...validateProgram(o, ot));
          else errors.push(`${ot}.kind must be ollama-model or program`);
        }
      } else if (s.kind === 'script') {
        if (typeof s.script !== 'string' || /[/\\]/.test(s.script)) errors.push(`${st}.script must be a bare file name in the scripts dir`);
        if (!shaOk(s.sha256)) errors.push(`${st}.sha256 marker invalid`);
      } else if (s.kind === 'detect') {
        if (!Array.isArray(s.candidates) || !s.candidates.length) errors.push(`${st}.candidates[] required`);
        if (!/^https:\/\//.test(String(s.installUrl))) errors.push(`${st}.installUrl must be https`);
      } else if (s.kind === 'tool') {
        if (typeof s.tool !== 'string' || !Array.isArray(s.args)) errors.push(`${st}.tool + args required`);
        if (!shaOk(s.sha256)) errors.push(`${st}.sha256 marker invalid`);
      }
    }
    if (n.prerequisite && !/^https:\/\//.test(String(n.prerequisite.installUrl))) errors.push(`${at}.prerequisite.installUrl must be https`);
  }
  return errors;
}

function validateProgram(o, at) {
  const errors = [];
  if (!MANAGED_TOOLS[o.tool]) errors.push(`${at}.tool must be one of ${Object.keys(MANAGED_TOOLS).join('/')}`);
  if (typeof o.version !== 'string' || !o.version) errors.push(`${at}.version (pinned) required`);
  if (!ARCHIVE_FORMATS.has(o.format)) errors.push(`${at}.format must be dmg/zip/tgz`);
  if (!/^https:\/\//.test(String(o.url))) errors.push(`${at}.url must be https`);
  else if (!isOfficialUrl(o.url)) errors.push(`${at}.url is not an official publisher release location (${new URL(o.url).hostname})`);
  const sha = o.sha256 ?? null; const sha512 = o.sha512 ?? null;
  if (!(HEX64.test(String(sha)) || HEX128.test(String(sha512)) || sha === 'PENDING')) errors.push(`${at} needs the publisher's sha256 / sha512, or "PENDING"`);
  if (typeof o.licence !== 'string' || !o.licence) errors.push(`${at}.licence required`);
  if (!(Number.isInteger(o.bytes) && o.bytes > 0)) errors.push(`${at}.bytes must be a positive integer`);
  return errors;
}

export function loadInstallerManifest(file) {
  const m = JSON.parse(readFileSync(file, 'utf8'));
  const errors = validateInstallerManifest(m);
  if (errors.length) throw new Error(`installer manifest invalid: ${errors.join('; ')}`);
  return m;
}

export function expandVars(str, vars) {
  return String(str).replace(/\$\{([a-zA-Z]+)\}/g, (_, k) => {
    if (vars[k] == null) throw new Error(`installer var \${${k}} is not defined`);
    return vars[k];
  });
}

export function defaultInstallerVars({ env = process.env, home = env.HOME ?? homedir(), voiceRuntime = '', scripts = '', tmp = join(tmpdir(), 'solomon-installer') } = {}) {
  return {
    modelRoot: env.SOLOMON_MODEL_ROOT || join(home, '.solomon', 'models'),
    upstreamRoot: env.SOLOMON_UPSTREAM_ROOT || join(home, '.solomon', 'upstreams'),
    fluidModels: env.SOLOMON_KOKORO_ANE_MODEL_ROOT || join(home, '.cache', 'fluidaudio', 'Models'),
    voiceRuntime, scripts, tmp, home,
  };
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

/** How a step's bytes are proven. */
export function stepVerification(step, choice = null) {
  const sha = choice?.sha256 ?? step.sha256;
  if (step.kind === 'detect') return 'NONE_NEEDED';
  if (step.kind === 'knowledge') return 'KB_VERIFY';
  if (sha === 'GIT_PINNED') return 'GIT_PINNED';
  if (sha === 'NONE_NEEDED') return 'NONE_NEEDED';
  if (step.kind === 'program' && HEX128.test(String(step.sha512 ?? ''))) return 'SHA512';
  if (HEX64.test(String(sha))) return step.kind.startsWith('ollama') ? 'OLLAMA_DIGEST' : 'SHA256';
  if (step.kind === 'choice') return 'PER_OPTION';
  return 'UNVERIFIED';
}

/** The pop-up content for one node — plain data the renderer paints. */
export function nodePopup(node, extra = {}) {
  const steps = node.steps.map((s) => ({ id: s.id, kind: s.kind, label: s.label ?? s.id, licence: s.licence ?? null, verification: stepVerification(s), note: s.verification ?? null, version: s.version ?? null }));
  const choiceStep = node.steps.find((s) => s.kind === 'choice');
  const ranked = choiceStep ? rankOptions(choiceStep.options, extra.device ?? null) : null;
  const selected = new Set(extra.selections ?? (ranked ? ranked.filter((o) => o.recommended).map((o) => o.id) : []));
  const unverified = [
    ...steps.filter((s) => s.verification === 'UNVERIFIED'),
    ...(ranked ?? []).filter((o) => selected.has(o.id) && stepVerification(o) === 'UNVERIFIED').map((o) => ({ label: o.label ?? o.id })),
  ];
  return {
    id: node.id, name: node.name, bond: node.bond, what: node.what, licence: node.licence, source: node.source,
    sizeBytes: node.sizeBytes, sizeText: node.sizeBytes ? `${node.sizeApprox ? '≈ ' : ''}${formatBytes(node.sizeBytes)}` : 'nothing to download',
    sizeNote: node.sizeNote ?? null,
    steps,
    unverified: unverified.map((s) => s.label),
    warning: unverified.length
      ? `Cannot be verified: ${unverified.map((s) => s.label).join(', ')} — no pinned SHA-256 exists for ${unverified.length === 1 ? 'it' : 'them'}. Install only if you trust the source.`
      : null,
    actions: unverified.length ? ['install-unverified', 'skip'] : ['install', 'skip'],
    choiceLabel: choiceStep?.label ?? null,
    options: ranked ? ranked.map((o) => ({
      id: o.id, kind: o.kind, label: o.label ?? o.model ?? o.id, version: o.version ?? o.model ?? null, sizeText: formatBytes(o.bytes), licence: o.licence,
      note: o.note ?? '', verification: stepVerification(o), recommended: o.recommended, fits: o.fits, reason: o.reason,
      present: extra.present?.[o.id] ?? null,
    })) : null,
    device: extra.deviceText ?? null,
    prerequisite: node.prerequisite ? { name: node.prerequisite.name, installUrl: node.prerequisite.installUrl, present: extra.prerequisitePresent ?? null } : null,
    detect: extra.detect ?? null,
    kb: extra.kb ?? null,
    sections: extra.sections ?? null,
  };
}

// ── engine ──────────────────────────────────────────────────────────────────────────────────────
export function createNodeInstaller({
  manifest,
  stateFile,
  vars = defaultInstallerVars(),
  fetchImpl = globalThis.fetch,
  spawnImpl = nodeSpawn,
  resolveTool = () => null,
  scriptsDir = vars.scripts,
  nodeBin = process.execPath,
  childEnv = process.env,
  verifyKnowledge = async () => ({ verdict: 'UNKNOWN', action: 'KEEP', findings: [], notes: ['no verifier wired'] }),
  provisionKnowledge = async () => ({ ok: false, reason: 'no provisioner wired' }),
  archiveKnowledgeIndex = async () => ({ ok: false, reason: 'no archiver wired' }),
  knowledgeSections = () => [],
  emit = () => {},
  now = () => new Date().toISOString(),
  exists = existsSync,
  device = null,
  deviceText = null,
  toolsRoot = managedToolsRoot(),
  resolveProgram = (tool) => resolveManagedTool(tool, { root: toolsRoot }),
  unpackProgram = (args) => installArchive(args),
  stripQuarantine = (args) => stripQuarantineOwned(args),
  freeBytes = (p) => { try { const s = statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { return null; } },
  ensureOllama = async () => ({ ok: true }),
} = {}) {
  const errors = validateInstallerManifest(manifest);
  if (errors.length) throw new Error(`installer manifest invalid: ${errors.join('; ')}`);
  const nodes = new Map(manifest.nodes.map((n) => [n.id, n]));
  const controllers = new Map();
  let state = loadState();

  function loadState() {
    try { const s = JSON.parse(readFileSync(stateFile, 'utf8')); if (s && s.nodes) return s; } catch { /* first run */ }
    return { version: 1, createdAt: null, completedAt: null, nodes: {} };
  }
  function save() {
    try { mkdirSync(dirname(stateFile), { recursive: true }); writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8'); } catch { /* advisory */ }
  }
  function nodeState(id) { return state.nodes[id] ?? { state: 'pending' }; }
  function setNode(id, patch) {
    state.nodes[id] = { ...nodeState(id), ...patch, at: now() };
    if (!state.createdAt) state.createdAt = now();
    const all = manifest.nodes.every((n) => RESOLVED.has(nodeState(n.id).state));
    if (all && !state.completedAt) state.completedAt = now();
    save();
    send({ id, phase: 'state', state: state.nodes[id].state, node: summary(nodes.get(id)) });
  }
  function send(event) { try { emit({ type: 'installer', at: now(), ...event }); } catch { /* presentation only */ } }
  function summary(n) {
    const s = nodeState(n.id);
    return { id: n.id, name: n.name, bond: n.bond, state: s.state, verified: s.verified ?? null, detail: s.detail ?? null, warning: s.warning ?? null, choice: s.choice ?? null };
  }

  function status() {
    const list = manifest.nodes.map(summary);
    return {
      firstRun: !state.completedAt,
      complete: list.every((n) => RESOLVED.has(n.state)),
      pending: list.filter((n) => !RESOLVED.has(n.state)).map((n) => n.id),
      nodes: list,
      bonds: Object.fromEntries(BONDS.map((b) => [b, list.filter((n) => n.bond === b).some((n) => n.state === 'installed')])),
    };
  }

  // ── probes (single reads, fired by an operator action or by opening a pop-up — never on a timer) ──
  async function ollamaPresent(endpoint) {
    try { const r = await fetchImpl(`${endpoint}/api/version`, { signal: AbortSignal.timeout(2_000) }); return r.ok; } catch { return false; }
  }
  async function ollamaDigest(endpoint, model) {
    try {
      const r = await fetchImpl(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(5_000) });
      const j = await r.json();
      const m = (j.models ?? []).find((x) => x.name === model || x.model === model);
      return m ? String(m.digest ?? '') : null;
    } catch { return null; }
  }
  function detectStep(step) {
    const found = step.candidates.map((c) => expandVars(c, vars)).find((c) => exists(c)) ?? null;
    return { id: step.id, label: step.label, found, installUrl: step.installUrl };
  }

  async function popup(id) {
    const n = nodes.get(id);
    if (!n) return null;
    const extra = {};
    if (n.prerequisite?.kind === 'ollama') extra.prerequisitePresent = await ollamaPresent(n.prerequisite.endpoint);
    const det = n.steps.filter((s) => s.kind === 'detect');
    if (det.length) extra.detect = det.map(detectStep);
    if (n.steps.some((s) => s.kind === 'knowledge')) extra.sections = knowledgeSections();
    const kb = nodeState(id).kb;
    if (kb) extra.kb = kb;
    extra.device = device;
    extra.deviceText = deviceText;
    const choice = n.steps.find((s) => s.kind === 'choice');
    if (choice) {
      extra.present = {};
      for (const o of choice.options) if (o.kind === 'program') { const r = resolveProgram(o.tool); if (r?.path) extra.present[o.id] = { source: r.source, path: r.path, version: r.version ?? null }; }
    }
    return { ...nodePopup(n, extra), state: nodeState(id).state };
  }

  // ── step runners ──────────────────────────────────────────────────────────────────────────────
  async function hashExisting(file) {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(file)) h.update(chunk);
    return h;
  }
  const hex = async (file) => (await hashExisting(file)).digest('hex');
  const aside = (file, tag) => { const to = `${file}.${tag}-${Date.now()}`; renameSync(file, to); return to; };

  async function runDownload(node, step, signal) {
    if (device?.platform && device.platform !== 'darwin' && macOnlyArtifact(step.url)) {
      return { ok: false, code: 'DOES_NOT_FIT', detail: `macOS download — this device runs ${device.platform}; install it with the system package manager instead` };
    }
    const dest = expandVars(step.dest, vars);
    const verifiable = HEX64.test(step.sha256);
    // 1) already sealed inside the signed app?
    for (const cand of (step.bundled ?? []).map((b) => expandVars(b, vars))) {
      if (!cand || !exists(cand)) continue;
      const st = statSync(cand);
      if (st.isDirectory()) return { ok: true, verified: true, detail: `bundled in the signed app (${cand})`, source: 'bundled' };
      if (verifiable && (await hex(cand)) === step.sha256) return { ok: true, verified: true, detail: 'bundled in the app, SHA-256 matches', source: 'bundled' };
    }
    // 2) already downloaded?
    if (exists(dest) && statSync(dest).isFile()) {
      if (verifiable && (await hex(dest)) === step.sha256) { await maybeExtract(step, dest); return { ok: true, verified: true, detail: 'already present, SHA-256 matches', source: 'present' }; }
      if (!verifiable) return { ok: true, verified: false, detail: 'already present — unverified (no pinned checksum)', source: 'present' };
      aside(dest, 'replaced'); // wrong bytes: keep them aside, never overwrite silently
    }
    // 3) download (resumable, verified)
    return fetchToFile(node, step.id, { url: step.urlOverrideEnv && childEnv[step.urlOverrideEnv] ? childEnv[step.urlOverrideEnv] : step.url, bytes: step.bytes, algo: 'sha256', expected: step.sha256, dest, extract: step }, signal);
  }

  /** Resumable download → hash while streaming → verify → move into place. Official hosts only (post-redirect too). */
  async function fetchToFile(node, stepId, { url, bytes, algo = 'sha256', expected, dest, extract = null }, signal) {
    if (!isOfficialUrl(url)) return { ok: false, code: 'NOT_OFFICIAL_SOURCE', detail: `refused: ${url} is not an official publisher release location` };
    const verifiable = algo === 'sha512' ? HEX128.test(String(expected)) : HEX64.test(String(expected));
    mkdirSync(dirname(dest), { recursive: true });
    const free = freeBytes(dirname(dest));
    const need = Math.ceil(bytes * 1.1);
    if (free != null && free < need) return { ok: false, code: 'INSUFFICIENT_DISK', detail: `needs ${formatBytes(need)} free, ${formatBytes(free)} available` };
    const part = `${dest}.part`;
    let start = exists(part) ? statSync(part).size : 0;
    if (start > bytes) { aside(part, 'stale'); start = 0; }
    const hashPart = async () => { const h = createHash(algo); for await (const c of createReadStream(part)) h.update(c); return h; };
    let hash = start > 0 ? await hashPart() : createHash(algo);
    let received = start;
    let lastPct = -1;
    const progress = () => {
      const pct = Math.min(100, Math.floor((received / bytes) * 100));
      if (pct !== lastPct) { lastPct = pct; send({ id: node.id, step: stepId, phase: 'downloading', receivedBytes: received, totalBytes: bytes, percent: pct, resumedFrom: start || undefined }); }
    };
    if (start < bytes) {
      const res = await fetchImpl(url, { redirect: 'follow', signal, headers: start > 0 ? { Range: `bytes=${start}-` } : {} });
      if (!isOfficialFinalUrl(res.url)) return { ok: false, code: 'NOT_OFFICIAL_SOURCE', detail: `refused: redirected to ${new URL(res.url).hostname}, not an official host` };
      if (res.status === 416 && start > 0) { /* server says nothing left — the part is whole */ }
      else if (!(res.ok || res.status === 206) || !res.body) return { ok: false, code: 'HTTP_ERROR', detail: `HTTP ${res.status} from ${new URL(url).host}` };
      else {
        const append = start > 0 && res.status === 206;
        if (!append) { received = 0; start = 0; hash = createHash(algo); }
        const ws = createWriteStream(part, { flags: append ? 'a' : 'w' });
        try {
          progress();
          for await (const chunk of Readable.fromWeb(res.body)) {
            hash.update(chunk);
            received += chunk.length;
            if (!ws.write(chunk)) await once(ws, 'drain');
            progress();
          }
        } catch (e) {
          ws.end();
          await once(ws, 'close').catch(() => {}); // flush what arrived so a resume starts from real bytes
          if (signal?.aborted) return { ok: false, code: 'CANCELLED', detail: `paused at ${formatBytes(received)} — resumes from here` };
          return { ok: false, code: 'DOWNLOAD_FAILED', detail: String(e?.message ?? e).slice(0, 160) };
        }
        ws.end();
        await once(ws, 'close');
      }
    }
    return finishDownload(node, { id: stepId, bytes, sha256: verifiable ? expected : 'PENDING', algo, extract: extract?.extract }, part, dest, hash.digest('hex'), received, verifiable);
  }

  async function finishDownload(node, step, part, dest, digest, received, verifiable = HEX64.test(String(step.sha256))) {
    send({ id: node.id, step: step.id, phase: 'verifying', receivedBytes: received, totalBytes: step.bytes, percent: 100 });
    if (received !== step.bytes) {
      aside(part, 'size-mismatch');
      return { ok: false, code: 'SIZE_MISMATCH', detail: `got ${received} bytes, manifest says ${step.bytes}` };
    }
    const algoName = (step.algo ?? 'sha256').toUpperCase().replace('SHA', 'SHA-');
    if (verifiable && digest !== step.sha256) {
      renameSync(part, `${dest}.sha-mismatch`);
      return { ok: false, code: 'SHA_MISMATCH', detail: `${algoName} ${digest.slice(0, 16)}… ≠ expected ${String(step.sha256).slice(0, 16)}… — quarantined as ${dest}.sha-mismatch` };
    }
    renameSync(part, dest);
    await maybeExtract(step, dest);
    return verifiable
      ? { ok: true, verified: true, detail: `downloaded, ${algoName} verified (${digest.slice(0, 12)}…)`, source: 'download' }
      : { ok: true, verified: false, detail: `downloaded — UNVERIFIED (no pinned checksum; got ${digest.slice(0, 12)}…)`, source: 'download' };
  }

  async function maybeExtract(step, dest) {
    if (!step.extract) return;
    const to = expandVars(step.extract.to, vars);
    mkdirSync(to, { recursive: true });
    const code = await runChild('tar', ['xjf', dest, '-C', to], {}, () => {});
    if (code !== 0) throw new Error(`extract failed (${code})`);
  }

  function runChild(cmd, args, opts, onLine, signal) {
    return new Promise((resolveP) => {
      let child;
      try { child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }); } catch { resolveP(-1); return; }
      const onAbort = () => { try { child.kill('SIGTERM'); } catch { /* gone */ } };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      let buf = '';
      const feed = (d) => { buf += String(d); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); } };
      child.stdout?.on('data', feed);
      child.stderr?.on('data', feed);
      child.once('error', () => resolveP(-1));
      child.once('close', (code) => { if (buf.trim()) onLine(buf.trim()); signal?.removeEventListener?.('abort', onAbort); resolveP(code ?? -1); });
    });
  }

  async function runScript(node, step, signal) {
    const file = join(scriptsDir ?? '', step.script);
    if (!scriptsDir || !exists(file)) return { ok: false, code: 'SCRIPT_MISSING', detail: `${step.script} is not staged in this build` };
    let lines = 0;
    const code = await runChild(nodeBin, [file, ...(step.args ?? [])], { env: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' } }, (line) => {
      lines += 1;
      send({ id: node.id, step: step.id, phase: 'working', line: line.slice(0, 200), lines });
    }, signal);
    if (signal?.aborted) return { ok: false, code: 'CANCELLED', detail: 'stopped' };
    return code === 0
      ? { ok: true, verified: step.sha256 === 'GIT_PINNED' || step.sha256 === 'NONE_NEEDED', detail: step.sha256 === 'GIT_PINNED' ? 'installed at the pinned commit' : 'done' }
      : { ok: false, code: 'SCRIPT_FAILED', detail: `${step.script} exited ${code}` };
  }

  async function runTool(node, step, signal) {
    const present = (step.present ?? []).map((p) => expandVars(p, vars));
    if (present.length && present.every((p) => exists(p))) return { ok: true, verified: HEX64.test(step.sha256), detail: 'already present — unverified (no pinned checksum)', source: 'present' };
    const tool = resolveTool(step.tool);
    if (!tool || !exists(tool)) return { ok: false, code: 'TOOL_MISSING', detail: `${step.tool} is not in this build's voice runtime` };
    mkdirSync(vars.tmp, { recursive: true });
    let lines = 0;
    const code = await runChild(tool, step.args.map((a) => expandVars(a, vars)), {}, (line) => {
      lines += 1;
      const m = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(line);
      send({ id: node.id, step: step.id, phase: 'downloading', line: line.slice(0, 200), percent: m ? Math.min(100, Math.floor(Number(m[1]))) : undefined, lines });
    }, signal);
    if (signal?.aborted) return { ok: false, code: 'CANCELLED', detail: 'stopped' };
    if (code !== 0) return { ok: false, code: 'TOOL_FAILED', detail: `${step.tool} exited ${code}` };
    if (present.length && !present.every((p) => exists(p))) return { ok: false, code: 'NOT_PRESENT_AFTER', detail: 'the tool finished but the model folders are missing' };
    return { ok: true, verified: false, detail: 'downloaded by FluidAudio — UNVERIFIED (no pinned checksum)' };
  }

  async function runOllama(node, step, signal, choice) {
    const endpoint = node.prerequisite?.endpoint ?? 'http://127.0.0.1:11434';
    const model = choice?.model ?? step.model;
    const want = choice?.sha256 ?? step.sha256;
    const total = choice?.bytes ?? step.bytes ?? 0;
    const have = await ollamaDigest(endpoint, model);
    if (have && HEX64.test(want) && have === want) return { ok: true, verified: true, detail: `${model} already present, digest matches`, source: 'present' };
    let res;
    try {
      res = await fetchImpl(`${endpoint}/api/pull`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true }) });
    } catch (e) {
      return { ok: false, code: signal?.aborted ? 'CANCELLED' : 'OLLAMA_UNREACHABLE', detail: String(e?.message ?? e).slice(0, 160) };
    }
    if (!res.ok || !res.body) return { ok: false, code: 'OLLAMA_PULL_FAILED', detail: `HTTP ${res.status}` };
    let buf = '';
    let last = -1;
    let failed = null;
    try {
      for await (const chunk of Readable.fromWeb(res.body)) {
        buf += Buffer.from(chunk).toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let j; try { j = JSON.parse(line); } catch { continue; }
          if (j.error) failed = String(j.error);
          const pct = j.total ? Math.floor((Number(j.completed ?? 0) / Number(j.total)) * 100) : undefined;
          if (pct !== last || j.status === 'success') {
            last = pct;
            send({ id: node.id, step: step.id, phase: 'downloading', line: j.status, percent: pct, receivedBytes: j.completed, totalBytes: j.total ?? total });
          }
        }
      }
    } catch (e) {
      return { ok: false, code: signal?.aborted ? 'CANCELLED' : 'OLLAMA_PULL_FAILED', detail: String(e?.message ?? e).slice(0, 160) };
    }
    if (failed) return { ok: false, code: 'OLLAMA_PULL_FAILED', detail: failed.slice(0, 160) };
    send({ id: node.id, step: step.id, phase: 'verifying', percent: 100 });
    const after = await ollamaDigest(endpoint, model);
    if (!after) return { ok: false, code: 'NOT_PRESENT_AFTER', detail: `${model} not listed by Ollama after the pull` };
    if (HEX64.test(want) && after !== want) {
      return { ok: true, verified: false, detail: `${model} installed; Ollama verified its layers, but the manifest digest ${after.slice(0, 12)}… differs from the pinned ${want.slice(0, 12)}… (the upstream tag moved)`, warning: 'UPSTREAM_TAG_CHANGED' };
    }
    return { ok: true, verified: HEX64.test(want), detail: `${model} pulled; layers verified by Ollama, digest ${after.slice(0, 12)}… matches` };
  }

  async function runKnowledge(node, step, signal, opts) {
    send({ id: node.id, step: step.id, phase: 'scanning', line: 'Scanning the existing knowledge base' });
    const kb = await verifyKnowledge();
    const kbView = { verdict: kb.verdict, action: kb.action, findings: (kb.findings ?? []).slice(0, 20), notes: (kb.notes ?? []).slice(0, 8), missingSections: kb.missingSections ?? [] };
    state.nodes[node.id] = { ...nodeState(node.id), kb: kbView }; save();
    const selected = Array.isArray(opts.sections) && opts.sections.length ? opts.sections : null;
    const allMissing = kb.findings?.length && kb.findings.every((f) => f.kind === 'MISSING_SHARD') && !(kb.shards ?? []).length;
    if (kb.verdict === 'CLEAN') return { ok: true, verified: true, detail: 'existing library matches the official manifest — kept, nothing downloaded' };
    if (kb.verdict === 'UNKNOWN') return { ok: true, verified: false, detail: 'existing library kept — no difference found, but no pinned checksums exist to prove it', warning: 'KB_UNVERIFIED' };
    let decision = opts.kbDecision ?? (allMissing ? 'fresh' : null);
    if (!decision) return { ok: false, code: 'KB_DECISION', detail: kb.action === 'TOP_UP' ? 'Some sections are missing; the rest are sound. Keep them and download only the missing sections?' : 'The library differs from a fresh install. A full fresh download is recommended.', decision: { recommended: kb.action === 'TOP_UP' ? 'top-up' : 'fresh', options: ['top-up', 'fresh', 'keep'] } };
    if (decision === 'keep') return { ok: true, verified: false, detail: `kept as-is by your choice despite ${kb.findings.length} difference(s)`, warning: 'KB_KEPT_DIRTY' };
    if (decision === 'fresh' && !allMissing) {
      const moved = await archiveKnowledgeIndex();
      if (!moved?.ok) return { ok: false, code: 'KB_ARCHIVE_FAILED', detail: moved?.reason ?? 'could not move the old index aside' };
      send({ id: node.id, step: step.id, phase: 'working', line: `old index moved to ${moved.to}` });
    }
    const sections = decision === 'top-up' ? (kb.missingSections ?? []).filter((s) => !selected || selected.includes(s)) : selected;
    const result = await provisionKnowledge({ sections, signal, onProgress: (p) => send({ id: node.id, step: step.id, phase: 'downloading', percent: p.percent, line: [p.label, p.field].filter(Boolean).join(' · ') }) });
    if (signal?.aborted || result?.cancelled) return { ok: false, code: 'CANCELLED', detail: 'paused — finished sections are kept and it resumes where it stopped' };
    if (!result?.ok) return { ok: false, code: 'KB_PROVISION_FAILED', detail: result?.reason ?? result?.stage ?? 'provisioning did not complete' };
    const after = await verifyKnowledge();
    return { ok: true, verified: after.verdict === 'CLEAN', detail: `library ${decision === 'top-up' ? 'topped up' : 'installed'} — verify: ${after.verdict}`, warning: after.verdict === 'CLEAN' ? null : `KB_${after.verdict}` };
  }

  /** Install one open-source program: system copy wins → fit + disk check → official download → verify → unpack (no admin). */
  async function runProgram(node, opt, signal) {
    const have = resolveProgram(opt.tool);
    if (have?.source === 'system') return { ok: true, verified: true, detail: `${opt.label ?? opt.tool}: system install found at ${have.path} — using it, nothing downloaded`, source: 'system' };
    if (have?.source === 'managed' && have.version === opt.version) return { ok: true, verified: have.verified !== false, detail: `${opt.label ?? opt.tool} ${opt.version} already installed by Solomon`, source: 'managed' };
    const fit = fitCheck(opt, device);
    if (!fit.fits) return { ok: false, code: 'DOES_NOT_FIT', detail: fit.reason };
    const file = new URL(opt.url).pathname.split('/').pop();
    const archive = join(toolsRoot, '.downloads', file);
    const algo = HEX128.test(String(opt.sha512 ?? '')) ? 'sha512' : 'sha256';
    const expected = algo === 'sha512' ? opt.sha512 : opt.sha256;
    const got = await fetchToFile(node, opt.id, { url: opt.url, bytes: opt.bytes, algo, expected, dest: archive }, signal);
    if (!got.ok) return got;
    send({ id: node.id, step: opt.id, phase: 'working', line: `Installing ${opt.label ?? opt.tool} ${opt.version} (no admin rights needed)` });
    const inst = unpackProgram({ root: toolsRoot, tool: opt.tool, version: opt.version, archive, format: opt.format, app: opt.app, binaryRel: opt.binary, binaryName: opt.binaryName });
    if (!inst?.ok) return { ok: false, code: 'UNPACK_FAILED', detail: inst?.reason ?? 'could not unpack' };
    registerTool(toolsRoot, opt.tool, { version: opt.version, binary: inst.binary, dir: inst.dir, url: opt.url, [algo]: expected, verified: got.verified === true, licence: opt.licence });
    // Quarantine removal ONLY on what we just downloaded and verified ourselves (stripQuarantineOwned re-checks).
    if (got.verified) stripQuarantine({ root: toolsRoot, paths: [inst.dir] });
    try { unlinkSync(archive); } catch { /* the installer's own temporary download */ }
    return { ok: true, verified: got.verified === true, detail: `${opt.label ?? opt.tool} ${opt.version} installed to ${inst.dir}${got.verified ? ` — ${algo.toUpperCase()} matches the publisher's checksum` : ' — UNVERIFIED'}`, source: 'download' };
  }

  function selectedOptions(step, opts) {
    const ranked = rankOptions(step.options, device);
    const ids = Array.isArray(opts.selections) ? opts.selections : ranked.filter((o) => o.recommended).map((o) => o.id);
    return ranked.filter((o) => ids.includes(o.id));
  }

  async function runChoice(node, step, signal, opts) {
    const picked = selectedOptions(step, opts);
    if (!picked.length) return { ok: true, verified: true, detail: 'nothing selected', none: true };
    const results = [];
    let ollamaReady = false;
    for (const o of picked) {
      if (!o.fits) { results.push({ ok: false, code: 'DOES_NOT_FIT', detail: `${o.label ?? o.id}: ${o.reason}` }); break; }
      send({ id: node.id, step: o.id, phase: 'step', label: o.label ?? o.id });
      let r;
      if (o.kind === 'program') r = await runProgram(node, o, signal);
      else {
        if (!ollamaReady) {
          const up = await ensureOllama();
          if (!up?.ok) { r = { ok: false, code: 'OLLAMA_NOT_RUNNING', detail: up?.reason ?? 'Ollama is not running' }; results.push(r); break; }
          ollamaReady = true;
        }
        r = await runOllama(node, { id: o.id, model: o.model, bytes: o.bytes, sha256: o.sha256 }, signal);
      }
      results.push(r);
      if (!r.ok) break;
      send({ id: node.id, step: o.id, phase: 'step-done', detail: r.detail, verified: r.verified ?? false });
    }
    const failed = results.find((r) => !r.ok);
    if (failed) return failed;
    state.nodes[node.id] = { ...nodeState(node.id), choice: picked.map((o) => o.id) }; save();
    return { ok: true, verified: results.every((r) => r.verified), detail: results.map((r) => r.detail).join(' · '), warning: results.find((r) => r.warning)?.warning };
  }

  async function runStep(node, step, signal, opts) {
    if (step.kind === 'download') return runDownload(node, step, signal);
    if (step.kind === 'program') {
      // A runtime needed only by the choice (e.g. Ollama for models) is skipped when nothing needing it is picked.
      const choice = node.steps.find((s) => s.kind === 'choice');
      if (step.onlyIfChoiceKind && choice && !selectedOptions(choice, opts).some((o) => o.kind === step.onlyIfChoiceKind)) return { ok: true, verified: true, detail: `${step.label}: not needed for this selection`, none: true };
      return runProgram(node, step, signal);
    }
    if (step.kind === 'choice') return runChoice(node, step, signal, opts);
    if (step.kind === 'script') return runScript(node, step, signal);
    if (step.kind === 'tool') return runTool(node, step, signal);
    if (step.kind === 'ollama') return runOllama(node, step, signal);
    if (step.kind === 'detect') {
      const d = detectStep(step);
      return d.found ? { ok: true, verified: true, detail: `${step.label} found at ${d.found}` } : { ok: true, missing: true, verified: true, detail: `${step.label} not found — install it from ${step.installUrl}`, installUrl: step.installUrl };
    }
    if (step.kind === 'knowledge') return runKnowledge(node, step, signal, opts);
    return { ok: false, code: 'UNKNOWN_STEP', detail: step.kind };
  }

  async function install(id, opts = {}) {
    const node = nodes.get(id);
    if (!node) return { ok: false, reason: 'UNKNOWN_NODE' };
    if (controllers.has(id)) return { ok: false, reason: 'ALREADY_RUNNING' };
    const pop = nodePopup(node, { device, selections: opts.selections });
    if (pop.unverified.length && opts.acceptUnverified !== true) {
      return { ok: false, reason: 'UNVERIFIED_REQUIRES_CONFIRM', unverified: pop.unverified, warning: pop.warning };
    }
    if (node.prerequisite?.kind === 'ollama' && !(await ollamaPresent(node.prerequisite.endpoint))) {
      setNode(id, { state: 'needs-prerequisite', detail: `${node.prerequisite.name} is not running on this Mac`, installUrl: node.prerequisite.installUrl });
      return { ok: false, reason: 'PREREQUISITE_MISSING', installUrl: node.prerequisite.installUrl };
    }
    const ctrl = new AbortController();
    controllers.set(id, ctrl);
    setNode(id, { state: 'installing', detail: null, warning: null });
    const steps = {};
    let verified = true;
    const warnings = [];
    const missing = [];
    let didSomething = false;
    try {
      for (const step of node.steps) {
        send({ id, step: step.id, phase: 'step', label: step.label ?? step.id });
        let r;
        try { r = await runStep(node, step, ctrl.signal, opts); } catch (e) { r = { ok: false, code: 'STEP_ERROR', detail: String(e?.message ?? e).slice(0, 160) }; }
        steps[step.id] = { ok: r.ok, verified: r.verified ?? false, detail: r.detail, code: r.code ?? null };
        if (!r.ok) {
          const st = r.code === 'CANCELLED' ? 'cancelled' : r.code === 'KB_DECISION' ? 'needs-decision' : 'failed';
          setNode(id, { state: st, steps, detail: r.detail, code: r.code, decision: r.decision ?? null });
          return { ok: false, reason: r.code, detail: r.detail, decision: r.decision ?? null };
        }
        if (!r.none) didSomething = true;
        if (!r.verified) verified = false;
        if (r.warning) warnings.push(r.warning);
        if (r.missing) missing.push({ label: step.label, installUrl: r.installUrl });
        send({ id, step: step.id, phase: 'step-done', detail: r.detail, verified: r.verified ?? false });
      }
      if (!didSomething) {
        // The operator picked none of the options: the node stays dark (skipped), nothing was downloaded.
        setNode(id, { state: 'skipped', steps, detail: 'nothing selected' });
        return { ok: true, none: true, verified: true, warnings, missing };
      }
      const allDetectMissing = missing.length && missing.length === node.steps.filter((s) => s.kind === 'detect').length && node.steps.every((s) => s.kind === 'detect');
      if (allDetectMissing) {
        setNode(id, { state: 'needs-prerequisite', steps, detail: missing.map((m) => `${m.label}: ${m.installUrl}`).join(' · ') });
        return { ok: false, reason: 'PREREQUISITE_MISSING', missing };
      }
      setNode(id, { state: 'installed', steps, verified, warning: warnings[0] ?? (verified ? null : 'UNVERIFIED'), detail: missing.length ? `missing: ${missing.map((m) => m.label).join(', ')}` : null, missing });
      return { ok: true, verified, warnings, missing };
    } finally {
      controllers.delete(id);
    }
  }

  function skip(id) {
    if (!nodes.has(id)) return { ok: false, reason: 'UNKNOWN_NODE' };
    if (controllers.has(id)) return { ok: false, reason: 'RUNNING' };
    setNode(id, { state: 'skipped' });
    return { ok: true };
  }
  function cancel(id) {
    const c = controllers.get(id);
    if (!c) return { ok: false, reason: 'NOT_RUNNING' };
    c.abort();
    return { ok: true };
  }
  /** Operator pressed "Check again" (e.g. after installing Ollama) — one probe, then back to pending. */
  async function recheck(id) {
    const n = nodes.get(id);
    if (!n) return { ok: false, reason: 'UNKNOWN_NODE' };
    const pop = await popup(id);
    if (nodeState(id).state === 'needs-prerequisite') setNode(id, { state: 'pending', detail: null });
    return { ok: true, popup: pop };
  }
  function reset(id) { if (nodes.has(id) && !controllers.has(id)) { setNode(id, { state: 'pending', detail: null }); state.completedAt = null; save(); return { ok: true }; } return { ok: false }; }

  return { status, popup, install, skip, cancel, recheck, reset, get manifest() { return manifest; }, get stateFile() { return stateFile; } };
}

// ── knowledge helpers (reuse the existing provisioning scripts; per-section via their --field=<id>) ──────
/**
 * Provision the knowledge library. No `sections` → the existing full pipeline (knowledge-provision.mjs
 * runKnowledgeProvision). With `sections` → the same three scripts (+ the seed script for seeded fields), run
 * once per selected section with `--field=<id>`, so an operator can take only what they want.
 */
export async function provisionKnowledgeSections({ sections = null, env = process.env, scriptsDir, nodeBin = process.execPath, signal, onProgress = () => {}, spawnImpl = nodeSpawn } = {}) {
  const kp = await import('./knowledge-provision.mjs');
  if (!sections || !sections.length) return kp.runKnowledgeProvision({ env, scriptsDir, nodeBin, signal, onProgress });
  const childEnv = { ...env, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${env.PATH ?? ''}` };
  const plan = [];
  for (const field of sections) {
    plan.push({ label: 'Downloading sources', field, script: 'solomon-bootstrap-corpus.mjs', args: [`--field=${field}`], okExit: [0, 1] });
    if (kp.SEEDED_FIELDS[field]) plan.push({ label: "Installing Solomon's own knowledge", field, script: kp.SEEDED_FIELDS[field], args: [], okExit: [0] });
    plan.push({ label: 'Extracting text', field, script: 'solomon-extract-knowledge.mjs', args: [`--field=${field}`], okExit: [0] });
    plan.push({ label: 'Building search index', field, script: 'solomon-index-knowledge.mjs', args: [`--field=${field}`], nodeArgs: ['--experimental-sqlite'], okExit: [0] });
  }
  for (const [i, s] of plan.entries()) {
    if (signal?.aborted) return { ok: false, cancelled: true };
    onProgress({ label: s.label, field: s.field, percent: Math.floor((i / plan.length) * 100) });
    const code = await new Promise((res) => {
      let child;
      try { child = spawnImpl(nodeBin, [...(s.nodeArgs ?? []), join(scriptsDir, s.script), ...s.args], { env: childEnv, stdio: 'ignore' }); } catch { res(-1); return; }
      const kill = () => { try { child.kill('SIGTERM'); } catch { /* gone */ } };
      signal?.addEventListener?.('abort', kill, { once: true });
      child.once('error', () => res(-1));
      child.once('close', (c) => { signal?.removeEventListener?.('abort', kill); res(c ?? -1); });
    });
    if (signal?.aborted) return { ok: false, cancelled: true };
    if (!s.okExit.includes(code)) return { ok: false, stage: `${s.label} (${s.field})`, reason: `${s.script} exited ${code}` };
  }
  onProgress({ label: 'Knowledge sections ready', percent: 100 });
  return { ok: true };
}

/** MOVE (never delete) a knowledge index into ~/Solomon-Archive/<date>/kb-index[-n]. */
export function archiveKnowledgeIndexTo({ indexDir, home = homedir(), date = new Date().toISOString().slice(0, 10) }) {
  if (!existsSync(indexDir)) return { ok: true, to: null };
  let to = join(home, 'Solomon-Archive', date, 'kb-index');
  for (let n = 2; existsSync(to); n += 1) to = join(home, 'Solomon-Archive', date, `kb-index-${n}`);
  try { mkdirSync(dirname(to), { recursive: true }); renameSync(indexDir, to); return { ok: true, to }; }
  catch (e) { return { ok: false, reason: e?.code === 'EXDEV' ? 'archive is on another volume — move refused (would need copy+delete)' : String(e?.message ?? e) }; }
}
