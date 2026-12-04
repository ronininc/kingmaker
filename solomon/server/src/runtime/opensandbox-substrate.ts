// ── OpenSandbox execution substrate (digital-twin isolated floor) ─────────────
// Wires OpenSandbox in as the isolated execution floor beneath Solomon's existing
// self-extension loop (capability gap → sandbox candidate → test → import/reverse).
// The loop is unchanged; this is a SUBSTRATE under it.
//
// SECURITY INVERSION (see docs/OPENSANDBOX_EXECD_SECURITY_REVIEW.md):
// OpenSandbox's execd is NOT a sandbox by itself — by design it runs untrusted code
// at the container's full ceiling, with cap-drop / seccomp / Landlock / eBPF OFF by
// default and FAIL-OPEN when on. Solomon must not inherit that posture. This module
// makes the opposite guarantee: untrusted candidate code is REFUSED unless every
// mitigation from the Phase-1 review is provably in force — fail CLOSED. Anything we
// cannot observe as `active` counts as not-in-force, so it refuses.
//
// The pure gate (`evaluateSubstrateReadiness`) carries all the security logic and has
// zero SDK / network / Docker dependency, so it is fully unit-testable on the 8 GB
// host. The live SDK coupling is isolated in `createOpenSandboxDriver` behind the
// `SandboxDriver` seam.

// ── Isolation / posture vocabulary ────────────────────────────────────────────

/** The outer isolation runtime chosen at sandbox-create time. execd runs INSIDE this;
 *  it is the real trust boundary. `runc`/`unknown` share the host kernel and are
 *  therefore not acceptable for hostile code (review finding C1). */
export type IsolationRuntime = 'gvisor' | 'kata' | 'firecracker' | 'runc' | 'unknown';

/** Outer runtimes that give untrusted code a second boundary below the host kernel. */
export const KERNEL_ISOLATING_RUNTIMES: ReadonlySet<IsolationRuntime> = new Set<IsolationRuntime>([
  'gvisor',
  'kata',
  'firecracker',
]);

/** execd self-reports each defensive layer as one of these. We treat anything that is
 *  not `active` as not-in-force (fail closed). */
export type LayerState = 'active' | 'degraded' | 'unsupported';

export type NetworkPolicyMode = 'deny-by-default' | 'allowlist' | 'tor-only' | 'open' | 'unknown';

/** What the operator/control-plane ASKED the runtime + execd to enforce for this run. */
export interface DeclaredSubstrateConfig {
  readonly isolationRuntime: IsolationRuntime;
  /** execd launched with `[hardening] enabled`. */
  readonly hardeningEnabled: boolean;
  /** execd launched with `[landlock] enabled`. */
  readonly landlockEnabled: boolean;
  /** `runtime.execd_run_as_init=true` — so the floor also covers /code kernels + entrypoint. */
  readonly execdRunAsInit: boolean;
  /** execd granted CAP_SETPCAP, so cap-drop does not silently degrade (fail-open H3). */
  readonly capSetpcapGranted: boolean;
  /** A non-empty `EXECD_ACCESS_TOKEN` is injected. The token VALUE never lives here. */
  readonly accessTokenConfigured: boolean;
  /** execd control API (TCP/44772) bound to loopback only. */
  readonly controlApiLoopbackOnly: boolean;
  /** TCP/44772 firewalled from both the guest and the network. */
  readonly controlApiFirewalled: boolean;
  /** The components/egress default-deny gateway is deployed AND all guest traffic is
   *  forced through it with no alternate route. */
  readonly egressGatewayMandatory: boolean;
  /** Guest network namespace is NOT shared (bwrap `--unshare-net`); H1. */
  readonly networkNamespaceUnshared: boolean;
  /** The egress policy actually in force. */
  readonly networkPolicy: NetworkPolicyMode;
  /** seccomp is an allowlist, or a denylist that includes io_uring_setup/enter/register (H2). */
  readonly seccompIoUringDenied: boolean;
  /** No secrets are present on the container filesystem bind-mounted into the guest (M1). */
  readonly noSecretsOnContainerFs: boolean;
  /** `bwrap`/`setpriv` resolved from trusted absolute paths, not $PATH (M2). */
  readonly trustedToolPaths: boolean;
  /** The `execd-ebpf` audit build variant is running, so exec/connect/privilege events
   *  are recorded for the audit attestation (L2 / build-order attestation requirement). */
  readonly ebpfAuditVariant: boolean;
}

/** What execd's per-layer self-report OBSERVED to be true at run time. Any layer we
 *  cannot read is reported `unsupported` by the probe, which fails the gate closed. */
export interface ObservedSubstratePosture {
  readonly capabilityDrop: LayerState;
  readonly seccomp: LayerState;
  readonly landlock: LayerState;
  readonly ebpfAudit: LayerState;
  /** execd confirmed PR_SET_NO_NEW_PRIVS is active. It is a fail-open hardening step in
   *  the review (H3), so the gate must observe it, not assume it. */
  readonly noNewPrivileges: LayerState;
  /** execd confirmed it is the sandbox init (PID 1), so the floor covers everything. */
  readonly execdIsInit: boolean;
  /** execd confirmed the control API required a token for this allocation. */
  readonly accessTokenEnforced: boolean;
  /** The egress gateway confirmed default-deny for this sandbox. */
  readonly egressDefaultDeny: boolean;
  /** The outer isolation runtime the control plane ACTUALLY selected for this sandbox,
   *  read back from the live sandbox — not the caller's declaration. 'unknown' when the
   *  probe cannot read it (fails the gate closed). */
  readonly isolationRuntime: IsolationRuntime;
  /** The sandbox's resolved image digest was verified to equal the pinned imageHash
   *  (created-by-digest or compared post-create). False ⇒ the attestation cannot claim a
   *  pinned image, so the gate refuses. */
  readonly imageDigestVerified: boolean;
}

export interface SandboxIdentity {
  readonly sandboxId: string;
  /** Content address of the sandbox image (SHA256), for pin-by-hash provenance. */
  readonly imageHash: string;
}

// ── execd self-report → observed posture (pure, SDK-free, fail-closed) ──────────
//
// The live driver reads execd's real self-report from the control plane and hands the
// raw document here. This parser is where the fail-closed security logic lives, so it is
// kept SDK-free and unit-testable: anything a layer does not clearly self-report as
// `active`/`degraded` reads `unsupported`, every boolean must be literally `true`, an
// unrecognised outer runtime reads `unknown`, and the image digest is verified ONLY when
// a 64-hex resolved digest equals the 64-hex pinned hash. A `null` report (control-plane
// outage / unreadable surface) yields the fully-unsupported posture, so the gate refuses.

/** The raw per-run self-report execd publishes through the control plane. Every field is
 *  optional and loosely typed because it crosses a process/network boundary; the parser
 *  below normalises it conservatively. */
export interface ExecdSelfReport {
  readonly layers?: {
    readonly capabilityDrop?: string | null;
    readonly seccomp?: string | null;
    readonly landlock?: string | null;
    readonly ebpfAudit?: string | null;
    readonly noNewPrivileges?: string | null;
  } | null;
  /** execd confirms it is PID 1 of the sandbox. */
  readonly execdIsInit?: boolean | null;
  /** The control API required the access token for this allocation. */
  readonly accessTokenEnforced?: boolean | null;
  /** The egress gateway confirmed default-deny for this sandbox. */
  readonly egressDefaultDeny?: boolean | null;
  /** The EFFECTIVE egress policy the gateway resolved for this allocation. A 'deny-by-
   *  default' gateway that still carries an allowlist (or a tor route) permits a route, so
   *  it does not count as no-egress for a trial — reported here so the parser can refuse
   *  it rather than trusting the default-deny boolean alone (C5). */
  readonly egressPolicy?: string | null;
  /** The outer runtime execd observes it is running inside ('gvisor'/'kata'/…/'runc'). */
  readonly isolationRuntime?: string | null;
  /** The resolved image digest of this sandbox (sha256[:]<64 hex>), from the control plane. */
  readonly imageDigest?: string | null;
}

/** Normalise one execd layer self-report. Only an explicit `active`/`degraded` survives;
 *  anything else (missing, empty, unknown token) is `unsupported` so the gate fails closed. */
export function parseLayerState(raw: string | null | undefined): LayerState {
  switch (String(raw ?? '').trim().toLowerCase()) {
    case 'active': return 'active';
    case 'degraded': return 'degraded';
    default: return 'unsupported';
  }
}

/** Normalise the outer runtime execd reports. An unrecognised value is `unknown` (refuses). */
export function parseIsolationRuntime(raw: string | null | undefined): IsolationRuntime {
  const value = String(raw ?? '').trim().toLowerCase();
  return (['gvisor', 'kata', 'firecracker', 'runc'] as const).some((r) => r === value)
    ? (value as IsolationRuntime)
    : 'unknown';
}

/** A SHA256 content address reduced to its bare 64-hex form (empty when not a real digest). */
export function normaliseImageDigest(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(value) ? value : '';
}

/** Turn execd's raw self-report into the observed posture the gate consumes. Pure and
 *  fail-closed: `null`/partial input yields unsupported/unknown/false, never an optimistic
 *  default. The image digest is verified only when a real resolved digest equals the pin. */
export function parseExecdPosture(
  report: ExecdSelfReport | null | undefined,
  opts: { readonly pinnedImageHash: string },
): ObservedSubstratePosture {
  const r = report ?? {};
  const layers = r.layers ?? {};
  const pinned = normaliseImageDigest(opts.pinnedImageHash);
  const resolved = normaliseImageDigest(r.imageDigest);
  // Default-deny only counts when the EFFECTIVE policy leaves NO route. If execd reports an
  // effective policy that permits one (allowlist / tor-only / open), the default-deny
  // boolean is not enough — downgrade it so the gate refuses (C5). An absent/deny-by-default
  // policy is treated as no-route.
  const effectivePolicy = String(r.egressPolicy ?? '').trim().toLowerCase();
  const policyPermitsRoute = effectivePolicy === 'allowlist' || effectivePolicy === 'tor-only' || effectivePolicy === 'open';
  return {
    capabilityDrop: parseLayerState(layers.capabilityDrop),
    seccomp: parseLayerState(layers.seccomp),
    landlock: parseLayerState(layers.landlock),
    ebpfAudit: parseLayerState(layers.ebpfAudit),
    noNewPrivileges: parseLayerState(layers.noNewPrivileges),
    execdIsInit: r.execdIsInit === true,
    accessTokenEnforced: r.accessTokenEnforced === true,
    egressDefaultDeny: r.egressDefaultDeny === true && !policyPermitsRoute,
    isolationRuntime: parseIsolationRuntime(r.isolationRuntime),
    // Verified only when both sides are real 64-hex digests and equal — a mutable tag or a
    // mismatch leaves it false, so the attestation can never claim an unpinned image (C4).
    imageDigestVerified: pinned !== '' && resolved !== '' && pinned === resolved,
  };
}

// ── Mitigations (each ties a hard requirement to a review finding) ─────────────

export type MitigationId =
  | 'MASTER_ENABLE'
  | 'OUTER_ISOLATION'
  | 'HARDENING_FLOOR'
  | 'CONTROL_API_AUTH'
  | 'EGRESS_CONFINEMENT'
  | 'SECCOMP_HARDENED'
  | 'HOST_SECRET_HYGIENE'
  | 'AUDIT_ATTESTATION';

export interface MitigationSpec {
  readonly id: MitigationId;
  readonly finding: string;
  readonly summary: string;
}

export const MITIGATIONS: readonly MitigationSpec[] = [
  { id: 'MASTER_ENABLE', finding: '—', summary: 'Live untrusted execution explicitly enabled (SOLOMON_OPENSANDBOX_EXEC_ENABLED=1).' },
  { id: 'OUTER_ISOLATION', finding: 'C1', summary: 'Outer runtime is gVisor/Kata/microVM — a real boundary below the host kernel, not plain runc.' },
  { id: 'HARDENING_FLOOR', finding: 'C1/H3', summary: 'Hardening + Landlock on, execd-as-init, CAP_SETPCAP granted, and cap-drop/seccomp/landlock observed active (not fail-open).' },
  { id: 'CONTROL_API_AUTH', finding: 'C2', summary: 'execd access token configured + enforced, control API loopback-only and firewalled.' },
  { id: 'EGRESS_CONFINEMENT', finding: 'H1', summary: 'Egress gateway mandatory + default-deny, network namespace unshared, policy allowlist/tor-only.' },
  { id: 'SECCOMP_HARDENED', finding: 'H2', summary: 'seccomp active and io_uring denied.' },
  { id: 'HOST_SECRET_HYGIENE', finding: 'M1/M2', summary: 'No secrets on the container filesystem; bwrap/setpriv pinned to trusted absolute paths.' },
  { id: 'AUDIT_ATTESTATION', finding: 'L2', summary: 'execd-ebpf audit variant active so every driven action is recorded.' },
] as const;

export interface Refusal {
  readonly mitigation: MitigationId;
  readonly finding: string;
  readonly reason: string;
}

// ── Attestation (the audit-entry record the build order requires) ──────────────

export interface SubstrateAttestation {
  readonly sandboxId: string;
  /** The caller-pinned image hash. Trustworthy only when imageDigestVerified is true. */
  readonly imageHash: string;
  /** The resolved image digest was verified to equal imageHash. */
  readonly imageDigestVerified: boolean;
  /** The runtime the caller declared. */
  readonly isolationLevel: IsolationRuntime;
  /** The runtime observed from the live sandbox. A trustworthy attestation has
   *  isolationLevelObserved === isolationLevel and both kernel-isolating. */
  readonly isolationLevelObserved: IsolationRuntime;
  readonly networkPolicy: NetworkPolicyMode;
  readonly layers: {
    readonly capabilityDrop: LayerState;
    readonly seccomp: LayerState;
    readonly landlock: LayerState;
    readonly ebpfAudit: LayerState;
    readonly noNewPrivileges: LayerState;
  };
  readonly execdIsInit: boolean;
  readonly verdict: 'ALLOWED' | 'REFUSED';
  readonly satisfiedMitigations: readonly MitigationId[];
  readonly refusedMitigations: readonly MitigationId[];
  readonly evaluatedAt: string;
}

/** The canonical sandbox-attestation record attached to a test run's audit entry
 *  (build-order requirement: sandbox ID, isolation level, image hash, network policy —
 *  plus the per-layer states and the gate verdict so the entry proves what was enforced). */
export interface AttestationAuditRecord {
  readonly sandboxId: string;
  readonly isolationLevel: IsolationRuntime;
  readonly isolationLevelObserved: IsolationRuntime;
  readonly imageHash: string;
  readonly imageDigestVerified: boolean;
  readonly networkPolicy: NetworkPolicyMode;
  readonly layers: SubstrateAttestation['layers'];
  readonly execdIsInit: boolean;
  readonly verdict: 'ALLOWED' | 'REFUSED';
  readonly satisfiedMitigations: readonly MitigationId[];
  readonly refusedMitigations: readonly MitigationId[];
  readonly evaluatedAt: string;
}

/** Project an attestation to the record embedded in an audit entry. `null` in ⇒ `null`
 *  out (the host path ran, no OpenSandbox attestation to record). */
export function attestationAuditRecord(att: SubstrateAttestation | null): AttestationAuditRecord | null {
  if (!att) return null;
  return {
    sandboxId: att.sandboxId,
    isolationLevel: att.isolationLevel,
    isolationLevelObserved: att.isolationLevelObserved,
    imageHash: att.imageHash,
    imageDigestVerified: att.imageDigestVerified,
    networkPolicy: att.networkPolicy,
    layers: att.layers,
    execdIsInit: att.execdIsInit,
    verdict: att.verdict,
    satisfiedMitigations: att.satisfiedMitigations,
    refusedMitigations: att.refusedMitigations,
    evaluatedAt: att.evaluatedAt,
  };
}

export interface SubstrateReadinessInput {
  readonly identity: SandboxIdentity;
  readonly declared: DeclaredSubstrateConfig;
  readonly observed: ObservedSubstratePosture;
  /** The master flag, passed in rather than read from env so the gate stays pure/testable. */
  readonly execEnabled: boolean;
  /** Capability-trial callers set this: the trial's invariant is that candidate code has
   *  NO network at all, so an allowlist / tor-only policy (which permits a route) is not
   *  enough — only a deny-all policy with no permitted route satisfies egress (C9). */
  readonly requireNoEgress?: boolean;
}

export interface SubstrateReadiness {
  readonly allowed: boolean;
  readonly refusals: readonly Refusal[];
  readonly attestation: SubstrateAttestation;
}

/**
 * The security core. Pure, deterministic, fail-closed. Returns the readiness decision
 * plus the attestation to persist on the audit entry whether allowed or refused.
 *
 * A mitigation is satisfied only when it is PROVABLY in force — declared intent AND the
 * matching observed layer state. Missing observation ⇒ not satisfied ⇒ refuse.
 */
export function evaluateSubstrateReadiness(input: SubstrateReadinessInput): SubstrateReadiness {
  const { declared: d, observed: o } = input;
  const refusals: Refusal[] = [];
  const satisfied: MitigationId[] = [];

  const require = (id: MitigationId, ok: boolean, reason: string): void => {
    const spec = MITIGATIONS.find((m) => m.id === id);
    const finding = spec ? spec.finding : '—';
    if (ok) satisfied.push(id);
    else refusals.push({ mitigation: id, finding, reason });
  };

  // 0. Master switch — off by default, mirrors SOLOMON_TWIN_EXEC_ENABLED.
  require('MASTER_ENABLE', input.execEnabled === true,
    'live untrusted execution is disabled (SOLOMON_OPENSANDBOX_EXEC_ENABLED!=1) — refusing');

  // 1. C1 — outer isolation must be a real boundary below the host kernel, and the
  // runtime the control plane ACTUALLY selected must be observed to match the declaration
  // (not trusted from the caller), with the image digest verified against the pin.
  require('OUTER_ISOLATION',
    KERNEL_ISOLATING_RUNTIMES.has(d.isolationRuntime) &&
    KERNEL_ISOLATING_RUNTIMES.has(o.isolationRuntime) &&
    o.isolationRuntime === d.isolationRuntime &&
    o.imageDigestVerified === true,
    `outer isolation not proven (need gVisor/Kata/Firecracker declared AND observed-equal, plus a verified image digest; declared '${d.isolationRuntime}', observed '${o.isolationRuntime}', digestVerified ${o.imageDigestVerified})`);

  // 2. C1/H3 — hardening floor declared AND observed active (not fail-open, covers
  // everything). no_new_privs is a fail-open step in the review, so it is observed too.
  require('HARDENING_FLOOR',
    d.hardeningEnabled && d.landlockEnabled && d.execdRunAsInit && d.capSetpcapGranted &&
    o.execdIsInit && o.capabilityDrop === 'active' && o.landlock === 'active' && o.noNewPrivileges === 'active',
    'hardening floor not provably active (need hardening+landlock enabled, execd-as-init, CAP_SETPCAP, and observed cap-drop+landlock+no_new_privs active)');

  // 3. C2 — control API authenticated, loopback-only, firewalled.
  require('CONTROL_API_AUTH',
    d.accessTokenConfigured && o.accessTokenEnforced && d.controlApiLoopbackOnly && d.controlApiFirewalled,
    'execd control API not locked down (need token configured+enforced, loopback-only, firewalled)');

  // 4. H1 — egress confined. A capability trial (requireNoEgress) needs a deny-ALL policy
  // with no permitted route; the probe to 1.1.1.1 being denied does not prove isolation if
  // an allowlist or Tor route remains open (C9). General use may run allowlist/tor-only.
  const egressPolicyOk = input.requireNoEgress === true
    ? d.networkPolicy === 'deny-by-default'
    : (d.networkPolicy === 'allowlist' || d.networkPolicy === 'tor-only' || d.networkPolicy === 'deny-by-default');
  require('EGRESS_CONFINEMENT',
    d.egressGatewayMandatory && o.egressDefaultDeny && d.networkNamespaceUnshared && egressPolicyOk,
    input.requireNoEgress === true
      ? `egress not confined for a trial (need mandatory default-deny gateway, unshared netns, and a deny-all policy with NO permitted route; saw '${d.networkPolicy}')`
      : `egress not confined (need mandatory default-deny gateway, unshared netns, allowlist/tor-only/deny-by-default policy; saw '${d.networkPolicy}')`);

  // 5. H2 — seccomp active and io_uring denied.
  require('SECCOMP_HARDENED', o.seccomp === 'active' && d.seccompIoUringDenied,
    'seccomp not hardened (need observed seccomp active and io_uring_setup/enter/register denied)');

  // 6. M1/M2 — host secret hygiene + pinned tool paths.
  require('HOST_SECRET_HYGIENE', d.noSecretsOnContainerFs && d.trustedToolPaths,
    'host hygiene unmet (need no secrets on container FS and bwrap/setpriv pinned to trusted absolute paths)');

  // 7. L2 — eBPF audit variant active so the run is recorded for attestation.
  require('AUDIT_ATTESTATION', d.ebpfAuditVariant && o.ebpfAudit === 'active',
    'eBPF audit not active (need the execd-ebpf build variant so driven actions are recorded)');

  const allowed = refusals.length === 0;
  const attestation: SubstrateAttestation = {
    sandboxId: input.identity.sandboxId,
    imageHash: input.identity.imageHash,
    imageDigestVerified: o.imageDigestVerified,
    isolationLevel: d.isolationRuntime,
    isolationLevelObserved: o.isolationRuntime,
    networkPolicy: d.networkPolicy,
    layers: {
      capabilityDrop: o.capabilityDrop,
      seccomp: o.seccomp,
      landlock: o.landlock,
      ebpfAudit: o.ebpfAudit,
      noNewPrivileges: o.noNewPrivileges,
    },
    execdIsInit: o.execdIsInit,
    verdict: allowed ? 'ALLOWED' : 'REFUSED',
    satisfiedMitigations: satisfied,
    refusedMitigations: refusals.map((r) => r.mitigation),
    evaluatedAt: new Date().toISOString(),
  };

  return { allowed, refusals, attestation };
}

/** Read the master enable flag from the environment (the one impure boundary). */
export function substrateExecEnabledFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLOMON_OPENSANDBOX_EXEC_ENABLED === '1';
}

// ── Refusal error ──────────────────────────────────────────────────────────────

export class SubstrateRefusedError extends Error {
  override readonly name = 'SubstrateRefusedError';
  readonly refusals: readonly Refusal[];
  readonly attestation: SubstrateAttestation;
  /** The refused sandbox's identity, so a caller can retry termination if cleanup failed. */
  readonly identity: SandboxIdentity;
  /** Set when tearing the refused sandbox down ALSO failed — the remote allocation may
   *  leak until its lifetime expires, so the failure is surfaced, never swallowed (C2). */
  cleanupError?: Error;
  constructor(refusals: readonly Refusal[], attestation: SubstrateAttestation, identity: SandboxIdentity) {
    super(
      `OpenSandbox substrate refused untrusted execution: ` +
        refusals.map((r) => `[${r.mitigation}/${r.finding}] ${r.reason}`).join('; '),
    );
    this.refusals = refusals;
    this.attestation = attestation;
    this.identity = identity;
  }
}

/**
 * A session failed to OPEN before the gate ran (create succeeded but probePosture threw,
 * e.g. a control-plane outage). Symmetric with SubstrateRefusedError: it carries the
 * created sandbox's identity and, when teardown ALSO failed, the cleanupError — so the
 * leaked allocation is surfaced and retryable, never silently dropped (C2 round 2).
 */
export class SubstrateOpenError extends Error {
  override readonly name = 'SubstrateOpenError';
  /** The created sandbox's identity, so a caller can retry termination if cleanup failed. */
  readonly identity: SandboxIdentity;
  /** The underlying open failure (e.g. the probe error). */
  readonly cause: Error;
  /** Set when teardown of the half-open sandbox ALSO failed — the allocation may leak. */
  cleanupError?: Error;
  constructor(cause: Error, identity: SandboxIdentity) {
    super(`OpenSandbox session failed to open: ${cause.message}`);
    this.cause = cause;
    this.identity = identity;
  }
}

// ── Driver seam (isolates the SDK; swap a fake in tests) ────────────────────────

/** Enforceable per-command limits + context the driver applies inside the sandbox. The
 *  sandbox lifetime (SandboxCreateSpec.timeoutSeconds) is a whole-session ceiling; THESE
 *  are the per-stage limits a trial relies on (C3 round 1). */
export interface SandboxExecOptions {
  /** Working directory inside the sandbox (a translated sandbox path, not a host path). */
  readonly cwd?: string;
  /** Scrubbed environment for the command. */
  readonly env?: NodeJS.ProcessEnv;
  /** Per-command wall-clock limit (ms). execd cancels the command when it is exceeded and
   *  the result's `timedOut` is set. */
  readonly timeoutMs?: number;
  /** Hard memory cap (MB). execd kills the command when peak RSS exceeds it and the
   *  result's `killedForMemory` is set. */
  readonly hardCapMb?: number;
  /** Max stdout+stderr bytes to return; the driver bounds capture and sets `truncated`
   *  when the limit is hit, so a flooding candidate cannot exhaust coordinator memory. */
  readonly maxOutputBytes?: number;
}

export interface SandboxRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  /** Peak RSS (MB) for the run, when execd metrics report it; drives the trial's
   *  memory-budget check. Absent/null means not measured. */
  readonly peakRssMb?: number | null;
  /** execd cancelled the command because it exceeded the per-command timeout. */
  readonly timedOut?: boolean;
  /** execd killed the command because peak RSS exceeded the hard cap. */
  readonly killedForMemory?: boolean;
  /** Output was bounded at maxOutputBytes and the rest dropped. */
  readonly truncated?: boolean;
  /** Terminating signal name, when execd reports one. */
  readonly signal?: string | null;
}

/** Minimal lifecycle + exec surface the substrate needs. The SDK-backed implementation
 *  lives in `createOpenSandboxDriver`; tests supply a fake. */
export interface SandboxDriver {
  /** Create the sandbox and return its identity (id + image hash). */
  create(spec: SandboxCreateSpec): Promise<SandboxIdentity>;
  /** Read execd's per-layer self-report for the live sandbox. Unknowable layers MUST be
   *  reported `unsupported` so the gate fails closed. */
  probePosture(id: SandboxIdentity): Promise<ObservedSubstratePosture>;
  /** Run a command inside the (already-gated) sandbox under enforceable per-command
   *  limits. The driver MUST honour options.timeoutMs/hardCapMb and report real
   *  timedOut/killedForMemory/truncated from execd metrics. */
  run(id: SandboxIdentity, command: string | string[], options?: SandboxExecOptions): Promise<SandboxRunResult>;
  /** Tear the sandbox down. Must be safe to call after a refusal. */
  destroy(id: SandboxIdentity): Promise<void>;
  /** Upload a host path (file or directory tree) into the sandbox at `sandboxPath`.
   *  Optional capability: a driver without it cannot stage trial inputs, so a remote
   *  trial that needs staging fails closed rather than silently running on empty inputs. */
  putPath?(id: SandboxIdentity, hostPath: string, sandboxPath: string): Promise<void>;
  /** Download a sandbox path (file or directory tree) back to the host, so host-side
   *  inspection (e.g. readdirSync after a contained extract) sees the real output. */
  getPath?(id: SandboxIdentity, sandboxPath: string, hostPath: string): Promise<void>;
}

export interface SandboxCreateSpec {
  readonly image: string;
  /** Operator-pinned SHA256 content address of the image (pin-by-hash provenance). */
  readonly imageHash: string;
  readonly declared: DeclaredSubstrateConfig;
  readonly timeoutSeconds?: number;
  /** Set by capability-trial callers: require a deny-all egress policy (no permitted
   *  route), since a trial's invariant is that candidate code has no network (C9). */
  readonly requireNoEgress?: boolean;
}

export interface SubstrateRunOutcome {
  readonly result: SandboxRunResult;
  readonly attestation: SubstrateAttestation;
}

export interface OpenSandboxSubstrateOptions {
  /** Override the master flag (defaults to the env read). Keep for tests. */
  readonly execEnabled?: boolean;
}

/**
 * A gated, open sandbox. The fail-closed gate ran once at `openSession`; every `run`
 * here executes in the SAME sandbox — so a trial's network-denial probe and its
 * candidate code share one containment, exactly as the host path requires. `close` is
 * idempotent.
 */
export interface SubstrateSession {
  readonly attestation: SubstrateAttestation;
  run(command: string | string[], options?: SandboxExecOptions): Promise<SandboxRunResult>;
  close(): Promise<void>;
  /** Stage a host path into the sandbox, when the driver supports it (else undefined). */
  readonly putPath?: (hostPath: string, sandboxPath: string) => Promise<void>;
  /** Collect a sandbox path back to the host, when the driver supports it (else undefined). */
  readonly getPath?: (sandboxPath: string, hostPath: string) => Promise<void>;
}

/**
 * The substrate the self-extension loop calls. It creates a sandbox, probes its real
 * posture, runs the fail-closed gate, and only then executes untrusted candidate code.
 * On refusal it tears the sandbox down and throws `SubstrateRefusedError` carrying the
 * attestation — so a refusal is auditable exactly like a run.
 */
export class OpenSandboxSubstrate {
  private readonly driver: SandboxDriver;
  private readonly execEnabled: boolean;

  constructor(driver: SandboxDriver, opts: OpenSandboxSubstrateOptions = {}) {
    this.driver = driver;
    this.execEnabled = opts.execEnabled ?? substrateExecEnabledFromEnv();
  }

  /**
   * Create + probe + gate. Returns an open, gated session for repeated runs in one
   * containment. On refusal the sandbox is torn down and `SubstrateRefusedError` (with
   * the attestation) is thrown — nothing ever runs.
   */
  async openSession(spec: SandboxCreateSpec): Promise<SubstrateSession> {
    const identity = await this.driver.create(spec);
    let observed: ObservedSubstratePosture;
    try {
      observed = await this.driver.probePosture(identity);
    } catch (err) {
      // Tear the half-open sandbox down. If teardown ALSO fails, do NOT swallow it: wrap
      // both the probe error and the cleanup failure (with the identity) in a
      // SubstrateOpenError so the leaked allocation is visible and retryable — symmetric
      // with the refusal path (C2 round 2).
      const cause = err instanceof Error ? err : new Error(String(err));
      const open = new SubstrateOpenError(cause, identity);
      try {
        await this.driver.destroy(identity);
      } catch (cleanupErr) {
        open.cleanupError = cleanupErr instanceof Error ? cleanupErr : new Error(String(cleanupErr));
      }
      throw open;
    }
    const readiness = evaluateSubstrateReadiness({
      identity,
      declared: spec.declared,
      observed,
      execEnabled: this.execEnabled,
      requireNoEgress: spec.requireNoEgress,
    });
    if (!readiness.allowed) {
      const refused = new SubstrateRefusedError(readiness.refusals, readiness.attestation, identity);
      // Tear the refused sandbox down, but do NOT swallow a teardown failure — surface it
      // on the error (with the identity) so the leak is visible and retryable (C2).
      try {
        await this.driver.destroy(identity);
      } catch (cleanupErr) {
        refused.cleanupError = cleanupErr instanceof Error ? cleanupErr : new Error(String(cleanupErr));
      }
      throw refused;
    }
    const driver = this.driver;
    let closed = false;
    return {
      attestation: readiness.attestation,
      run: (command, options) => driver.run(identity, command, options),
      putPath: driver.putPath ? (hostPath, sandboxPath) => driver.putPath!(identity, hostPath, sandboxPath) : undefined,
      getPath: driver.getPath ? (sandboxPath, hostPath) => driver.getPath!(identity, sandboxPath, hostPath) : undefined,
      close: async () => {
        if (closed) return;
        // Propagate a teardown failure instead of swallowing it, and leave `closed` false
        // so the caller can retry — a failed remote kill must not look like success (C8).
        await driver.destroy(identity);
        closed = true;
      },
    };
  }

  /**
   * Retry tearing down a sandbox whose earlier teardown failed — a LEAKED allocation
   * (its identity comes off a SubstrateRefusedError / SubstrateOpenError cleanupError).
   * Safe to call repeatedly; it delegates to the driver's idempotent destroy and
   * propagates a persistent failure so the caller knows the leak is not yet reclaimed.
   */
  async terminate(identity: SandboxIdentity): Promise<void> {
    await this.driver.destroy(identity);
  }

  /** Create + gate + run a single command. Convenience over `openSession`. */
  async runUntrusted(spec: SandboxCreateSpec, command: string | string[]): Promise<SubstrateRunOutcome> {
    const session = await this.openSession(spec);
    try {
      const result = await session.run(command);
      return { result, attestation: session.attestation };
    } finally {
      await session.close();
    }
  }
}
