// ── OpenSandbox contained-execution backend for the capability trial ───────────
// Bridges the capability trial runner's host-containment seam (`deps.runContained`,
// see capability-trial-sandbox.ts) to the OpenSandbox substrate. Injecting this moves
// candidate testing OFF the host into an isolated OpenSandbox environment — the trial
// loop (extract → network-probe → install → acceptance → receipt) is unchanged; only
// the floor the candidate runs on changes, exactly as the build order requires.
//
// Invariants preserved:
//  • SAME containment for every stage — one gated session per trial, reused across all
//    four runContained calls, so the network-denial probe and the candidate code share
//    one sandbox (the trial's security model depends on this).
//  • FAIL CLOSED, never a fake pass — if the substrate gate refuses (or the sandbox
//    cannot open), every stage returns a FAILING run carrying the refusal as a spawn
//    error, so the trial emits an honest failure receipt instead of a spurious pass.
//  • Attestation surfaced for the audit entry (build-order requirement) via onAttestation.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, sep } from 'node:path';
import type { ContainedRun, ContainedRunParams } from './capability-trial-sandbox.js';
import {
  OpenSandboxSubstrate,
  SubstrateOpenError,
  SubstrateRefusedError,
  type DeclaredSubstrateConfig,
  type SandboxCreateSpec,
  type SandboxExecOptions,
  type SandboxIdentity,
  type SubstrateAttestation,
  type SubstrateSession,
} from './opensandbox-substrate.js';

/** The sandbox-side root every staged trial workspace path lands under. */
const SANDBOX_WORKSPACE = '/sandbox';
/** Bound remote stdout/stderr to the same 1 MB the host runner caps at (P2 — output flood). */
const MAX_REMOTE_OUTPUT_BYTES = 1024 * 1024;

/**
 * Map each distinct host trial-workspace path (cwd + the writable/readOnly mounts) to a
 * stable sandbox path. ONLY these declared mounts are mapped — a system binary in argv
 * (/usr/bin/tar, npm, node) is never a mount, so it is left to resolve inside the image.
 * Pure + deterministic, so the same host path always maps to the same sandbox path across
 * a trial's stages (the session persists, so state carries between them).
 */
export function buildSandboxPathMap(params: ContainedRunParams): Map<string, string> {
  const map = new Map<string, string>();
  for (const hostPath of [params.cwd, ...params.writable, ...params.readOnly]) {
    if (!isAbsolute(hostPath) || map.has(hostPath)) continue;
    const slug = basename(hostPath).replace(/[^A-Za-z0-9._-]/g, '_') || 'path';
    const short = createHash('sha256').update(hostPath).digest('hex').slice(0, 10);
    map.set(hostPath, `${SANDBOX_WORKSPACE}/${slug}-${short}`);
  }
  return map;
}

/** Translate one host path token to its sandbox path: an exact mount, or a child of one
 *  (longest mount wins so /a/b beats /a). Anything else (a system binary, a flag) is
 *  returned unchanged. */
export function translatePath(token: string, map: ReadonlyMap<string, string>): string {
  if (map.has(token)) return map.get(token)!;
  let best: { host: string; sandbox: string } | null = null;
  for (const [host, sandbox] of map) {
    if (token.startsWith(host + sep) && (!best || host.length > best.host.length)) best = { host, sandbox };
  }
  if (!best) return token;
  return best.sandbox + '/' + token.slice(best.host.length + 1).split(sep).join('/');
}

/** Translate every host path appearing in the argv (and anywhere a mount path is embedded). */
export function translateArgv(argv: string[], map: ReadonlyMap<string, string>): string[] {
  return argv.map((token) => translatePath(token, map));
}

/** Translate host-path env VALUES (HOME, TMPDIR, npm_config_cache, …) so they point inside
 *  the sandbox; non-path values pass through untouched. */
export function translateEnv(env: NodeJS.ProcessEnv, map: ReadonlyMap<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    out[key] = typeof value === 'string' && isAbsolute(value) ? translatePath(value, map) : value;
  }
  return out;
}

export interface OpenSandboxTrialRunnerOptions {
  readonly substrate: OpenSandboxSubstrate;
  /** Container image for the trial sandbox. */
  readonly image: string;
  /** Operator-pinned SHA256 content address of the image (pin-by-hash). */
  readonly imageHash: string;
  /** The declared isolation/mitigation posture the gate evaluates. */
  readonly declared: DeclaredSubstrateConfig;
  /** Upper bound on the sandbox lifetime (seconds). */
  readonly timeoutSeconds?: number;
  /** Called once with the gate's attestation (allowed or refused) for the audit entry. */
  readonly onAttestation?: (attestation: SubstrateAttestation) => void;
}

export interface OpenSandboxTrialRunner {
  /** Drop-in for the trial's `deps.runContained`. */
  readonly runContained: (params: ContainedRunParams) => Promise<ContainedRun>;
  /** Tear the session down. Idempotent; safe even if nothing ever opened. */
  readonly close: () => Promise<void>;
  /** The gate attestation once a session open has been attempted, else null. */
  readonly attestation: () => SubstrateAttestation | null;
}

function failingRun(startedMs: number, spawnError: string): ContainedRun {
  return {
    exitCode: null,
    signal: null,
    timedOut: false,
    killedForMemory: false,
    stdout: '',
    stderr: '',
    truncated: false,
    sampledPeakMb: null,
    rusagePeakMb: null,
    durationMs: Date.now() - startedMs,
    spawnError,
  };
}

/**
 * Build a per-trial contained-execution backend. The session opens lazily on the first
 * run (so the fail-closed gate is evaluated against the live sandbox at that moment) and
 * is reused for every later stage. Construct one per `runCapabilityTrial` call.
 */
export function createOpenSandboxTrialRunner(opts: OpenSandboxTrialRunnerOptions): OpenSandboxTrialRunner {
  const spec: SandboxCreateSpec = {
    image: opts.image,
    imageHash: opts.imageHash,
    declared: opts.declared,
    timeoutSeconds: opts.timeoutSeconds,
    // A capability trial's invariant: candidate code has NO network. Demand a deny-all
    // egress policy, not merely allowlist/tor-only (C9).
    requireNoEgress: true,
  };

  let opened = false;
  let session: SubstrateSession | null = null;
  let refusal: string | null = null;
  let attestation: SubstrateAttestation | null = null;
  // A sandbox whose create-time teardown FAILED (refusal or open error): its allocation
  // leaked remotely, so close() must retry termination rather than no-op (C2 round 2).
  let leaked: SandboxIdentity | null = null;
  // Host paths already uploaded into the (persistent) session, so each is staged once.
  const staged = new Set<string>();

  const ensureSession = async (): Promise<void> => {
    if (opened) return;
    opened = true;
    try {
      session = await opts.substrate.openSession(spec);
      attestation = session.attestation;
      opts.onAttestation?.(attestation);
    } catch (err) {
      if (err instanceof SubstrateRefusedError) {
        attestation = err.attestation;
        opts.onAttestation?.(attestation);
        refusal = err.message;
        if (err.cleanupError) leaked = err.identity;
      } else if (err instanceof SubstrateOpenError) {
        refusal = err.message;
        if (err.cleanupError) leaked = err.identity;
      } else {
        refusal = `OpenSandbox session failed to open: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  };

  const runContained = async (params: ContainedRunParams): Promise<ContainedRun> => {
    const started = Date.now();
    await ensureSession();
    if (refusal !== null || session === null) {
      return failingRun(started, refusal ?? 'OpenSandbox session unavailable');
    }
    const live = session;
    try {
      // ── stage: translate host trial paths → sandbox paths, then upload the inputs ──
      const map = buildSandboxPathMap(params);
      if (live.putPath && live.getPath) {
        // Upload every declared mount that exists on the host and has not been staged yet
        // (the session persists, so a path uploaded for an earlier stage is already there).
        for (const [hostPath, sandboxPath] of map) {
          if (staged.has(hostPath) || !existsSync(hostPath)) continue;
          await live.putPath(hostPath, sandboxPath);
          staged.add(hostPath);
        }
      } else if (map.size > 0) {
        // No filesystem bridge ⇒ inputs cannot reach the remote sandbox; fail CLOSED rather
        // than run a stage on empty inputs and produce a misleading result.
        return failingRun(started, 'OpenSandbox driver cannot stage trial files (no filesystem bridge) — refusing to run on empty inputs');
      }

      const argv = translateArgv(params.argv, map);
      const options: SandboxExecOptions = {
        cwd: translatePath(params.cwd, map),
        env: translateEnv(params.env, map),
        timeoutMs: params.timeoutMs,
        hardCapMb: params.hardCapMb,
        maxOutputBytes: MAX_REMOTE_OUTPUT_BYTES,
      };
      const result = await live.run(argv, options);

      // ── collect: mirror the WRITABLE mounts back to the host so host-side inspection
      //    (readdirSync after extract, log reads) sees the real remote output ──
      if (live.getPath) {
        for (const hostPath of params.writable) {
          const sandboxPath = map.get(hostPath);
          if (sandboxPath) await live.getPath(sandboxPath, hostPath);
        }
      }

      return {
        exitCode: result.exitCode,
        signal: result.signal ?? null,
        timedOut: result.timedOut === true,
        killedForMemory: result.killedForMemory === true,
        stdout: result.stdout,
        stderr: result.stderr,
        truncated: result.truncated === true,
        sampledPeakMb: result.peakRssMb ?? null,
        rusagePeakMb: null,
        durationMs: Date.now() - started,
        spawnError: null,
      };
    } catch (err) {
      return failingRun(started, `OpenSandbox run failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const close = async (): Promise<void> => {
    // Bounded retry (C2 r2 + C7): a transient teardown failure on the FINAL close must not
    // leak the allocation after a single attempt. Retry the session close, then the
    // create-time leaked allocation, a few times; only a PERSISTENT failure propagates, so
    // the caller learns the remote sandbox is still not reclaimed. Success clears the
    // markers so a second close() is a no-op.
    const MAX_ATTEMPTS = 3;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS && session !== null; attempt += 1) {
      try { await session.close(); session = null; } catch (err) { lastError = err; }
    }
    for (let attempt = 0; attempt < MAX_ATTEMPTS && leaked !== null; attempt += 1) {
      try { await opts.substrate.terminate(leaked); leaked = null; } catch (err) { lastError = err; }
    }
    if (session !== null || leaked !== null) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`OpenSandbox teardown failed after ${MAX_ATTEMPTS} attempts`);
    }
  };

  return { runContained, close, attestation: () => attestation };
}

/**
 * Convenience: open a per-trial OpenSandbox backend, hand the trial-ready deps to `use`
 * (typically `(deps) => runCapabilityTrial(input, deps)`), and close the session
 * afterwards whatever happens. The deps carry both the contained-execution backend and
 * the attestation getter, so the gate attestation lands on the trial's audit entry.
 */
export async function withOpenSandboxTrialBackend<T>(
  opts: OpenSandboxTrialRunnerOptions,
  use: (deps: {
    runContained: (params: ContainedRunParams) => Promise<ContainedRun>;
    substrateAttestation: () => SubstrateAttestation | null;
  }) => Promise<T>,
): Promise<T> {
  const runner = createOpenSandboxTrialRunner(opts);
  try {
    return await use({ runContained: runner.runContained, substrateAttestation: runner.attestation });
  } finally {
    await runner.close();
  }
}
