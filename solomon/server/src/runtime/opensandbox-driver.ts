// ── OpenSandbox SDK-backed driver ──────────────────────────────────────────────
// The live wiring behind the `SandboxDriver` seam in opensandbox-substrate.ts. This is
// the ONLY module that touches @alibaba-group/opensandbox, so the security gate and its
// tests stay SDK-free and run with no network/Docker.
//
// Fail-closed posture (see docs/OPENSANDBOX_EXECD_SECURITY_REVIEW.md): `probePosture`
// reads execd's real per-run self-report from the control plane and reports a layer as
// `active` ONLY when that self-report says so. Anything it cannot read — a missing field,
// an unreadable surface, a control-plane outage — reads `unsupported`/`unknown`/`false`
// (the parser is `parseExecdPosture`, pure and SDK-free), which makes the gate REFUSE. So
// an undeployed or degraded execd correctly refuses rather than assuming protections that
// may not be in force.

import { ConnectionConfig, Sandbox, SandboxException } from '@alibaba-group/opensandbox';
import {
  parseExecdPosture,
  normaliseImageDigest,
  type ExecdSelfReport,
  type ObservedSubstratePosture,
  type SandboxCreateSpec,
  type SandboxDriver,
  type SandboxExecOptions,
  type SandboxIdentity,
  type SandboxRunResult,
} from './opensandbox-substrate.js';

export interface OpenSandboxConnectionOptions {
  readonly domain: string;
  readonly apiKey: string;
  readonly protocol?: 'http' | 'https';
  readonly requestTimeoutSeconds?: number;
}

/** Narrow view of the SDK's command-execution result — a localized seam so this file
 *  does not hard-depend on the SDK's exact exported result type. */
interface RawExecution {
  readonly logs?: {
    readonly stdout?: ReadonlyArray<{ readonly text?: string }>;
    readonly stderr?: ReadonlyArray<{ readonly text?: string }>;
  };
  readonly exitCode?: number | null;
  /** execd per-command metrics, when reported. */
  readonly timedOut?: boolean;
  readonly killedForMemory?: boolean;
  readonly oomKilled?: boolean;
  readonly signal?: string | null;
  readonly peakRssMb?: number | null;
  readonly peakRssBytes?: number | null;
  readonly metrics?: {
    readonly timedOut?: boolean;
    readonly killedForMemory?: boolean;
    readonly oomKilled?: boolean;
    readonly peakRssMb?: number | null;
    readonly peakRssBytes?: number | null;
    readonly signal?: string | null;
  } | null;
}

/**
 * Join SDK log entries while enforcing a byte cap AS WE GO, so an output-flooding candidate
 * never forces the coordinator to allocate the whole (possibly huge) joined string before
 * truncation (C2). We accumulate entry by entry and stop appending once the limit is hit.
 * maxBytes <= 0 means "no cap" (used by direct substrate.runUntrusted, which sets none).
 */
function boundedJoin(
  entries: ReadonlyArray<{ readonly text?: string }> | undefined,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (!entries) return { text: '', truncated: false };
  const unbounded = !Number.isFinite(maxBytes) || maxBytes <= 0;
  const parts: string[] = [];
  let bytes = 0;
  let truncated = false;
  for (const entry of entries) {
    const piece = entry.text ?? '';
    if (piece === '') continue;
    if (unbounded) { parts.push(piece); continue; }
    const pieceBytes = Buffer.byteLength(piece, 'utf8');
    if (bytes + pieceBytes <= maxBytes) {
      parts.push(piece);
      bytes += pieceBytes;
      continue;
    }
    // This piece crosses the cap: take only the bytes that still fit, then stop.
    const room = maxBytes - bytes;
    if (room > 0) parts.push(Buffer.from(piece, 'utf8').subarray(0, room).toString('utf8'));
    truncated = true;
    break;
  }
  return { text: parts.join(''), truncated };
}

/** Loosely-typed view of the live-sandbox introspection surface the driver reads. These
 *  fields are finalised against the deployed execd control plane; each is optional and the
 *  parser treats anything missing as not-in-force, so a surface that does not yet expose a
 *  field refuses rather than assuming it. */
interface SandboxIntrospection {
  /** execd's per-run posture self-report, when the control plane exposes it directly. */
  readonly posture?: unknown;
  readonly status?: unknown;
  /** The resolved outer runtime for this sandbox. */
  readonly runtime?: unknown;
  readonly isolationRuntime?: unknown;
  readonly info?: { readonly runtime?: unknown; readonly imageDigest?: unknown } | null;
  /** The resolved image digest, when the create response carries it. */
  readonly imageDigest?: unknown;
  readonly image?: { readonly digest?: unknown } | null;
  /** Optional accessor forms the SDK may expose instead of plain properties. */
  readonly getPosture?: () => unknown | Promise<unknown>;
  readonly getStatus?: () => unknown | Promise<unknown>;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** Best-effort resolved image digest of a freshly-created sandbox (null when unreadable). */
function readResolvedDigest(sandbox: unknown): string | null {
  const s = sandbox as SandboxIntrospection;
  const raw = str(s.imageDigest) ?? str(s.image?.digest) ?? str(s.info?.imageDigest);
  const digest = normaliseImageDigest(raw);
  return digest === '' ? null : `sha256:${digest}`;
}

/** Read execd's per-run self-report + resolved runtime/digest and shape it for the pure
 *  parser. Throws on an unreadable surface so the caller fails closed. */
async function readExecdSelfReport(sandbox: unknown, resolvedDigest: string | null): Promise<ExecdSelfReport> {
  const s = sandbox as SandboxIntrospection;
  const rawPosture =
    (typeof s.getPosture === 'function' ? await s.getPosture() : undefined) ??
    (typeof s.getStatus === 'function' ? await s.getStatus() : undefined) ??
    s.posture ?? s.status ?? null;
  const posture = (rawPosture && typeof rawPosture === 'object' ? rawPosture : {}) as Record<string, unknown>;
  const layers = (posture.layers && typeof posture.layers === 'object' ? posture.layers : {}) as Record<string, unknown>;
  const runtime = str(posture.isolationRuntime) ?? str(s.runtime) ?? str(s.isolationRuntime) ?? str(s.info?.runtime);
  const digest = str(posture.imageDigest) ?? resolvedDigest;
  return {
    layers: {
      capabilityDrop: str(layers.capabilityDrop),
      seccomp: str(layers.seccomp),
      landlock: str(layers.landlock),
      ebpfAudit: str(layers.ebpfAudit),
      noNewPrivileges: str(layers.noNewPrivileges),
    },
    execdIsInit: posture.execdIsInit === true,
    accessTokenEnforced: posture.accessTokenEnforced === true,
    egressDefaultDeny: posture.egressDefaultDeny === true,
    egressPolicy: str(posture.egressPolicy),
    isolationRuntime: runtime,
    imageDigest: digest,
  };
}

/** Build the image reference for create, pinning by digest when a real SHA256 is given so
 *  the control plane resolves the exact bytes (create-by-digest, C4). */
function pinnedImageReference(image: string, imageHash: string): string {
  const digest = normaliseImageDigest(imageHash);
  if (digest === '') return image;
  if (/@sha256:[0-9a-f]{64}$/i.test(image)) return image; // already digest-pinned
  const repo = image.includes('@') ? image.slice(0, image.indexOf('@')) : image.replace(/:[^/:]+$/, '');
  return `${repo}@sha256:${digest}`;
}

export class OpenSandboxDriver implements SandboxDriver {
  private readonly connection: ConnectionConfig;
  private readonly live = new Map<string, Sandbox>();
  /** Per-sandbox control-plane facts resolved at create time (the digest the create
   *  response reported), reused by probePosture to verify the pin. */
  private readonly meta = new Map<string, { resolvedDigest: string | null }>();

  constructor(opts: OpenSandboxConnectionOptions) {
    this.connection = new ConnectionConfig({
      domain: opts.domain,
      apiKey: opts.apiKey,
      protocol: opts.protocol,
      requestTimeoutSeconds: opts.requestTimeoutSeconds,
    });
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxIdentity> {
    try {
      // Actively CONFIGURE the egress policy on the allocation — do not merely declare it
      // (C5). A trial (requireNoEgress) or a deny-by-default declaration is created with a
      // deny-all network and NO allowlist, so no route exists to be exploited; the gate
      // still reads back the effective policy (probePosture) and refuses an allowlist.
      const denyAll = spec.requireNoEgress === true || spec.declared.networkPolicy === 'deny-by-default';
      const network = denyAll
        ? { policy: 'deny-by-default', egress: 'deny-all', allowlist: [] as string[] }
        : { policy: spec.declared.networkPolicy };
      const sandbox = await Sandbox.create({
        connectionConfig: this.connection,
        // Create by digest when a real SHA256 pin is given, so the control plane resolves
        // the exact bytes rather than a mutable tag (C4 — pin-by-hash provenance).
        image: pinnedImageReference(spec.image, spec.imageHash),
        timeoutSeconds: spec.timeoutSeconds,
        network,
      });
      const sandboxId = String(sandbox.id);
      this.live.set(sandboxId, sandbox);
      // Record the digest the create response resolved. probePosture compares it against
      // the pinned hash; a mismatch or an unreadable digest leaves imageDigestVerified
      // false, so an ALLOWED attestation can never claim a pin that was not observed.
      this.meta.set(sandboxId, { resolvedDigest: readResolvedDigest(sandbox) });
      // imageHash stays the operator-pinned content address (the pin we CLAIM); whether it
      // was actually honoured is decided by probePosture's digest verification, not here.
      return { sandboxId, imageHash: spec.imageHash };
    } catch (err) {
      throw wrap(err, 'create');
    }
  }

  async probePosture(id: SandboxIdentity): Promise<ObservedSubstratePosture> {
    const sandbox = this.live.get(id.sandboxId);
    if (!sandbox) {
      throw new Error(`OpenSandboxDriver.probePosture: unknown sandbox '${id.sandboxId}'`);
    }
    // Read execd's real self-report + resolved runtime/digest. Any failure (unreadable
    // surface, control-plane outage) feeds `null` to the parser, which yields the fully
    // unsupported posture — the gate then refuses. The parser carries all the fail-closed
    // logic and is SDK-free, so the security decision is unit-tested without the SDK.
    let report: ExecdSelfReport | null = null;
    try {
      report = await readExecdSelfReport(sandbox, this.meta.get(id.sandboxId)?.resolvedDigest ?? null);
    } catch {
      report = null;
    }
    return parseExecdPosture(report, { pinnedImageHash: id.imageHash });
  }

  async run(id: SandboxIdentity, command: string | string[], options: SandboxExecOptions = {}): Promise<SandboxRunResult> {
    const sandbox = this.live.get(id.sandboxId);
    if (!sandbox) throw new Error(`OpenSandboxDriver.run: unknown sandbox '${id.sandboxId}'`);
    try {
      // Pass the enforceable per-command limits to execd. A finite timeout cancels a
      // hanging command; the memory cap kills one over budget; cwd/env scope it (C3).
      const commandOptions: Record<string, unknown> = {};
      if (options.cwd) commandOptions.cwd = options.cwd;
      if (options.env) commandOptions.env = options.env;
      if (Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0) {
        commandOptions.timeoutMs = Math.floor(options.timeoutMs as number);
      }
      if (Number.isFinite(options.hardCapMb) && (options.hardCapMb as number) > 0) {
        commandOptions.memoryLimitMb = Math.floor(options.hardCapMb as number);
      }
      const execution = (await sandbox.commands.run(command, commandOptions)) as unknown as RawExecution;
      const m = execution.metrics ?? {};
      const maxBytes = options.maxOutputBytes ?? 0;
      const out = boundedJoin(execution.logs?.stdout, maxBytes);
      const err = boundedJoin(execution.logs?.stderr, maxBytes);
      const peakRssMb = execution.peakRssMb ?? m.peakRssMb ??
        (typeof (execution.peakRssBytes ?? m.peakRssBytes) === 'number'
          ? (execution.peakRssBytes ?? m.peakRssBytes)! / (1024 * 1024)
          : null);
      return {
        stdout: out.text,
        stderr: err.text,
        exitCode: execution.exitCode ?? null,
        peakRssMb,
        timedOut: (execution.timedOut ?? m.timedOut) === true,
        killedForMemory: (execution.killedForMemory ?? m.killedForMemory ?? execution.oomKilled ?? m.oomKilled) === true,
        truncated: out.truncated || err.truncated,
        signal: execution.signal ?? m.signal ?? null,
      };
    } catch (err) {
      throw wrap(err, 'run');
    }
  }

  async putPath(id: SandboxIdentity, hostPath: string, sandboxPath: string): Promise<void> {
    const sandbox = this.live.get(id.sandboxId);
    if (!sandbox) throw new Error(`OpenSandboxDriver.putPath: unknown sandbox '${id.sandboxId}'`);
    try {
      // The SDK's filesystem bridge: upload a host file/tree to a sandbox path. The exact
      // method is finalised against the deployed control plane; a throw fails the trial
      // closed rather than running a stage on empty inputs.
      const fs = (sandbox as unknown as { filesystem?: { upload?: (h: string, s: string) => Promise<void> }; upload?: (h: string, s: string) => Promise<void> });
      if (typeof fs.filesystem?.upload === 'function') await fs.filesystem.upload(hostPath, sandboxPath);
      else if (typeof fs.upload === 'function') await fs.upload(hostPath, sandboxPath);
      else throw new Error('OpenSandbox SDK exposes no filesystem upload');
    } catch (err) {
      throw wrap(err, 'putPath');
    }
  }

  async getPath(id: SandboxIdentity, sandboxPath: string, hostPath: string): Promise<void> {
    const sandbox = this.live.get(id.sandboxId);
    if (!sandbox) throw new Error(`OpenSandboxDriver.getPath: unknown sandbox '${id.sandboxId}'`);
    try {
      const fs = (sandbox as unknown as { filesystem?: { download?: (s: string, h: string) => Promise<void> }; download?: (s: string, h: string) => Promise<void> });
      if (typeof fs.filesystem?.download === 'function') await fs.filesystem.download(sandboxPath, hostPath);
      else if (typeof fs.download === 'function') await fs.download(sandboxPath, hostPath);
      else throw new Error('OpenSandbox SDK exposes no filesystem download');
    } catch (err) {
      throw wrap(err, 'getPath');
    }
  }

  async destroy(id: SandboxIdentity): Promise<void> {
    const sandbox = this.live.get(id.sandboxId);
    if (!sandbox) return;
    // Remote termination first. The SDK's close() only releases local resources, so if
    // kill() fails we must NOT drop the handle — a retry has to be able to kill it again,
    // and the failure must surface rather than silently orphaning a live sandbox (C8).
    try {
      await sandbox.kill();
    } catch (err) {
      throw wrap(err, 'destroy(kill)');
    }
    // Confirmed terminated — now release the local handle and client resources.
    this.live.delete(id.sandboxId);
    this.meta.delete(id.sandboxId);
    await sandbox.close();
  }
}

function wrap(err: unknown, op: string): Error {
  if (err instanceof SandboxException) {
    return new Error(`OpenSandbox ${op} failed: [${err.error.code}] ${err.error.message ?? ''}`);
  }
  return err instanceof Error ? err : new Error(`OpenSandbox ${op} failed: ${String(err)}`);
}
