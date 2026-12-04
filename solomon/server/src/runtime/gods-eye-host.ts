// ── GOD'S EYE HOST ──────────────────────────────────────────────────────────────────────────────
// Ronin Atlas is this program's name on screen and in speech (operator, 2026-10-07); the code keeps the God's Eye identifiers.
//
// God's Eye runs as its own local app (Vite dev server — its live-feed broker lives in the dev
// middleware, so it must run in dev mode) at http://127.0.0.1:4173. Solomon embeds it and drives it
// through the Solomon bridge. This module makes sure it is up when a God's Eye turn arrives: probe,
// start it detached if installed, or say plainly that it is not installed. Never fakes readiness.
// An install carrying an OLDER Solomon patch (gods-eye-install.ts `outdated`) is brought up to the
// current patch first, unattended: its old bridge never answers the app's handshake, so opening it
// as-is would only fail ten seconds later with no way to fix it from the pane.
//
// Two operator constraints (fresh 8 GB Mac, 2026-09-30):
//   • NETWORK POLICY. God's Eye is a live-internet console (its dev middleware and the page fetch
//     flights, tiles, cameras…). In OFFLINE or SAFE_LOCAL posture Solomon does not start it; it says
//     why in one plain sentence instead.
//   • NOT RESIDENT. The Vite child Solomon starts is stopped after SOLOMON_GODS_EYE_IDLE_MINUTES with
//     no God's Eye directive (default 20; 0 keeps it up), and when the backend exits — so it does not
//     sit in memory next to the local model. The next "show me …" restarts it.

import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { godsEyeInstallRoot, godsEyeInstallStatus, isGodsEyeInstalled } from './gods-eye-install.js';
import { getNetworkPolicyMode, type NetworkPolicyMode } from './network-policy.js';
import { deviceHomeLocationCachePath, homeRegionFilePath } from './device-location.js';

export const GODS_EYE_PORT = Number(process.env.SOLOMON_GODS_EYE_PORT || 4173);
export const GODS_EYE_URL = `http://127.0.0.1:${GODS_EYE_PORT}/`;

/**
 * The full, patched God's Eye checkout (scripts/gods-eye-setup.mjs builds it). Same resolution as
 * the provider and the router (gods-eye-install.ts): SOLOMON_GODS_EYE_APP_ROOT, else the older
 * SOLOMON_GODS_EYE_ROOT, else upstream-tools/gods-eye-full.
 */
export function godsEyeAppRoot(): string {
  return godsEyeInstallRoot();
}

/** The plain sentence shown when God's Eye is asked for but is not installed. */
export const GODS_EYE_NOT_INSTALLED_REASON = "Ronin Atlas isn't installed yet. It can be set up from here with the Set up Ronin Atlas button.";

/**
 * Network-policy gate for starting (or setting up) God's Eye. Null when allowed; otherwise the plain
 * reason. God's Eye reaches the internet for every layer, so only STANDARD posture may run it.
 */
export function godsEyeNetworkRefusal(mode: NetworkPolicyMode, action: 'start' | 'setup' = 'start'): string | null {
  if (mode === 'STANDARD') return null;
  const what = action === 'setup' ? "Setting up Ronin Atlas downloads it from the internet" : "Ronin Atlas is a live-internet globe";
  return mode === 'OFFLINE'
    ? `${what}, and Solomon is in offline mode. Turn Online Mode on to use it.`
    : `${what}, and Solomon is in safe local mode (local-only network). Turn Online Mode on to use it.`;
}

export interface GodsEyeHostStatus {
  ready: boolean;
  url: string;
  installed: boolean;
  /** True when this call started the server. */
  started?: boolean;
  /** True when network policy (OFFLINE / SAFE_LOCAL) refused to start it. */
  blockedByPolicy?: boolean;
  /** True when this call re-applied the current Solomon patch over an older one. */
  patchUpgraded?: boolean;
  /** True when the install still carries an older Solomon patch (the update did not complete). */
  outdated?: boolean;
  reason?: string;
}

/** Re-applies the current Solomon patch over an older one at the install root. */
export type GodsEyePatchUpgrade = () => Promise<{ current: boolean; reason?: string }>;

// gods-eye-setup.ts imports this module (network policy), so the setup runner is loaded on first use.
const upgradeInstalledPatch: GodsEyePatchUpgrade = async () => (await import('./gods-eye-setup.js')).upgradeGodsEyePatch();

async function probe(timeoutMs = 1500): Promise<boolean> {
  try {
    const response = await fetch(GODS_EYE_URL, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok;
  } catch {
    return false;
  }
}

/** Installed = the patched, npm-installed checkout at the one install root (gods-eye-install.ts). */
export function godsEyeInstalled(root = godsEyeAppRoot()): boolean {
  return isGodsEyeInstalled(root);
}

/**
 * Where the God's Eye dev-server log goes: the runtime data dir when one is configured
 * (SOLOMON_DATA_DIR/logs), else the OS log location — never a macOS-only path on
 * Windows/Linux.
 */
export function godsEyeLogDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = String(env.SOLOMON_DATA_DIR ?? '').trim();
  if (dataDir) return join(dataDir, 'logs');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Logs', 'Solomon');
  if (platform === 'win32') return join(String(env.LOCALAPPDATA ?? '').trim() || join(homedir(), 'AppData', 'Local'), 'Solomon', 'logs');
  return join(String(env.XDG_STATE_HOME ?? '').trim() || join(homedir(), '.local', 'state'), 'solomon', 'logs');
}

export interface GodsEyeSpawnSpec {
  command: string;
  args: string[];
  shell: boolean;
}

/**
 * How to run `npm run dev …` for God's Eye. npm is `npm.cmd` on Windows, which Node
 * cannot spawn without a shell (ENOENT / EINVAL), so win32 goes through the shell.
 */
export function godsEyeDevSpawnSpec(platform: NodeJS.Platform = process.platform): GodsEyeSpawnSpec {
  const args = ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(GODS_EYE_PORT), '--strictPort'];
  return platform === 'win32'
    ? { command: 'npm.cmd', args, shell: true }
    : { command: 'npm', args, shell: false };
}

// ── Idle stop: the Vite child Solomon started is not left resident ──────────────────────────────
export interface GodsEyeOwnedChild {
  pid?: number;
  kill: (signal?: NodeJS.Signals) => unknown;
}

const DEFAULT_IDLE_MINUTES = 20;
let ownedChild: GodsEyeOwnedChild | null = null;
let lastActivityAt = 0;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let exitHookInstalled = false;

/** Milliseconds with no God's Eye directive before the child Solomon started is stopped (0 = never). */
export function godsEyeIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.SOLOMON_GODS_EYE_IDLE_MINUTES ?? '').trim();
  const minutes = raw === '' ? DEFAULT_IDLE_MINUTES : Number(raw);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0;
}

/** Record that a God's Eye directive just ran (resets the idle clock). */
export function noteGodsEyeActivity(now = Date.now()): void {
  lastActivityAt = now;
}

/** Stop the Vite child Solomon started (its whole process group on POSIX). True when one was stopped. */
export function stopGodsEyeHost(): boolean {
  const child = ownedChild;
  ownedChild = null;
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  if (!child) return false;
  try {
    // detached: npm → vite run in their own process group; signalling -pid takes the whole tree down.
    if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) process.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  return true;
}

/**
 * Stop the child when it has had no directive for `idleMs`. Only a child THIS backend started is
 * ever stopped — a God's Eye the operator runs by hand is left alone. True when it stopped one.
 */
export function stopGodsEyeIfIdle(now = Date.now(), idleMs = godsEyeIdleMs()): boolean {
  if (!ownedChild || idleMs <= 0) return false;
  if (now - lastActivityAt < idleMs) return false;
  return stopGodsEyeHost();
}

/** Test seam: adopt a fake child as if this backend had started it (null clears). */
export function __adoptGodsEyeChildForTests(child: GodsEyeOwnedChild | null, now = Date.now()): void {
  ownedChild = child;
  lastActivityAt = now;
}

export function godsEyeOwnsChild(): boolean {
  return ownedChild !== null;
}

function adoptChild(child: ChildProcess): void {
  ownedChild = child;
  noteGodsEyeActivity();
  child.once('exit', () => {
    if (ownedChild !== child) return;
    ownedChild = null;
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  });
  const idleMs = godsEyeIdleMs();
  if (idleMs > 0 && !idleTimer) {
    idleTimer = setInterval(() => { stopGodsEyeIfIdle(); }, Math.min(60_000, idleMs));
    idleTimer.unref?.();
  }
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => { stopGodsEyeHost(); });
  }
}

let starting: Promise<GodsEyeHostStatus> | null = null;

export async function ensureGodsEyeRunning(options: { waitMs?: number; spawnSpec?: GodsEyeSpawnSpec; policyMode?: NetworkPolicyMode; upgradePatch?: GodsEyePatchUpgrade } = {}): Promise<GodsEyeHostStatus> {
  const root = godsEyeAppRoot();
  const refusal = godsEyeNetworkRefusal(options.policyMode ?? getNetworkPolicyMode());
  if (refusal) return { ready: false, url: GODS_EYE_URL, installed: godsEyeInstalled(root), blockedByPolicy: true, reason: refusal };
  noteGodsEyeActivity();
  // Before the probe: a running dev server serves the updated files on the frame's next load.
  let patchUpgraded = false;
  if (godsEyeInstallStatus(root).outdated) {
    const upgraded = await (options.upgradePatch ?? upgradeInstalledPatch)();
    if (!upgraded.current) {
      return { ready: false, url: GODS_EYE_URL, installed: true, outdated: true, reason: upgraded.reason ?? "The Ronin Atlas Solomon patch is out of date and could not be updated." };
    }
    patchUpgraded = true;
  }
  const upgradedNote = patchUpgraded ? { patchUpgraded: true } : {};
  if (await probe()) return { ready: true, url: GODS_EYE_URL, installed: true, ...upgradedNote };
  if (!godsEyeInstalled(root)) {
    return { ready: false, url: GODS_EYE_URL, installed: false, reason: GODS_EYE_NOT_INSTALLED_REASON };
  }
  if (!starting) {
    starting = (async (): Promise<GodsEyeHostStatus> => {
      const logDir = godsEyeLogDir();
      const logPath = join(logDir, 'gods-eye.log');
      let log: number | 'ignore' = 'ignore';
      try {
        mkdirSync(logDir, { recursive: true });
        log = openSync(logPath, 'a');
      } catch {
        log = 'ignore';
      }
      const spec = options.spawnSpec ?? godsEyeDevSpawnSpec();
      // A spawn failure (npm missing, npm.cmd without a shell, bad cwd) surfaces as an
      // asynchronous 'error' event; unhandled, it would crash the whole backend. Record it
      // and report honestly instead.
      let spawnError: Error | null = null;
      try {
        const child = spawn(spec.command, spec.args, {
          cwd: root, detached: true, shell: spec.shell, windowsHide: true, stdio: ['ignore', log, log],
          // LOCATION AGNOSTIC: God's Eye opens on THIS device's home (its /api/solomon/device-home reads
          // the same per-install cache Solomon's resolver writes — see device-location.ts).
          env: { ...process.env, BROWSER: 'none', SOLOMON_HOME_LOCATION_FILE: deviceHomeLocationCachePath(), SOLOMON_HOME_REGION_FILE: homeRegionFilePath() },
        });
        child.on('error', (error) => { spawnError = error; });
        child.unref();
        adoptChild(child);
      } catch (error) {
        spawnError = error instanceof Error ? error : new Error(String(error));
      } finally {
        if (typeof log === 'number') {
          try { closeSync(log); } catch { /* the child keeps its own handle */ }
        }
      }
      const end = Date.now() + (options.waitMs ?? 20_000);
      while (Date.now() < end) {
        if (spawnError) break;
        if (await probe()) return { ready: true, url: GODS_EYE_URL, installed: true, started: true, ...upgradedNote };
        await new Promise((r) => setTimeout(r, 500));
      }
      const failed = spawnError as Error | null;
      if (failed) {
        stopGodsEyeHost(); // never started — forget it so the idle clock is not holding a dead child
        return { ready: false, url: GODS_EYE_URL, installed: true, reason: `Ronin Atlas could not be started (${spec.command}: ${failed.message}). Check that npm is installed and on PATH.` };
      }
      return { ready: false, url: GODS_EYE_URL, installed: true, reason: `Ronin Atlas was started but did not come up in time (see ${logPath}).` };
    })().finally(() => { starting = null; });
  }
  return starting;
}
