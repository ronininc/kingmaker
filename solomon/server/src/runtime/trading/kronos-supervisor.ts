// KRONOS SUPERVISOR — Kronos runs inside Solomon's care, not as a script the owner has to remember.
//
// Operator, 2026-10-06: "make sure that kronos inside solomon is being used in tandem with jev and the robin hood model
// for trading; eventually i want to tell it to trade and forget about it." The Kronos relay (server/kronos-relay/
// kronos_relay.py) forecasts the watchlist locally and pushes to the CRM's Markets room, where the copy desk judges each
// batch (rules + Jev). This supervisor keeps that relay alive while the trading autopilot is on:
//   • it checks what the relay needs first (python, the relay file, a Kronos checkout, a relay token) and says exactly
//     what is missing instead of failing silently;
//   • it never starts a second relay when one is already running (the owner's launch agent): it reports "external";
//   • it restarts a relay that exits, with backoff, and gives up after repeated quick failures (BLOCKED, with the
//     relay's own last lines) rather than looping forever;
//   • the relay token goes to the child through its environment only — never argv, never a log line here.
// Forecasting stays decision support: nothing here trades. The live desk (live-crypto-desk.ts) decides that, behind
// the rules, Jev and the owner's money rules.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { logger } from '../../utils/logging.js';

export const DEFAULT_RELAY_PATH = fileURLToPath(new URL('../../../kronos-relay/kronos_relay.py', import.meta.url));
const BACKOFF_S = [5, 30, 120, 600];
const GIVE_UP_AFTER = 6;
const HEALTHY_RUN_S = 600;
const LINES = 40;
const PASSTHROUGH = /^(PATH|HOME|LANG|LC_ALL|TZ|TMPDIR|HF_HOME|HF_HUB_CACHE|TRANSFORMERS_CACHE|RONIN_BASE|RONIN_TOKEN_KEYCHAIN_SERVICE|KRONOS_[A-Z_]+|PYTORCH_[A-Z_]+)$/;

export type KronosState = 'stopped' | 'running' | 'backoff' | 'external' | 'blocked';
export interface KronosStatus {
  state: KronosState;
  pid: number | null;
  startedAt: number | null;
  restarts: number;
  lastExit: { code: number | null; signal: string | null; at: number } | null;
  lastPushAt: number | null;
  lastPushNote: string | null;
  missing: string[];
  note: string;
  lastLines: string[];
}

export interface KronosSupervisorOptions {
  python?: string;
  relayPath?: string;
  /** The Kronos checkout (github.com/shiyu-coder/Kronos) the relay imports from. */
  kronosDir?: string;
  env?: NodeJS.ProcessEnv;
  /** The relay's CRM token when it is not in the Keychain (RONIN_TOKEN_KEYCHAIN_SERVICE). */
  token?: () => string | null;
  spawnFn?: typeof spawn;
  /** Another kronos_relay.py already running (not ours)? */
  findExternal?: (ownPid: number | null) => boolean;
  /** Can the python import what the relay needs? (cached; null = not checked yet) */
  importCheck?: (python: string, kronosDir: string) => string | null;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

function defaultFindExternal(ownPid: number | null): boolean {
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 5000 });
  if (ps.status !== 0) return false;
  return ps.stdout.split('\n').some((line) => {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    return Boolean(m && /kronos_relay\.py/.test(m[2]!) && !/--worker/.test(m[2]!) && Number(m[1]) !== ownPid && Number(m[1]) !== process.pid);
  });
}

function defaultImportCheck(python: string, kronosDir: string): string | null {
  const r = spawnSync(python, ['-c', 'import model, torch, pandas; import ccxt'], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONPATH: kronosDir } });
  if (r.error) return `python could not run (${r.error.message})`;
  if (r.status !== 0) return `python cannot import the relay's packages: ${(r.stderr || '').trim().split('\n').pop()?.slice(0, 200) || 'unknown error'} (pip install -r ${join(kronosDir, 'requirements.txt')} ccxt yfinance)`;
  return null;
}

export class KronosSupervisor {
  private child: ChildProcess | null = null;
  private wanted = false;
  private failures = 0;
  private timer: unknown = null;
  private importVerdict: string | null | undefined;
  private st: KronosStatus = { state: 'stopped', pid: null, startedAt: null, restarts: 0, lastExit: null, lastPushAt: null, lastPushNote: null, missing: [], note: 'Kronos is not running (the trading autopilot is off).', lastLines: [] };
  private readonly o: Required<Omit<KronosSupervisorOptions, 'token'>> & { token: () => string | null };

  constructor(opts: KronosSupervisorOptions = {}) {
    const env = opts.env ?? process.env;
    this.o = {
      python: opts.python ?? (env.SOLOMON_KRONOS_PYTHON || 'python3'),
      relayPath: opts.relayPath ?? (env.SOLOMON_KRONOS_RELAY || DEFAULT_RELAY_PATH),
      kronosDir: opts.kronosDir ?? (env.SOLOMON_KRONOS_DIR || join(homedir(), '.solomon', 'kronos', 'Kronos')),
      env,
      token: opts.token ?? (() => (env.RONIN_RELAY_TOKEN || '').trim() || null),
      spawnFn: opts.spawnFn ?? spawn,
      findExternal: opts.findExternal ?? defaultFindExternal,
      importCheck: opts.importCheck ?? defaultImportCheck,
      now: opts.now ?? (() => Math.floor(Date.now() / 1000)),
      setTimer: opts.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }),
      clearTimer: opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
    };
  }

  /** What the relay still needs on this machine (empty = ready). */
  prerequisites(): string[] {
    const missing: string[] = [];
    const v = spawnSync(this.o.python, ['--version'], { encoding: 'utf8', timeout: 10_000 });
    if (v.error || v.status !== 0) missing.push(`python (${this.o.python}) — install Python 3.10+ or set SOLOMON_KRONOS_PYTHON`);
    if (!existsSync(this.o.relayPath)) missing.push(`the relay script (${this.o.relayPath})`);
    if (!existsSync(join(this.o.kronosDir, 'model'))) missing.push(`a Kronos checkout at ${this.o.kronosDir} (git clone https://github.com/shiyu-coder/Kronos there, or set SOLOMON_KRONOS_DIR)`);
    if (!this.o.token() && !(this.o.env.RONIN_TOKEN_KEYCHAIN_SERVICE || '').trim()) missing.push('the relay token (the CRM\'s ENRICH_RUNNER_TOKEN): seal it with POST /api/trading/autopilot/relay-token, or set RONIN_TOKEN_KEYCHAIN_SERVICE for the Keychain');
    if (!missing.length) {
      if (this.importVerdict === undefined) this.importVerdict = this.o.importCheck(this.o.python, this.o.kronosDir);
      if (this.importVerdict) missing.push(this.importVerdict);
    }
    return missing;
  }

  status(): KronosStatus { return { ...this.st, lastLines: [...this.st.lastLines] }; }

  /** Keep the relay running (idempotent). */
  start(): KronosStatus {
    this.wanted = true;
    if (this.child || this.timer) return this.status();
    this.failures = 0;
    this.importVerdict = undefined;
    this.launch();
    return this.status();
  }

  stop(): KronosStatus {
    this.wanted = false;
    if (this.timer) { this.o.clearTimer(this.timer); this.timer = null; }
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      this.o.setTimer(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 5000);
    }
    this.st = { ...this.st, state: 'stopped', pid: null, note: 'Kronos stopped (the trading autopilot is off).' };
    return this.status();
  }

  private line(text: string): void {
    const token = this.o.token();
    let clean = text.replace(/\s+$/, '');
    if (token) clean = clean.split(token).join('[token]');
    if (!clean) return;
    this.st.lastLines.push(clean.slice(0, 300));
    if (this.st.lastLines.length > LINES) this.st.lastLines.shift();
    const pushed = /\bpushed\s+(\d+)\s*->\s*(.*)$/.exec(clean);
    if (pushed) { this.st.lastPushAt = this.o.now(); this.st.lastPushNote = `pushed ${pushed[1]} forecasts`; }
  }

  private launch(): void {
    if (!this.wanted) return;
    if (this.o.findExternal(null)) {
      this.st = { ...this.st, state: 'external', pid: null, missing: [], note: 'A Kronos relay is already running on this machine (the owner\'s launch agent) — Solomon will not start a second one.' };
      this.timer = this.o.setTimer(() => { this.timer = null; this.launch(); }, BACKOFF_S[BACKOFF_S.length - 1]! * 1000);
      return;
    }
    const missing = this.prerequisites();
    if (missing.length) {
      this.st = { ...this.st, state: 'blocked', pid: null, missing, note: `Kronos cannot start: ${missing.join('; ')}.` };
      return;
    }
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(this.o.env)) if (PASSTHROUGH.test(k) && v != null) env[k] = v;
    env.PYTHONPATH = this.o.kronosDir;
    env.PYTHONUNBUFFERED = '1';
    const token = this.o.token();
    if (token) env.RONIN_RELAY_TOKEN = token;
    const child = this.o.spawnFn(this.o.python, [this.o.relayPath], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    const started = this.o.now();
    this.st = { ...this.st, state: 'running', pid: child.pid ?? null, startedAt: started, missing: [], note: 'Kronos is forecasting (the relay pushes each pass to the CRM\'s Markets room).' };
    let buf = '';
    const onData = (d: Buffer | string) => { buf += String(d); let i; while ((i = buf.indexOf('\n')) >= 0) { this.line(buf.slice(0, i)); buf = buf.slice(i + 1); } };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      const at = this.o.now();
      this.st.lastExit = { code, signal: signal ?? null, at };
      if (!this.wanted) return;
      this.failures = at - started >= HEALTHY_RUN_S ? 1 : this.failures + 1;
      if (this.failures >= GIVE_UP_AFTER) {
        this.st = { ...this.st, state: 'blocked', pid: null, note: `Kronos exited ${this.failures} times in a row (last: ${code ?? signal}); not restarting until the autopilot is switched off and on. Its last lines are below.` };
        logger.warn('kronos-supervisor', this.st.note);
        return;
      }
      const wait = BACKOFF_S[Math.min(this.failures - 1, BACKOFF_S.length - 1)]!;
      this.st = { ...this.st, state: 'backoff', pid: null, restarts: this.st.restarts + 1, note: `Kronos exited (${code ?? signal}); restarting in ${wait}s.` };
      this.timer = this.o.setTimer(() => { this.timer = null; this.launch(); }, wait * 1000);
    });
  }
}
