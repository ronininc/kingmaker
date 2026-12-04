// CAPABILITY TRIAL SANDBOX — step 4 of the GitHub capability search. A candidate runs CONTAINED against the
// gap's own acceptance test, and the receipt says exactly what was proven and how.
//
//   admission       pure; refuses before anything runs: no pinned commit, a gate (archived, inactive, open
//                   advisory, non-permissive licence) without the owner's tap for THIS commit, no OS sandbox,
//                   or a memory budget larger than this host may give a trial
//   fetch           the candidate at its pinned commit into quarantine (capability-scout's download path;
//                   channel 'github-capability-search', open-source maintenance egress scope)
//   static scan     scanCapabilityArchive; a hard detection stops the trial with the scanner's reason
//   extract         tar inside the trial profile, writing only the checkout directory
//   network probe   a TCP connect to a public IP inside the SAME containment; it must be DENIED. If it
//                   connects, the trial is void and no candidate code runs
//   install         offline only, lifecycle scripts off. Registry network is NOT an approved channel; when
//                   that is what blocks an install, the receipt says so plainly
//   acceptance      argv (never a shell) with the checkout read-only, writes only to scratch, no network, a
//                   bounded timeout, a hard memory cap, peak RSS measured against gap.memoryBudgetMb
//   receipt+audit   logs under <dataDir>/capability-search/trials/<gapKey>/<receiptId>/ and one
//                   CAPABILITY_SEARCH_AUDIT.trial row on the hash-chained audit trail
//
// Doctrine:
//   • There is NO VM. Receipts say isolation 'contained' and name the OS mechanism (sandbox-exec / bwrap).
//   • A passing receipt activates nothing. Activation is the owner's tap, per capability; never-twin-sandbox
//     uses the receipt only as its validate step.
//   • Scanner behaviour markers (network / filesystem / process primitives) are exactly what this contained
//     trial exists to examine, so they are recorded, not treated as blocks. Every other scanner detection
//     (unsafe archive path, pickle-family weights, entry or file limits, scanner failure) stops the trial.
//   • Memory cap. macOS has no cgroups and does not enforce RLIMIT_AS; on Linux RLIMIT_AS (prlimit/ulimit -v)
//     counts RESERVED address space — V8, the JVM and Go reserve far more than they touch — so it would kill
//     healthy runtimes and prove nothing about resident memory. The cap is therefore a watchdog that samples
//     the whole process TREE's resident set and kills the tree once it is over budget, on both platforms, and
//     the receipt names that enforcement. A cgroup MemoryMax on the owner's Linux server is the seam in
//     selectTrialHost. The watchdog samples (it cannot be an event: no OS here emits one for RSS).
//   • Peak RSS = the larger of the kernel's rusage max-RSS (/usr/bin/time -l on macOS, -v on Linux: the
//     largest single process in the tree) and the watchdog's sampled tree sum. The receipt names the source.
//   • Repo content is data. Nothing read from the checkout (manifests, output) changes a gate or a class.

import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, homedir, platform as osPlatform, totalmem } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { appendAuditEvent } from '../storage/db.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import type { CapabilityThreatReport } from './capability-download-security.js';
import { buildOsSandboxInvocation, detectOsSandbox, osSandboxUsable, type OsSandboxKind } from './os-command-sandbox.js';
import { attestationAuditRecord, type SubstrateAttestation } from './opensandbox-substrate.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  candidateLicenceClass,
  type CandidateLicenceClass,
  type CandidateRecord,
  type GapSpec,
  type OwnerTapReason,
  type TrialContainment,
  type TrialExecutionBackend,
  type TrialReceipt,
} from './github-capability-contracts.js';

// ── Public shapes ───────────────────────────────────────────────────────────────────────────────────

/** The owner's taps for ONE candidate at ONE pinned commit. A tap never carries over to another commit. */
export interface TrialOwnerTaps {
  reasons: OwnerTapReason[];
  ownerId: string;
  pinnedSha: string;
}

export interface CapabilityTrialInput {
  gap: GapSpec;
  candidate: CandidateRecord;
  ownerTaps?: TrialOwnerTaps;
}

export type TrialStage =
  | 'admission'
  | 'fetch'
  | 'static-scan'
  | 'extract'
  | 'network-probe'
  | 'install'
  | 'acceptance'
  | 'complete';

export type TrialMemoryEnforcement = 'rss-watchdog' | 'execd-metrics' | 'none';
export type TrialInstallStatus = 'not-run' | 'not-needed' | 'vendored' | 'offline-npm-ci' | 'blocked-needs-registry' | 'failed';
export type TrialNetworkProbeOutcome = 'not-run' | 'denied' | 'connected' | 'inconclusive';
export type TrialPeakRssSource = 'rusage+sampler' | 'rusage' | 'sampler' | 'none';

/** TrialReceipt plus the facts that say HOW each number was obtained. Assignable to TrialReceipt. */
export interface CapabilityTrialReceipt extends TrialReceipt {
  /** False for a refusal: nothing was fetched or run. */
  executed: boolean;
  /** The last stage the trial reached. */
  stage: TrialStage;
  memoryEnforcement: TrialMemoryEnforcement;
  hardCapMb: number | null;
  peakRssSource: TrialPeakRssSource;
  networkProbe: { outcome: TrialNetworkProbeOutcome; detail: string };
  install: { status: TrialInstallStatus; detail: string };
  staticScan: { archiveSha256: string; hardDetections: string[]; behaviorReview: string[] } | null;
  archive: { url: string; sha256: string } | null;
  ownerTapsUsed: OwnerTapReason[];
  /** Where receipt.json and the logs live; null when the gap key is not a safe path segment. */
  logsDir: string | null;
  /** 'local' for the coordinator host; 'opensandbox' when the candidate executed on the
   *  isolated OpenSandbox substrate (see executionBackend). */
  trialHost: 'local' | 'opensandbox';
  /** The OpenSandbox gate attestation for this trial's containment, or null when the
   *  candidate ran on the host OS-sandbox floor. */
  substrateAttestation?: SubstrateAttestation | null;
}

export type TrialHostSelection =
  | {
    available: true;
    location: 'local';
    platform: NodeJS.Platform;
    containment: TrialContainment;
    sandbox: OsSandboxKind;
    memoryEnforcement: 'rss-watchdog';
  }
  | {
    available: false;
    location: 'local';
    platform: NodeJS.Platform;
    reason: string;
  };

export interface TrialHostDeps {
  platform?: NodeJS.Platform;
  detectSandbox?: (platform: NodeJS.Platform) => OsSandboxKind | null;
}

export interface CapabilityTrialDeps extends TrialHostDeps {
  /** Defaults to the governed data root. */
  dataDir?: string;
  tenantId?: string;
  actorId?: string;
  /** Fetch the candidate at its pinned commit to `destination`. Default: capability-scout's codeload path. */
  fetchArchive?: (input: { fullName: string; pinnedSha: string; destination: string }) => Promise<{ archivePath: string; sha256: string; url: string }>;
  /** Default: scanCapabilityArchive. */
  scanArchive?: (archivePath: string) => Promise<CapabilityThreatReport>;
  /** Full argv of the network-denied probe. Default: this runtime's node running a TCP connect. */
  networkProbeArgv?: string[];
  /** Host memory in bytes (default os.totalmem()); the trial ceiling is half of it. */
  totalMemBytes?: number;
  /** Watchdog sampling interval; default 100 ms. */
  sampleIntervalMs?: number;
  /** Keep checkout/ and scratch/ after the trial (default false: only logs and the receipt stay). */
  keepWorkdirs?: boolean;
  /**
   * The contained-execution backend. Default: the host OS-sandbox `runContained`
   * (sandbox-exec / bwrap). Inject the OpenSandbox substrate backend
   * (`createOpenSandboxContainedRunner`, opensandbox-trial-backend.ts) to move
   * candidate testing off the host into an isolated OpenSandbox environment — the
   * loop is unchanged; only the floor the candidate runs on changes. A backend that
   * refuses (fail-closed gate) returns a failing run, never a fabricated pass.
   */
  runContained?: (params: ContainedRunParams) => Promise<ContainedRun>;
  /**
   * Getter for the OpenSandbox gate attestation of this trial's containment, read at
   * finalize and attached to the audit entry (build-order: sandbox attestation on every
   * test-run record). Returns null when candidate testing ran on the host floor. Wire it
   * to `createOpenSandboxTrialRunner(...).attestation`.
   */
  substrateAttestation?: () => SubstrateAttestation | null;
  /** Which backend `runContained` represents. Defaults to 'opensandbox' when a
   *  substrateAttestation getter is wired (that getter is the OpenSandbox backend's
   *  signature), else 'host'. Set explicitly to override. Written to the receipt and the
   *  audit payload so a remote run never reports coordinator-local containment (C5 r2). */
  executionBackend?: TrialExecutionBackend;
}

// ── Constants ───────────────────────────────────────────────────────────────────────────────────────

const MB = 1024 * 1024;
const MAX_CAPTURE_BYTES = 1 * MB;
const MIN_ACCEPTANCE_TIMEOUT_MS = 1_000;
const MAX_ACCEPTANCE_TIMEOUT_MS = 600_000;
const EXTRACT_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 15_000;
const INSTALL_TIMEOUT_MS = 180_000;
const DEFAULT_SAMPLE_INTERVAL_MS = 100;
const HOST_TRIAL_SHARE = 0.5;
const SAFE_GAP_KEY = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const GITHUB_FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');
const PROBE_TARGET = { host: '1.1.1.1', port: 443 };
const PROBE_SOURCE = [
  "const net = require('node:net');",
  `const socket = net.connect({ host: '${PROBE_TARGET.host}', port: ${PROBE_TARGET.port} });`,
  "const done = (line) => { console.log(line); socket.destroy(); process.exit(0); };",
  "setTimeout(() => done('PROBE:TIMEOUT'), 4000);",
  "socket.on('connect', () => done('PROBE:CONNECTED'));",
  "socket.on('error', (error) => done('PROBE:ERROR:' + String((error && error.code) || 'UNKNOWN')));",
].join('\n');
/** Kernel-level refusals: the sandbox (EPERM/EACCES) or an empty network namespace (ENETUNREACH). */
const PROBE_DENIED_CODES = new Set(['EPERM', 'EACCES', 'ENETUNREACH']);
/** A reply came back from somewhere: a packet left the containment. */
const PROBE_LEAK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET']);
const SECRET_HOME_ENTRIES = [
  '.ssh', '.aws', '.gnupg', '.config', '.netrc', '.npmrc', '.pypirc', '.docker', '.kube',
  '.git-credentials', '.solomon', join('Library', 'Keychains'),
];
const REGISTRY_FAILURE = /ENOTCACHED|offline|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ENETUNREACH|EPERM.*connect|network/i;
const INSTALL_BLOCKED_REASON = 'install needs registry network — not approved';

// ── Host selection ──────────────────────────────────────────────────────────────────────────────────

/**
 * Where a trial runs. Preference order: the owner's Linux server first, this machine only as the fallback
 * with the memory cap enforced.
 */
export function selectTrialHost(deps: TrialHostDeps = {}): TrialHostSelection {
  const platform = deps.platform ?? osPlatform();
  // SEAM — remote Linux trial host. The owner's Linux server (the GMKtec box; its port is in progress
  // elsewhere) is the preferred trial host once it lands: bwrap containment plus a cgroup MemoryMax hard
  // cap, off the 8 GB coordinator. When that host is reachable AND approved, select it HERE, before the
  // local fallback below. No remote execution exists yet; this function only ever returns local containment.
  const sandbox = (deps.detectSandbox ?? detectUsableSandbox)(platform);
  if (platform === 'linux' && sandbox === 'linux-bwrap') {
    return { available: true, location: 'local', platform, containment: 'linux-bwrap', sandbox, memoryEnforcement: 'rss-watchdog' };
  }
  if (platform === 'darwin' && sandbox === 'macos-sandbox-exec') {
    return { available: true, location: 'local', platform, containment: 'macos-sandbox-exec', sandbox, memoryEnforcement: 'rss-watchdog' };
  }
  const reason = platform === 'linux'
    ? 'bubblewrap (bwrap) is not installed or not usable on this Linux host — no trial runs uncontained'
    : platform === 'darwin'
      ? 'sandbox-exec is unavailable on this Mac — no trial runs uncontained'
      : `no supported OS sandbox on ${platform} — trials run only under sandbox-exec (macOS) or bwrap (Linux)`;
  return { available: false, location: 'local', platform, reason };
}

function detectUsableSandbox(platform: NodeJS.Platform): OsSandboxKind | null {
  const kind = detectOsSandbox(platform);
  return kind && osSandboxUsable(kind) ? kind : null;
}

/** The most memory one trial may be given on this host (half of physical memory). */
export function trialHostCeilingMb(totalMemBytes: number = totalmem()): number {
  return Math.floor((totalMemBytes / MB) * HOST_TRIAL_SHARE);
}

// ── Admission (pure) ────────────────────────────────────────────────────────────────────────────────

export interface TrialAdmission {
  admitted: boolean;
  reasons: string[];
  /** Gates the owner's tap was used for (recorded on the receipt and the audit row). */
  tapsUsed: OwnerTapReason[];
}

const LICENCE_TAP: Record<Exclude<CandidateLicenceClass, 'permissive'>, OwnerTapReason> = {
  copyleft: 'LICENCE_COPYLEFT',
  'weak-copyleft': 'LICENCE_WEAK_COPYLEFT',
  unknown: 'LICENCE_UNKNOWN',
};

function validTaps(taps: TrialOwnerTaps | undefined, pinnedSha: string): Set<OwnerTapReason> {
  if (!taps || typeof taps !== 'object') return new Set();
  if (String(taps.ownerId ?? '').trim() === '' || taps.pinnedSha !== pinnedSha) return new Set();
  return new Set(Array.isArray(taps.reasons) ? taps.reasons : []);
}

/**
 * Decide, before anything is fetched or run, whether this candidate may enter the trial. Pure: same input,
 * same answer. Gates are derived from structured fields only (archived, inactive, advisories, SPDX id).
 */
export function admitCapabilityTrial(input: CapabilityTrialInput, host: TrialHostSelection, hostCeilingMb: number, opts: { onSubstrate?: boolean } = {}): TrialAdmission {
  const reasons: string[] = [];
  const tapsUsed: OwnerTapReason[] = [];
  const gap = input?.gap;
  const candidate = input?.candidate;
  if (!gap || typeof gap !== 'object') return { admitted: false, reasons: ['no gap was given'], tapsUsed };
  if (!candidate || typeof candidate !== 'object') return { admitted: false, reasons: ['no candidate was given'], tapsUsed };

  const pinnedSha = typeof candidate.pinnedSha === 'string' ? candidate.pinnedSha : '';
  if (!pinnedSha) reasons.push('candidate has no pinned commit sha — a trial runs only at a pinned commit');
  else if (!COMMIT_SHA.test(pinnedSha)) reasons.push('candidate pinned sha is not a 40-hex commit id');
  if (!SAFE_GAP_KEY.test(String(gap.key ?? ''))) reasons.push('gap key is not a safe identifier');
  if (candidate.gapKey !== gap.key) reasons.push('candidate was found for a different gap');
  if (!GITHUB_FULL_NAME.test(String(candidate.fullName ?? '')) || String(candidate.fullName).split('/')[1]?.startsWith('.')) {
    reasons.push('candidate repository name is not a valid owner/repo');
  }

  const test = gap.acceptanceTest;
  const command = test && Array.isArray(test.command) ? test.command : [];
  if (!command.length || !command.every((part) => typeof part === 'string' && !part.includes('\0')) || !command[0]) {
    reasons.push('gap acceptance test has no runnable argv');
  }
  if (!test || !Number.isFinite(test.timeoutMs) || test.timeoutMs <= 0) reasons.push('gap acceptance test has no timeout');
  if (!Number.isFinite(gap.memoryBudgetMb) || gap.memoryBudgetMb <= 0) reasons.push('gap has no memory budget');

  const taps = validTaps(input.ownerTaps, pinnedSha);
  const gate = (reason: OwnerTapReason, message: string) => {
    if (taps.has(reason)) tapsUsed.push(reason);
    else reasons.push(`${message} — needs the owner's tap before a trial`);
  };
  if (candidate.archived === true) gate('ARCHIVED', 'repository is archived');
  if (candidate.inactive === true) gate('INACTIVE', 'repository is inactive');
  const advisories = Array.isArray(candidate.openAdvisories) ? candidate.openAdvisories : [];
  if (advisories.length) {
    const ids = advisories.map((advisory) => String(advisory?.id ?? 'unknown')).slice(0, 5).join(', ');
    gate('OPEN_ADVISORY', `open security advisory (${ids})`);
  }
  // Licence gating is upstream; this is defence in depth. Licence truth is candidateLicenceClass over the
  // SPDX id; the recorded class is also honoured when it is stricter.
  const recorded: CandidateLicenceClass = (['permissive', 'copyleft', 'weak-copyleft', 'unknown'] as const)
    .find((value) => value === candidate.licenceClass) ?? 'unknown';
  const classes = new Set<CandidateLicenceClass>([candidateLicenceClass(candidate.spdx), recorded]);
  for (const licenceClass of ['copyleft', 'weak-copyleft', 'unknown'] as const) {
    if (classes.has(licenceClass)) gate(LICENCE_TAP[licenceClass], `licence is ${licenceClass} (${candidate.spdx ?? 'none'})`);
  }

  // The host-executor checks (a usable local OS sandbox; a budget within half the
  // coordinator's RAM) describe THIS machine. A remote OpenSandbox substrate has its own
  // isolation (the fail-closed gate) and resource limits (execd per-stage caps), so they
  // do not gate it — skip them when the OpenSandbox backend runs, or a healthy remote
  // substrate would be rejected in exactly the environments it exists to support (C5 r1).
  if (!opts.onSubstrate) {
    if (!host.available) reasons.push(host.reason);
    if (Number.isFinite(gap.memoryBudgetMb) && gap.memoryBudgetMb > hostCeilingMb) {
      reasons.push(`gap memory budget ${gap.memoryBudgetMb} MB exceeds this host's trial ceiling of ${hostCeilingMb} MB — it needs the Linux server`);
    }
  }
  return { admitted: reasons.length === 0, reasons, tapsUsed };
}

// ── Contained execution ─────────────────────────────────────────────────────────────────────────────

export interface ContainedRunParams {
  sandbox: OsSandboxKind;
  cwd: string;
  writable: string[];
  readOnly: string[];
  hidden: string[];
  argv: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  hardCapMb: number;
  rusageFile: string | null;
  sampleIntervalMs: number;
}

export interface ContainedRun {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  killedForMemory: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  sampledPeakMb: number | null;
  rusagePeakMb: number | null;
  durationMs: number;
  spawnError: string | null;
}

const PS_BINARY = existsSync('/bin/ps') ? '/bin/ps' : 'ps';

function sampleProcessTree(rootPid: number): Promise<{ rssKb: number; pids: number[] } | null> {
  return new Promise((resolveSample) => {
    execFile(PS_BINARY, ['-A', '-o', 'pid=,ppid=,rss='], { timeout: 2_000, maxBuffer: 8 * MB }, (error, stdout) => {
      if (error) { resolveSample(null); return; }
      const children = new Map<number, number[]>();
      const rss = new Map<number, number>();
      for (const line of String(stdout).split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 3) continue;
        const [pid, ppid, kb] = parts.map((part) => Number(part));
        if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isFinite(kb)) continue;
        rss.set(pid, kb);
        const siblings = children.get(ppid) ?? [];
        siblings.push(pid);
        children.set(ppid, siblings);
      }
      if (!rss.has(rootPid)) { resolveSample({ rssKb: 0, pids: [] }); return; }
      const pids: number[] = [];
      const queue = [rootPid];
      const seen = new Set<number>();
      while (queue.length) {
        const pid = queue.shift() as number;
        if (seen.has(pid)) continue;
        seen.add(pid);
        pids.push(pid);
        for (const child of children.get(pid) ?? []) queue.push(child);
      }
      resolveSample({ rssKb: pids.reduce((sum, pid) => sum + (rss.get(pid) ?? 0), 0), pids });
    });
  });
}

/**
 * Kill the trial's process tree: its process group (the child was spawned detached, so it leads one) and
 * every pid the last sample saw descending from it. Only those pids — never anything outside the tree, never
 * this process, never init.
 */
function killTree(rootPid: number, treePids: number[]): void {
  try { process.kill(-rootPid, 'SIGKILL'); } catch { /* group already gone */ }
  for (const pid of treePids) {
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

function parseRusagePeakMb(file: string | null, sandbox: OsSandboxKind): number | null {
  if (!file || !existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  if (sandbox === 'macos-sandbox-exec') {
    const bytes = /^\s*(\d+)\s+maximum resident set size/m.exec(text);
    return bytes ? Number(bytes[1]) / MB : null;
  }
  const kb = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(text);
  return kb ? Number(kb[1]) / 1024 : null;
}

function runContained(params: ContainedRunParams): Promise<ContainedRun> {
  const inner = buildOsSandboxInvocation(params.sandbox, {
    profile: 'trial', cwd: params.cwd, writable: params.writable, readOnly: params.readOnly, hidden: params.hidden,
  }, params.argv);
  const timeBinary = params.rusageFile && existsSync('/usr/bin/time') ? '/usr/bin/time' : null;
  const executable = timeBinary ?? inner.executable;
  const args = timeBinary
    ? [params.sandbox === 'macos-sandbox-exec' ? '-l' : '-v', '-o', params.rusageFile as string, inner.executable, ...inner.args]
    : inner.args;
  const capKb = Math.max(1, Math.floor(params.hardCapMb * 1024));
  const started = Date.now();

  return new Promise((resolveRun) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let captured = 0;
    let truncated = false;
    let timedOut = false;
    let killedForMemory = false;
    let spawnError: string | null = null;
    let sampledPeakKb = 0;
    let sampledAny = false;
    let lastTree: number[] = [];
    let exited = false;
    let settled = false;
    let hardStop: NodeJS.Timeout | null = null;

    const child = spawn(executable, args, { cwd: params.cwd, env: params.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const rootPid = child.pid;
    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      if (captured >= MAX_CAPTURE_BYTES) { truncated = true; return; }
      const room = MAX_CAPTURE_BYTES - captured;
      const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (piece.length < chunk.length) truncated = true;
      captured += piece.length;
      sink.push(piece);
    };
    child.stdout?.on('data', collect(stdout));
    child.stderr?.on('data', collect(stderr));

    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      exited = true;
      clearTimeout(timer);
      if (hardStop) clearTimeout(hardStop);
      resolveRun({
        exitCode,
        signal,
        timedOut,
        killedForMemory,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        truncated,
        sampledPeakMb: sampledAny ? sampledPeakKb / 1024 : null,
        rusagePeakMb: parseRusagePeakMb(params.rusageFile, params.sandbox),
        durationMs: Date.now() - started,
        spawnError,
      });
    };
    const stopTree = () => {
      if (typeof rootPid === 'number') killTree(rootPid, lastTree);
      // A daemonised grandchild can hold the pipes open after the tree is killed; never wait on it forever.
      if (!hardStop) {
        hardStop = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(child.exitCode, child.signalCode);
        }, 5_000);
      }
    };
    const timer = setTimeout(() => { timedOut = true; stopTree(); }, params.timeoutMs);

    child.on('error', (error) => {
      spawnError = error.message;
      if (typeof rootPid !== 'number') finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
    child.on('exit', () => { exited = true; });

    if (typeof rootPid === 'number') {
      void (async () => {
        while (!exited) {
          const tree = await sampleProcessTree(rootPid);
          if (exited) break;
          if (tree && tree.pids.length) {
            sampledAny = true;
            lastTree = tree.pids;
            sampledPeakKb = Math.max(sampledPeakKb, tree.rssKb);
            if (tree.rssKb > capKb && !killedForMemory) {
              killedForMemory = true;
              stopTree();
            }
          }
          await new Promise((wake) => setTimeout(wake, params.sampleIntervalMs));
        }
      })();
    }
  });
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────────

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function real(path: string): string {
  return realpathSync.native(path);
}

/** Secrets and the governed data root are hidden from every contained command; existing paths only.
 *  Exported for the model-trial lane, which runs model-written code under the same containment. */
export function hiddenPaths(dataRootReal: string): string[] {
  const home = homedir();
  const candidates = [
    dataRootReal,
    process.env.SOLOMON_SECURE_ROOT,
    process.env.SOLOMON_ENV_PATH,
    ...SECRET_HOME_ENTRIES.map((entry) => join(home, entry)),
  ];
  const hidden = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate) || !existsSync(candidate)) continue;
    try { hidden.add(real(candidate)); } catch { /* vanished */ }
  }
  return [...hidden];
}

/** The scrubbed environment every contained command gets: no tokens, no Solomon settings, home = scratch. */
export function containedEnv(scratch: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'LANG', 'LC_ALL']) if (process.env[name]) env[name] = process.env[name];
  env.HOME = join(scratch, 'home');
  env.TMPDIR = env.TMP = env.TEMP = join(scratch, 'tmp');
  env.CI = '1';
  env.NO_UPDATE_NOTIFIER = '1';
  env.npm_config_cache = join(scratch, 'npm-cache');
  env.npm_config_offline = 'true';
  env.npm_config_ignore_scripts = 'true';
  env.npm_config_audit = 'false';
  env.npm_config_fund = 'false';
  env.npm_config_update_notifier = 'false';
  env.PIP_NO_INDEX = '1';
  env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
  env.PYTHONDONTWRITEBYTECODE = '1';
  // A packaged desktop runs this server inside Electron; its binary must behave as plain node for the probe.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

function readSmallText(path: string): string | null {
  try {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size > 2 * MB) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

interface InstallPlan {
  npm: 'none' | 'vendored' | 'lockfile' | 'no-lockfile';
  npmPackages: number;
  /** Ecosystems whose dependencies can only come from a registry (no approved channel). */
  registryOnly: string[];
}

/** Read the checkout's manifests as DATA to decide what an offline install could do. */
function planInstall(checkout: string): InstallPlan {
  const plan: InstallPlan = { npm: 'none', npmPackages: 0, registryOnly: [] };
  const packageText = readSmallText(join(checkout, 'package.json'));
  if (packageText) {
    let manifest: Record<string, unknown> | null = null;
    try { manifest = JSON.parse(packageText) as Record<string, unknown>; } catch { manifest = null; }
    const names = manifest
      ? ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((field) => {
        const block = manifest?.[field];
        return block && typeof block === 'object' ? Object.keys(block as Record<string, unknown>) : [];
      })
      : [];
    plan.npmPackages = new Set(names).size;
    if (plan.npmPackages > 0) {
      if (existsSync(join(checkout, 'node_modules'))) plan.npm = 'vendored';
      else if (existsSync(join(checkout, 'package-lock.json')) || existsSync(join(checkout, 'npm-shrinkwrap.json'))) plan.npm = 'lockfile';
      else plan.npm = 'no-lockfile';
    }
  }
  const requirements = readSmallText(join(checkout, 'requirements.txt'));
  if (requirements && requirements.split('\n').some((line) => line.trim() && !line.trim().startsWith('#'))) plan.registryOnly.push('pip');
  const pyproject = readSmallText(join(checkout, 'pyproject.toml'));
  const pyDeps = pyproject ? /^\s*dependencies\s*=\s*\[([^\]]*)\]/m.exec(pyproject) : null;
  if (pyDeps && /["']/.test(pyDeps[1]) && !plan.registryOnly.includes('pip')) plan.registryOnly.push('pip');
  const cargo = readSmallText(join(checkout, 'Cargo.toml'));
  if (cargo && /^\[dependencies\]\s*\n\s*[A-Za-z0-9_-]+\s*=/m.test(cargo)) plan.registryOnly.push('cargo');
  const goMod = readSmallText(join(checkout, 'go.mod'));
  if (goMod && /^\s*require\b/m.test(goMod)) plan.registryOnly.push('go');
  return plan;
}

function probeOutcome(run: ContainedRun): { outcome: TrialNetworkProbeOutcome; detail: string } {
  const line = /PROBE:(CONNECTED|TIMEOUT|ERROR:([A-Z0-9_]+))/.exec(run.stdout);
  if (!line) {
    const why = run.spawnError ?? (run.timedOut ? 'probe timed out' : `probe exited ${run.exitCode ?? run.signal ?? 'unknown'} without a result`);
    return { outcome: 'inconclusive', detail: why };
  }
  if (line[1] === 'CONNECTED') return { outcome: 'connected', detail: `TCP connect to ${PROBE_TARGET.host}:${PROBE_TARGET.port} succeeded` };
  if (line[1] === 'TIMEOUT') return { outcome: 'inconclusive', detail: 'connect attempt timed out instead of being refused by the kernel' };
  const code = line[2] ?? 'UNKNOWN';
  if (PROBE_DENIED_CODES.has(code)) return { outcome: 'denied', detail: `connect refused inside containment (${code})` };
  if (PROBE_LEAK_CODES.has(code)) return { outcome: 'connected', detail: `a reply came back from outside (${code})` };
  return { outcome: 'inconclusive', detail: `connect failed with ${code}, which does not prove containment` };
}

// ── The trial ───────────────────────────────────────────────────────────────────────────────────────

let trialChain: Promise<unknown> = Promise.resolve();

/**
 * Run one candidate against its gap, contained. Trials are serialised (one at a time: the coordinator has
 * 8 GB). Always resolves with a receipt — a refusal or a failure is a receipt with passed:false and plain
 * reasons — and every receipt is written to the audit trail.
 */
export function runCapabilityTrial(input: CapabilityTrialInput, deps: CapabilityTrialDeps = {}): Promise<CapabilityTrialReceipt> {
  const run = trialChain.then(() => runTrialNow(input, deps));
  trialChain = run.catch(() => undefined);
  return run;
}

async function runTrialNow(input: CapabilityTrialInput, deps: CapabilityTrialDeps): Promise<CapabilityTrialReceipt> {
  const startedAtMs = Date.now();
  const receiptId = `trial_${randomUUID()}`;
  const host = selectTrialHost(deps);
  const totalMemBytes = deps.totalMemBytes ?? totalmem();
  const ceilingMb = trialHostCeilingMb(totalMemBytes);
  const executionBackend: TrialExecutionBackend = deps.executionBackend ?? (deps.substrateAttestation ? 'opensandbox' : 'host');
  const onSubstrate = executionBackend === 'opensandbox';
  const admission = admitCapabilityTrial(input, host, ceilingMb, { onSubstrate });
  const gap = input?.gap;
  const candidate = input?.candidate;
  const gapKey = String(gap?.key ?? '');
  const budgetMb = Number.isFinite(gap?.memoryBudgetMb) ? Number(gap.memoryBudgetMb) : 0;

  const receipt: CapabilityTrialReceipt = {
    receiptId,
    gapKey,
    fullName: String(candidate?.fullName ?? ''),
    pinnedSha: String(candidate?.pinnedSha ?? ''),
    passed: false,
    exitCode: null,
    timedOut: false,
    peakRssMb: null,
    memoryBudgetMb: budgetMb,
    withinBudget: false,
    networkDenied: false,
    logsSha256: EMPTY_SHA256,
    isolation: 'contained',
    // On the OpenSandbox substrate the containment is the substrate itself (the real outer
    // runtime is on the attestation). Otherwise the contract has no "none": for a host
    // without a sandbox this names the containment a trial would have required, and
    // executed:false says nothing ran.
    containment: onSubstrate ? 'opensandbox' : host.available ? host.containment : host.platform === 'darwin' ? 'macos-sandbox-exec' : 'linux-bwrap',
    executionBackend,
    host: { platform: host.platform, arch: arch(), totalMemMb: Math.round(totalMemBytes / MB) },
    startedAt: new Date(startedAtMs).toISOString(),
    durationMs: 0,
    reasons: [],
    executed: false,
    stage: 'admission',
    memoryEnforcement: onSubstrate ? 'execd-metrics' : host.available ? host.memoryEnforcement : 'none',
    hardCapMb: null,
    peakRssSource: 'none',
    networkProbe: { outcome: 'not-run', detail: 'not run' },
    install: { status: 'not-run', detail: 'not run' },
    staticScan: null,
    archive: null,
    ownerTapsUsed: admission.tapsUsed,
    logsDir: null,
    trialHost: onSubstrate ? 'opensandbox' : 'local',
  };

  const dataRoot = deps.dataDir ?? getDataRoot();
  const trialDir = SAFE_GAP_KEY.test(gapKey) ? join(dataRoot, 'capability-search', 'trials', gapKey, receiptId) : null;
  const logsDir = trialDir ? join(trialDir, 'logs') : null;
  if (logsDir) {
    try { mkdirSync(logsDir, { recursive: true }); receipt.logsDir = logsDir; } catch { receipt.logsDir = null; }
  }

  // On the substrate the coordinator need not have a local OS sandbox — the remote floor
  // contains the candidate (C5 round 1). On the host path, no local sandbox ⇒ nothing runs.
  if (!admission.admitted || (!onSubstrate && !host.available)) {
    receipt.reasons.push(...admission.reasons);
    return finalize(receipt, input, deps, startedAtMs);
  }
  if (!trialDir || !logsDir || !receipt.logsDir) {
    receipt.reasons.push('trial log directory could not be created — nothing runs without a record');
    return finalize(receipt, input, deps, startedAtMs);
  }

  // The OpenSandbox backend ignores this (it has its own containment); it only needs a
  // value for ContainedRunParams, so fall back to the platform's kind when the coordinator
  // has no usable local sandbox.
  const sandbox: OsSandboxKind = host.available ? host.sandbox : (host.platform === 'darwin' ? 'macos-sandbox-exec' : 'linux-bwrap');
  const sampleIntervalMs = Math.max(20, Math.min(1_000, deps.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS));
  // Host: cap at the coordinator's half-RAM ceiling. Substrate: execd enforces the gap's
  // budget directly (item 4), so the coordinator ceiling does not apply.
  const hardCapMb = onSubstrate ? budgetMb : Math.min(budgetMb, ceilingMb);
  receipt.hardCapMb = hardCapMb;
  receipt.executed = true;
  const dirs = { checkout: '', scratch: '' };
  const trialRoot = trialDir;
  const logs = logsDir;

  try {
    // ── fetch ──
    receipt.stage = 'fetch';
    const quarantineDir = join(dataRoot, 'capability-search', 'quarantine');
    mkdirSync(quarantineDir, { recursive: true });
    const destination = join(quarantineDir, `${receipt.fullName.replace('/', '--')}-${receipt.pinnedSha}.tar.gz`);
    let fetched: { archivePath: string; sha256: string; url: string };
    if (existsSync(destination)) {
      fetched = { archivePath: destination, sha256: sha256(readFileSync(destination)), url: `quarantine:${destination}` };
    } else {
      const fetchArchive = deps.fetchArchive ?? (async (request: { fullName: string; pinnedSha: string; destination: string }) => {
        const { downloadCapabilityArchiveAtCommit } = await import('./capability-scout.js');
        return downloadCapabilityArchiveAtCommit({ fullName: request.fullName, commitSha: request.pinnedSha, destination: request.destination });
      });
      fetched = await fetchArchive({ fullName: receipt.fullName, pinnedSha: receipt.pinnedSha, destination });
    }
    if (fetched.archivePath !== destination || !existsSync(destination)) throw new Error('archive did not land in quarantine');
    const archiveSha256 = sha256(readFileSync(destination));
    if (fetched.sha256 && fetched.sha256 !== archiveSha256) throw new Error('archive sha256 changed after download');
    receipt.archive = { url: fetched.url, sha256: archiveSha256 };

    // ── static scan ──
    receipt.stage = 'static-scan';
    const scanArchive = deps.scanArchive ?? (async (archivePath: string) => {
      const { scanCapabilityArchive } = await import('./capability-download-security.js');
      return scanCapabilityArchive(archivePath);
    });
    const report = await scanArchive(destination);
    const behaviorReview = report.detections.filter((item) => item.startsWith('BEHAVIOR_REVIEW_REQUIRED:'));
    const hardDetections = report.detections.filter((item) => !item.startsWith('BEHAVIOR_REVIEW_REQUIRED:'));
    receipt.staticScan = { archiveSha256: report.archiveSha256, hardDetections, behaviorReview };
    if (report.archiveSha256 !== archiveSha256) throw new Error('scanner read a different archive than the one quarantined');
    if (hardDetections.length) {
      receipt.reasons.push(`static scan blocked the candidate: ${hardDetections.slice(0, 8).join(', ')}`);
      return await closeOut(receipt, input, deps, startedAtMs, '');
    }

    // ── workspace ──
    for (const dir of ['checkout', join('scratch', 'home'), join('scratch', 'tmp'), join('scratch', 'npm-cache')]) {
      mkdirSync(join(trialRoot, dir), { recursive: true });
    }
    dirs.checkout = real(join(trialRoot, 'checkout'));
    dirs.scratch = real(join(trialRoot, 'scratch'));
    const archiveReal = real(destination);
    const hidden = hiddenPaths(real(dataRoot));
    const env = containedEnv(dirs.scratch);
    const toolCapMb = onSubstrate ? (limit: number) => limit : (limit: number) => Math.min(limit, ceilingMb);

    // Contained-execution backend: host OS-sandbox by default, OpenSandbox substrate
    // when injected (candidate testing then runs off the host). Resolved once so every
    // stage below — extract, network probe, install, acceptance — runs on the same floor.
    const runContainedFn = deps.runContained ?? runContained;

    // ── extract ──
    receipt.stage = 'extract';
    const tar = existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar';
    const extracted = await runContainedFn({
      sandbox, cwd: dirs.checkout, writable: [dirs.checkout], readOnly: [archiveReal], hidden,
      argv: [tar, '-xzf', archiveReal, '-C', dirs.checkout, '--strip-components', '1', '--no-same-owner'],
      env, timeoutMs: EXTRACT_TIMEOUT_MS, hardCapMb: toolCapMb(1024), rusageFile: null, sampleIntervalMs,
    });
    if (extracted.exitCode !== 0 || readdirSync(dirs.checkout).length === 0) {
      receipt.reasons.push(`contained extract failed: ${(extracted.spawnError ?? extracted.stderr).trim().slice(0, 200) || `exit ${extracted.exitCode ?? extracted.signal}`}`);
      return await closeOut(receipt, input, deps, startedAtMs, '');
    }

    // ── network-denied probe, same containment, before any candidate code runs ──
    receipt.stage = 'network-probe';
    // On the substrate the probe must run the IMAGE's node ('node' on PATH), never the
    // coordinator's process.execPath — that packaged/Electron binary does not exist in the
    // Linux sandbox image, so using it would make every remote probe inconclusive (C6).
    const probeNode = onSubstrate ? 'node' : process.execPath;
    const probe = await runContainedFn({
      sandbox, cwd: dirs.scratch, writable: [dirs.scratch], readOnly: [dirs.checkout], hidden,
      argv: deps.networkProbeArgv ?? [probeNode, '-e', PROBE_SOURCE],
      env, timeoutMs: PROBE_TIMEOUT_MS, hardCapMb: toolCapMb(512), rusageFile: null, sampleIntervalMs,
    });
    writeFileSync(join(logs, 'network-probe.log'), `${probe.stdout}\n----- stderr -----\n${probe.stderr}`);
    receipt.networkProbe = probeOutcome(probe);
    receipt.networkDenied = receipt.networkProbe.outcome === 'denied';
    if (receipt.networkProbe.outcome === 'connected') {
      receipt.reasons.push(`containment leaked network — trial void (${receipt.networkProbe.detail})`);
      return await closeOut(receipt, input, deps, startedAtMs, '');
    }
    if (!receipt.networkDenied) {
      receipt.reasons.push(`network denial not proven — no candidate code runs (${receipt.networkProbe.detail})`);
      return await closeOut(receipt, input, deps, startedAtMs, '');
    }

    // ── install: offline, lifecycle scripts off ──
    receipt.stage = 'install';
    const plan = planInstall(dirs.checkout);
    const installNotes: string[] = [];
    let installStatus: TrialInstallStatus = 'not-needed';
    if (plan.npm === 'vendored') {
      installStatus = 'vendored';
      installNotes.push(`npm: ${plan.npmPackages} packages vendored in the checkout`);
    } else if (plan.npm === 'no-lockfile') {
      installStatus = 'blocked-needs-registry';
      installNotes.push(`npm: ${plan.npmPackages} packages and no lockfile — ${INSTALL_BLOCKED_REASON}`);
    } else if (plan.npm === 'lockfile') {
      const npmRun = await runContainedFn({
        sandbox, cwd: dirs.checkout, writable: [dirs.checkout, dirs.scratch], readOnly: [], hidden,
        argv: ['npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
        env, timeoutMs: INSTALL_TIMEOUT_MS, hardCapMb: toolCapMb(1024), rusageFile: null, sampleIntervalMs,
      });
      writeFileSync(join(logs, 'install.log'), `${npmRun.stdout}\n----- stderr -----\n${npmRun.stderr}`);
      if (npmRun.exitCode === 0) {
        installStatus = 'offline-npm-ci';
        installNotes.push(`npm: ${plan.npmPackages} packages installed offline with lifecycle scripts disabled`);
      } else if (REGISTRY_FAILURE.test(`${npmRun.stdout}\n${npmRun.stderr}`)) {
        installStatus = 'blocked-needs-registry';
        installNotes.push(`npm: offline install could not resolve packages — ${INSTALL_BLOCKED_REASON}`);
      } else {
        installStatus = 'failed';
        installNotes.push(`npm: offline install failed (${(npmRun.spawnError ?? npmRun.stderr).trim().slice(-200) || `exit ${npmRun.exitCode ?? npmRun.signal}`})`);
      }
    }
    for (const ecosystem of plan.registryOnly) {
      if (installStatus !== 'failed') installStatus = 'blocked-needs-registry';
      installNotes.push(`${ecosystem}: dependencies resolve only from a registry — ${INSTALL_BLOCKED_REASON}`);
    }
    receipt.install = { status: installStatus, detail: installNotes.join('; ') || 'no dependencies declared' };

    // ── acceptance test ──
    receipt.stage = 'acceptance';
    const requested = Math.floor(gap.acceptanceTest.timeoutMs);
    const timeoutMs = Math.max(MIN_ACCEPTANCE_TIMEOUT_MS, Math.min(MAX_ACCEPTANCE_TIMEOUT_MS, requested));
    if (timeoutMs !== requested) receipt.reasons.push(`acceptance timeout bounded from ${requested} ms to ${timeoutMs} ms`);
    const acceptance = await runContainedFn({
      sandbox, cwd: dirs.checkout, writable: [dirs.scratch], readOnly: [dirs.checkout], hidden,
      argv: [...gap.acceptanceTest.command], env, timeoutMs, hardCapMb,
      rusageFile: join(logs, 'acceptance.rusage.txt'), sampleIntervalMs,
    });
    const log = `${acceptance.stdout}\n----- stderr -----\n${acceptance.stderr}${acceptance.truncated ? '\n----- output truncated at 1 MB -----' : ''}`;

    receipt.exitCode = acceptance.exitCode;
    receipt.timedOut = acceptance.timedOut;
    const measurements = [acceptance.rusagePeakMb, acceptance.sampledPeakMb].filter((value): value is number => value !== null);
    receipt.peakRssMb = measurements.length ? round1(Math.max(...measurements)) : null;
    receipt.peakRssSource = acceptance.rusagePeakMb !== null && acceptance.sampledPeakMb !== null
      ? 'rusage+sampler'
      : acceptance.rusagePeakMb !== null ? 'rusage' : acceptance.sampledPeakMb !== null ? 'sampler' : 'none';
    receipt.withinBudget = !acceptance.killedForMemory && receipt.peakRssMb !== null && receipt.peakRssMb <= budgetMb;

    const marker = gap.acceptanceTest.expectStdoutIncludes;
    if (acceptance.spawnError) receipt.reasons.push(`acceptance test could not start: ${acceptance.spawnError}`);
    if (acceptance.killedForMemory) receipt.reasons.push(`killed over the memory cap (${hardCapMb} MB, watchdog-enforced)`);
    else if (receipt.peakRssMb === null) receipt.reasons.push('peak memory was not measured — budget not proven');
    else if (!receipt.withinBudget) receipt.reasons.push(`peak RSS ${receipt.peakRssMb} MB is over the ${budgetMb} MB budget`);
    if (acceptance.timedOut) receipt.reasons.push(`acceptance test timed out after ${timeoutMs} ms`);
    else if (!acceptance.killedForMemory && acceptance.exitCode !== 0) {
      receipt.reasons.push(`acceptance test exited ${acceptance.exitCode ?? `by signal ${acceptance.signal ?? 'unknown'}`}`);
    }
    if (marker && !acceptance.stdout.includes(marker)) receipt.reasons.push('acceptance test output did not include the expected marker');
    const testPassed = !acceptance.spawnError && !acceptance.timedOut && !acceptance.killedForMemory
      && acceptance.exitCode === 0 && (!marker || acceptance.stdout.includes(marker));
    if (!testPassed && installStatus === 'blocked-needs-registry') receipt.reasons.push(INSTALL_BLOCKED_REASON);
    if (!testPassed && installStatus === 'failed') receipt.reasons.push('dependency install failed');

    receipt.passed = testPassed && receipt.withinBudget && receipt.networkDenied;
    receipt.stage = 'complete';
    return await closeOut(receipt, input, deps, startedAtMs, log);
  } catch (error) {
    receipt.passed = false;
    receipt.reasons.push(`${receipt.stage} failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 400));
    return closeOut(receipt, input, deps, startedAtMs, '');
  }
}

/** Write the acceptance log (the thing logsSha256 addresses), drop the work dirs, then finalize. */
async function closeOut(
  receipt: CapabilityTrialReceipt,
  input: CapabilityTrialInput,
  deps: CapabilityTrialDeps,
  startedAtMs: number,
  acceptanceLog: string,
): Promise<CapabilityTrialReceipt> {
  receipt.logsSha256 = sha256(acceptanceLog);
  if (receipt.logsDir) {
    try { writeFileSync(join(receipt.logsDir, 'acceptance.log'), acceptanceLog); } catch { /* the hash still addresses the captured bytes */ }
  }
  if (!deps.keepWorkdirs && receipt.logsDir) {
    const trialDir = join(receipt.logsDir, '..');
    for (const name of ['checkout', 'scratch']) {
      const path = join(trialDir, name);
      if (!isInside(trialDir, path) || !existsSync(path)) continue;
      try { rmSync(path, { recursive: true, force: true }); } catch { /* left for the owner to inspect */ }
    }
  }
  return finalize(receipt, input, deps, startedAtMs);
}

function finalize(receipt: CapabilityTrialReceipt, input: CapabilityTrialInput, deps: CapabilityTrialDeps, startedAtMs: number): CapabilityTrialReceipt {
  receipt.durationMs = Date.now() - startedAtMs;
  if (!receipt.passed && receipt.reasons.length === 0) receipt.reasons.push('trial did not prove the candidate');
  const substrateAttestation = deps.substrateAttestation?.() ?? null;
  receipt.substrateAttestation = substrateAttestation;
  try {
    const proof = appendAuditEvent({
      tenantId: deps.tenantId ?? LOCAL_PRIMARY_TENANT,
      userId: deps.actorId ?? 'capability-trial-sandbox',
      mutationType: CAPABILITY_SEARCH_AUDIT.trial,
      entityType: CAPABILITY_SEARCH_ENTITY,
      entityId: receipt.receiptId,
      operation: CAPABILITY_SEARCH_AUDIT.trial,
      payload: {
        receiptId: receipt.receiptId,
        gapKey: receipt.gapKey,
        fullName: receipt.fullName,
        pinnedSha: receipt.pinnedSha,
        executed: receipt.executed,
        stage: receipt.stage,
        passed: receipt.passed,
        exitCode: receipt.exitCode,
        timedOut: receipt.timedOut,
        peakRssMb: receipt.peakRssMb,
        peakRssSource: receipt.peakRssSource,
        memoryBudgetMb: receipt.memoryBudgetMb,
        hardCapMb: receipt.hardCapMb,
        memoryEnforcement: receipt.memoryEnforcement,
        withinBudget: receipt.withinBudget,
        networkDenied: receipt.networkDenied,
        networkProbe: receipt.networkProbe.outcome,
        install: receipt.install.status,
        logsSha256: receipt.logsSha256,
        isolation: receipt.isolation,
        containment: receipt.containment,
        executionBackend: receipt.executionBackend,
        trialHost: receipt.trialHost,
        substrateAttestation: attestationAuditRecord(substrateAttestation),
        archiveSha256: receipt.archive?.sha256 ?? null,
        ownerTapsUsed: receipt.ownerTapsUsed,
        ownerTapBy: receipt.ownerTapsUsed.length ? String(input?.ownerTaps?.ownerId ?? '') : null,
        reasons: receipt.reasons,
      },
    });
    receipt.auditEventId = proof.eventId;
  } catch (error) {
    receipt.passed = false;
    receipt.reasons.push(`audit trail unavailable — this receipt is not proof (${error instanceof Error ? error.message : String(error)})`.slice(0, 300));
  }
  if (receipt.logsDir) {
    try { writeFileSync(join(receipt.logsDir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`); } catch { /* the audit row is the record */ }
  }
  return receipt;
}
