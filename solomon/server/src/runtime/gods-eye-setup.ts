// ── GOD'S EYE SETUP (governed, from inside the app) ─────────────────────────────────────────────
// Ronin Atlas is this program's name on screen and in speech (operator, 2026-10-07); the code keeps the God's Eye identifiers.
//
// A fresh install never ran `npm run solomon:gods-eye-setup`, so an explicit "use God's Eye" landed on
// a pane telling the operator to type a terminal command. This module lets the ROOT owner run that
// same script (scripts/gods-eye-setup.mjs) from the pane's "Set up God's Eye" button, as a child
// process, with source events and honest failure text.
//
//   • Refused, with a plain reason, in OFFLINE / SAFE_LOCAL network policy (it downloads from GitHub
//     and npm).
//   • The npm install runs with PUPPETEER_SKIP_DOWNLOAD=1: the upstream devDependencies pull
//     puppeteer, whose Chrome download (~150 MB+) God's Eye never needs to run.
//   • One run at a time. "Succeeded" only when the script exited 0 AND the unified install check
//     (gods-eye-install.ts) now says installed — an exit code alone is not proof.
//
// Everything that touches the machine is injectable (spawn, policy, script path) so the route and the
// runner are proven hermetically (tests/gods-eye-fresh-install).

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { godsEyeInstallRoot, godsEyeInstallStatus, isGodsEyeInstalled } from './gods-eye-install.js';
import { godsEyeNetworkRefusal } from './gods-eye-host.js';
import { getNetworkPolicyMode, type NetworkPolicyMode } from './network-policy.js';

/** Shown before the operator starts setup. Approximate: the pinned upstream clone + npm install without Chrome. */
export const GODS_EYE_SETUP_DOWNLOAD_ESTIMATE = 'about 150–250 MB';
export const GODS_EYE_SETUP_DISK_ESTIMATE = 'about 400–600 MB';
/** The data-terms note from scripts/gods-eye-setup.mjs's header, in the operator's words. */
export const GODS_EYE_DATA_NOTE =
  "The Ronin Atlas code is MIT. Some of its data layers are non-commercial (TeleGeography submarine cables are CC BY-NC-SA; OpenSky and Google News are personal-use only): fine for your own use inside Solomon, not for anything you sell.";

/** The upstream engines field (package.json at the pinned commit): ">=24.14.0 <25 || >=26 <27". */
export function nodeSatisfiesGodsEyeEngines(version: string = process.versions.node): boolean {
  const [major, minor] = String(version).replace(/^v/, '').split('.').map((part) => Number(part));
  if (!Number.isFinite(major)) return false;
  if (major === 24) return (minor ?? 0) >= 14;
  return major === 26;
}

export function godsEyeNodeEngineWarning(version: string = process.versions.node): string | null {
  return nodeSatisfiesGodsEyeEngines(version)
    ? null
    : `This Mac runs Node ${version}; Ronin Atlas asks for Node 24.14+ (or 26). Setup will still try, but the globe may not start until Node is updated.`;
}

/** scripts/gods-eye-setup.mjs in the source checkout this backend runs from (null in a packaged app without it). */
export function godsEyeSetupScriptPath(env: NodeJS.ProcessEnv = process.env, startDir: string = dirname(fileURLToPath(import.meta.url))): string | null {
  const override = String(env.SOLOMON_GODS_EYE_SETUP_SCRIPT ?? '').trim();
  if (override) return existsSync(override) ? override : null;
  let dir = startDir;
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(dir, 'scripts', 'gods-eye-setup.mjs');
    if (existsSync(candidate) && existsSync(join(dir, 'tools', 'gods-eye', 'solomon-gods-eye.patch'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export interface GodsEyeSetupOffer {
  /** False when setup cannot start from here right now (reason says why). */
  available: boolean;
  reason?: string;
  download: string;
  disk: string;
  dataNote: string;
  nodeWarning?: string;
}

export function godsEyeSetupOffer(options: { policyMode?: NetworkPolicyMode; scriptPath?: string | null } = {}): GodsEyeSetupOffer {
  const refusal = godsEyeNetworkRefusal(options.policyMode ?? getNetworkPolicyMode(), 'setup');
  const script = options.scriptPath === undefined ? godsEyeSetupScriptPath() : options.scriptPath;
  const nodeWarning = godsEyeNodeEngineWarning() ?? undefined;
  const reason = refusal ?? (script ? undefined : "The Ronin Atlas setup script is not part of this install, so it can't be set up from here.");
  return {
    available: !reason,
    ...(reason ? { reason } : {}),
    download: GODS_EYE_SETUP_DOWNLOAD_ESTIMATE,
    disk: GODS_EYE_SETUP_DISK_ESTIMATE,
    dataNote: GODS_EYE_DATA_NOTE,
    ...(nodeWarning ? { nodeWarning } : {}),
  };
}

export interface GodsEyeSetupSpawnPlan {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Exactly what runs: the current Node (Electron runs as Node when it is the host binary) on
 * scripts/gods-eye-setup.mjs, targeting the ONE install root, with the Chrome download skipped.
 */
export function godsEyeSetupSpawnPlan(options: { scriptPath: string; root?: string; env?: NodeJS.ProcessEnv; execPath?: string; electron?: boolean }): GodsEyeSetupSpawnPlan {
  const base = options.env ?? process.env;
  const root = options.root ?? godsEyeInstallRoot(base);
  const env: NodeJS.ProcessEnv = {
    ...base,
    SOLOMON_GODS_EYE_APP_ROOT: root,
    PUPPETEER_SKIP_DOWNLOAD: '1',
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: '1',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
  if (options.electron ?? Boolean(process.versions.electron)) env.ELECTRON_RUN_AS_NODE = '1';
  return { command: options.execPath ?? process.execPath, args: [options.scriptPath], cwd: dirname(dirname(options.scriptPath)), env };
}

export type GodsEyeSetupState = 'idle' | 'running' | 'succeeded' | 'failed';

export interface GodsEyeSetupStatus {
  state: GodsEyeSetupState;
  /** The step the script last announced (clone / patch / install / done). */
  phase: string | null;
  /** One plain sentence for the pane. */
  message: string;
  /** Last lines of the script's output (bounded). */
  log: string[];
  startedAt?: string;
  finishedAt?: string;
  exitCode?: number | null;
  root: string;
  installed: boolean;
}

interface SetupChild {
  stdout?: { on: (event: 'data', cb: (chunk: Buffer | string) => void) => unknown } | null;
  stderr?: { on: (event: 'data', cb: (chunk: Buffer | string) => void) => unknown } | null;
  on: (event: string, cb: (...args: any[]) => void) => unknown;
}
export type GodsEyeSetupSpawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe']; windowsHide: boolean }) => SetupChild;

const LOG_LIMIT = 200;
let current: GodsEyeSetupStatus | null = null;
const listeners = new Set<() => void>();
export function onGodsEyeSetupChanged(changed: () => void): () => void {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}
function publish(): void {
  for (const changed of [...listeners]) {
    try { changed(); } catch { /* one disconnected observer cannot interrupt setup */ }
  }
}

function idleStatus(): GodsEyeSetupStatus {
  const root = godsEyeInstallRoot();
  const installed = isGodsEyeInstalled(root);
  return { state: installed ? 'succeeded' : 'idle', phase: null, message: installed ? "Ronin Atlas is installed." : "Ronin Atlas is not installed.", log: [], root, installed };
}

export function getGodsEyeSetupStatus(): GodsEyeSetupStatus {
  if (!current) return idleStatus();
  return { ...current, log: [...current.log], installed: isGodsEyeInstalled(current.root) };
}

export function __resetGodsEyeSetupForTests(): void {
  current = null;
  publish();
}

const PHASE_LINE = /^\[gods-eye-setup\]\s+(clone|patch|install|done|warn)\s*:\s*(.*)$/i;
const PHASE_MESSAGE: Record<string, string> = {
  clone: "Downloading Ronin Atlas (pinned upstream)…",
  patch: 'Applying the Solomon patch (keyless mode + bridge)…',
  install: 'Installing its packages (no Chrome download)…',
  done: 'Finishing up…',
};

function lastFailureLine(log: string[]): string | null {
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const line = log[i].trim();
    if (/setup failed|error|fatal|could not|ENOENT|EACCES|ENOSPC/i.test(line)) {
      return line.replace(/^\[gods-eye-setup\]\s*/i, '').replace(/^(?:Ronin Atlas|God's Eye) setup failed:\s*/i, '').slice(0, 300);
    }
  }
  const tail = log.filter((line) => line.trim()).slice(-1)[0];
  return tail ? tail.trim().slice(0, 300) : null;
}

export interface StartGodsEyeSetupResult {
  accepted: boolean;
  /** Set when setup was refused before anything ran. */
  refusal?: { code: 'NETWORK_POLICY' | 'SCRIPT_MISSING'; message: string };
  status: GodsEyeSetupStatus;
}

export function startGodsEyeSetup(deps: {
  spawnImpl?: GodsEyeSetupSpawn;
  policyMode?: NetworkPolicyMode;
  scriptPath?: string | null;
  execPath?: string;
  onFinish?: (status: GodsEyeSetupStatus) => void;
} = {}): StartGodsEyeSetupResult {
  const refusal = godsEyeNetworkRefusal(deps.policyMode ?? getNetworkPolicyMode(), 'setup');
  if (refusal) return { accepted: false, refusal: { code: 'NETWORK_POLICY', message: refusal }, status: getGodsEyeSetupStatus() };
  if (current?.state === 'running') return { accepted: true, status: getGodsEyeSetupStatus() };
  const scriptPath = deps.scriptPath === undefined ? godsEyeSetupScriptPath() : deps.scriptPath;
  if (!scriptPath) {
    return { accepted: false, refusal: { code: 'SCRIPT_MISSING', message: "The Ronin Atlas setup script is not part of this install, so it can't be set up from here." }, status: getGodsEyeSetupStatus() };
  }
  const plan = godsEyeSetupSpawnPlan({ scriptPath, execPath: deps.execPath });
  const root = String(plan.env.SOLOMON_GODS_EYE_APP_ROOT);
  const status: GodsEyeSetupStatus = {
    state: 'running', phase: null, message: "Starting Ronin Atlas setup…", log: [], startedAt: new Date().toISOString(), root, installed: false,
  };
  current = status;
  publish();
  const record = (raw: string) => {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '').trimEnd();
    if (!line) return;
    status.log.push(line);
    if (status.log.length > LOG_LIMIT) status.log.splice(0, status.log.length - LOG_LIMIT);
    const phase = PHASE_LINE.exec(line);
    if (phase && status.state === 'running') {
      const name = phase[1].toLowerCase();
      if (name !== 'warn') { status.phase = name; status.message = PHASE_MESSAGE[name] ?? status.message; }
    }
    publish();
  };
  // Pipe chunks may split a phase line. Keep independent, bounded stdout/stderr tails.
  const tails = ['', ''];
  const push = (pipe: number, chunk: Buffer | string) => {
    const lines = (tails[pipe] + String(chunk)).split(/\r?\n/);
    tails[pipe] = lines.pop()!.slice(-4096);
    for (const line of lines) record(line.slice(-4096));
  };
  let settled = false;
  const finish = (exitCode: number | null, spawnError?: Error) => {
    if (settled) return;
    settled = true;
    for (const line of tails) record(line);
    tails.fill('');
    status.exitCode = exitCode;
    status.finishedAt = new Date().toISOString();
    const installed = isGodsEyeInstalled(root);
    status.installed = installed;
    if (!spawnError && exitCode === 0 && installed) {
      status.state = 'succeeded';
      status.phase = 'done';
      status.message = "Ronin Atlas is installed. Ask again (\"show me London\") to open it.";
    } else {
      status.state = 'failed';
      status.message = spawnError
        ? `Ronin Atlas setup could not start (${spawnError.message}).`
        : exitCode === 0
          ? `The setup script finished but Ronin Atlas is still not complete at ${root} (missing: ${[...(['package.json', 'node_modules', 'src/solomon/bridge.js'].filter((p) => !existsSync(join(root, p))))].join(', ') || 'unknown'}).`
          : `Ronin Atlas setup failed${exitCode === null ? '' : ` (exit ${exitCode})`}: ${lastFailureLine(status.log) ?? 'no output'}`;
    }
    publish();
    deps.onFinish?.(getGodsEyeSetupStatus());
  };
  try {
    const spawnImpl: GodsEyeSetupSpawn = deps.spawnImpl ?? ((command, args, options) => nodeSpawn(command, args, options) as unknown as SetupChild);
    const child = spawnImpl(plan.command, plan.args, { cwd: plan.cwd, env: plan.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout?.on('data', (chunk) => { if (!settled) push(0, chunk); });
    child.stderr?.on('data', (chunk) => { if (!settled) push(1, chunk); });
    child.on('error', (error: Error) => finish(null, error));
    child.on('close', (code: number | null) => finish(code));
  } catch (error) {
    finish(null, error instanceof Error ? error : new Error(String(error)));
  }
  return { accepted: true, status: getGodsEyeSetupStatus() };
}

export interface GodsEyePatchUpgradeResult {
  /** True only when the install check now reads the current Solomon patch. */
  current: boolean;
  /** One plain sentence when it is still not current. */
  reason?: string;
}

/**
 * Bring an installed God's Eye that carries an OLDER Solomon patch (gods-eye-install.ts `outdated`) up
 * to the current one, with no operator step: the same script and status stream as "Set up God's Eye".
 * On a complete checkout the script only re-applies the patch (syncSolomonPatch keeps the replaced
 * files in .solomon-backups; no clone, no npm install). A run already in progress is awaited, not
 * duplicated. "Current" is read back from the install check, never from the exit code alone.
 */
export function upgradeGodsEyePatch(deps: Parameters<typeof startGodsEyeSetup>[0] = {}): Promise<GodsEyePatchUpgradeResult> {
  const root = godsEyeInstallRoot();
  const verdict = (status: GodsEyeSetupStatus): GodsEyePatchUpgradeResult => {
    const after = godsEyeInstallStatus(root);
    if (after.installed && !after.outdated) return { current: true };
    const why = status.state === 'failed' ? status.message : `its patch still reads revision ${after.patchVersion ?? 'none'}`;
    return { current: false, reason: `The Ronin Atlas Solomon patch is out of date and could not be updated: ${why}` };
  };
  if (!existsSync(join(root, '.git'))) {
    return Promise.resolve({ current: false, reason: `Ronin Atlas at ${root} carries an older Solomon patch and is not a git checkout, so it can't be updated in place. Run npm run solomon:gods-eye-setup to rebuild it.` });
  }
  return new Promise((resolve) => {
    let settled = false;
    let stop: () => void = () => {};
    const settle = (result: GodsEyePatchUpgradeResult) => { if (settled) return; settled = true; stop(); resolve(result); };
    stop = onGodsEyeSetupChanged(() => {
      const status = getGodsEyeSetupStatus();
      if (status.state !== 'running') settle(verdict(status));
    });
    const started = startGodsEyeSetup(deps);
    if (!started.accepted) {
      settle({ current: false, reason: `The Ronin Atlas Solomon patch is out of date and could not be updated: ${started.refusal?.message ?? started.status.message}` });
    } else if (started.status.state !== 'running') settle(verdict(started.status));
  });
}
