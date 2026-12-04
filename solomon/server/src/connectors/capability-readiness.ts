// Connector capability readiness — the probe-backed truth layer.
//
// North Star: "Fix connector false positives. Configuration means
// CONFIGURED_UNVERIFIED, never READY." This module is the single authoritative
// source of per-capability connector readiness. It is ADDITIVE to (and kept
// separate from) the existing per-connector ConnectorHealth scalar — health
// colours describe transport liveness, this machine describes whether a
// *specific capability* (a read or a write) has been PROVEN by a live probe.
//
// Invariants enforced in code (not by convention):
//   1. lane === 'mock'  => DEMO_FIXTURE, always. A fixture can NEVER report a
//      live-verified state, so mock evidence can never masquerade as live.
//   2. configured but not probed => CONFIGURED_UNVERIFIED. Configuration alone
//      (a stored credential ref) never yields READY/VERIFIED.
//   3. a write capability stays WRITE_GATED_UNPROVEN until a governed dry-run
//      proves the write path; even then it is VERIFIED_WRITE_GATED — proven but
//      still gated, never auto-executing.
//   4. a VERIFIED_* result older than its TTL becomes STALE on read.
//   5. transport / auth / scope failures are distinguished, never collapsed.
//
// The state is derived deterministically from explicit inputs so it is fully
// unit-testable without a network. `probeCapabilityReadiness` is the live entry
// point that runs a real probe function, times it, and classifies the outcome.

import { randomUUID } from 'node:crypto';

export const CAPABILITY_READINESS_STATES = [
  'NOT_CONFIGURED',
  'CONFIGURED_UNVERIFIED',
  'VERIFYING',
  'VERIFIED_READ',
  'WRITE_GATED_UNPROVEN',
  'VERIFIED_WRITE_GATED',
  'STALE',
  'DEGRADED',
  'BLOCKED',
  'ERROR',
  'DEMO_FIXTURE',
] as const;
export type CapabilityReadinessState = (typeof CAPABILITY_READINESS_STATES)[number];

// The states in which a capability is genuinely, live-verified as usable.
// A mock/fixture capability is intentionally NOT in this set.
export const LIVE_VERIFIED_STATES: ReadonlySet<CapabilityReadinessState> = new Set<CapabilityReadinessState>([
  'VERIFIED_READ',
  'VERIFIED_WRITE_GATED',
]);

export type CapabilityKind = 'read' | 'write';
export type CapabilityLane = 'live' | 'mock';
export type ProbeDimension = 'transport' | 'auth' | 'scope';
export type ProbeVerdict = 'ok' | 'degraded' | 'blocked' | 'error';

export interface CapabilityDescriptor {
  connectorId: string;
  /** Stable capability identity, e.g. "clover.menu.read" or "gmail.message.send". */
  capabilityId: string;
  kind: CapabilityKind;
  /** live probes talk to a real dependency; mock probes are fixtures. */
  lane: CapabilityLane;
  adapterVersion: string;
  tenantId: string;
  /** How long a VERIFIED_* result stays fresh before it decays to STALE. */
  ttlMs: number;
}

export interface ProbeOutcome {
  verdict: ProbeVerdict;
  latencyMs: number;
  /** Which dimension the probe exercised or failed on (transport/auth/scope). */
  dimension?: ProbeDimension;
  /** Exact error string when verdict is 'error'/'blocked'/'degraded'. */
  error?: string;
  /**
   * WRITE capabilities only: set true ONLY when a governed dry-run has proven
   * the write path is exercisable. Never set from configuration.
   */
  writeProven?: boolean;
  scopesVerified?: string[];
}

export interface CapabilityReadinessSnapshot {
  connectorId: string;
  capabilityId: string;
  tenantId: string;
  kind: CapabilityKind;
  lane: CapabilityLane;
  state: CapabilityReadinessState;
  adapterVersion: string;
  /** Correlation / proof id for the probe that produced this snapshot. */
  correlationId: string;
  latencyMs: number | null;
  dimension: ProbeDimension | null;
  error: string | null;
  writeProven: boolean;
  scopesVerified: string[];
  configured: boolean;
  /** ISO timestamp of when the underlying probe ran (null if never probed). */
  checkedAt: string | null;
  ttlMs: number;
  /** ISO timestamp after which a VERIFIED_* snapshot decays to STALE. */
  expiresAt: string | null;
  /** True when a VERIFIED_* result exists but has aged past its TTL. */
  stale: boolean;
  /** Truthful, human-readable explanation of why this state was assigned. */
  rationale: string;
}

export interface DeriveInput {
  descriptor: CapabilityDescriptor;
  configured: boolean;
  /** The probe result. Absent means "not probed yet". */
  probe?: ProbeOutcome;
  /** True while a probe is in flight. */
  verifying?: boolean;
  now?: number;
  correlationId?: string;
}

function isoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Derive the capability readiness state deterministically from explicit inputs.
 * Pure function: no I/O, no clock except the injectable `now`.
 */
export function deriveCapabilityReadiness(input: DeriveInput): CapabilityReadinessSnapshot {
  const d = input.descriptor;
  const now = input.now ?? Date.now();
  const correlationId = input.correlationId ?? randomUUID();
  const probe = input.probe;

  const base = {
    connectorId: d.connectorId,
    capabilityId: d.capabilityId,
    tenantId: d.tenantId,
    kind: d.kind,
    lane: d.lane,
    adapterVersion: d.adapterVersion,
    correlationId,
    latencyMs: probe ? probe.latencyMs : null,
    dimension: probe?.dimension ?? null,
    error: probe?.error ?? null,
    writeProven: Boolean(probe?.writeProven),
    scopesVerified: probe?.scopesVerified ?? [],
    configured: input.configured,
    checkedAt: probe ? isoOrNull(now) : null,
    ttlMs: d.ttlMs,
    expiresAt: null as string | null,
    stale: false,
  };

  const snap = (state: CapabilityReadinessState, rationale: string): CapabilityReadinessSnapshot => ({
    ...base,
    state,
    rationale,
  });

  // RULE 1 — a mock/fixture capability can never be live-verified.
  if (d.lane === 'mock') {
    return snap(
      'DEMO_FIXTURE',
      'Fixture-backed capability: results are demo data and can never report a live-verified state.',
    );
  }

  // RULE 2 — nothing configured.
  if (!input.configured) {
    return snap('NOT_CONFIGURED', 'No configuration/credential is present for this capability.');
  }

  // RULE 3 — a probe is currently running.
  if (input.verifying) {
    return snap('VERIFYING', 'A live probe is in flight; readiness is not yet decided.');
  }

  // RULE 4 — configured but never probed. Configuration is NOT readiness.
  if (!probe) {
    return snap(
      'CONFIGURED_UNVERIFIED',
      'Configuration is present but no live probe has verified this capability. Configuration is not readiness.',
    );
  }

  // RULE 5 — classify the probe outcome. Transport/auth/scope are distinct.
  if (probe.verdict === 'error') {
    return snap('ERROR', `Probe failed${probe.dimension ? ` on ${probe.dimension}` : ''}: ${probe.error ?? 'unknown error'}.`);
  }
  if (probe.verdict === 'blocked') {
    return snap('BLOCKED', `Probe blocked${probe.dimension ? ` on ${probe.dimension}` : ''}: ${probe.error ?? 'access denied by policy/scope'}.`);
  }
  if (probe.verdict === 'degraded') {
    return snap('DEGRADED', `Probe succeeded partially${probe.dimension ? ` (${probe.dimension})` : ''}: ${probe.error ?? 'degraded response'}.`);
  }

  // probe.verdict === 'ok'
  const expiresAt = isoOrNull(now + d.ttlMs);
  if (d.kind === 'read') {
    return { ...snap('VERIFIED_READ', 'Live probe verified read access.'), expiresAt };
  }
  // write capability
  if (probe.writeProven) {
    return {
      ...snap(
        'VERIFIED_WRITE_GATED',
        'Governed dry-run proved the write path. Write remains gated behind approval/proof — never auto-executed.',
      ),
      expiresAt,
    };
  }
  return snap(
    'WRITE_GATED_UNPROVEN',
    'Transport/auth verified but the write path is not yet proven by a governed dry-run; writes stay gated.',
  );
}

/**
 * Apply TTL staleness to a stored snapshot. A live-verified snapshot older than
 * its expiry becomes STALE (preserving the prior state in the rationale). Any
 * other state is returned unchanged.
 */
export function applyStaleness(
  snapshot: CapabilityReadinessSnapshot,
  now: number = Date.now(),
): CapabilityReadinessSnapshot {
  if (!LIVE_VERIFIED_STATES.has(snapshot.state)) return snapshot;
  if (!snapshot.expiresAt) return snapshot;
  if (now <= Date.parse(snapshot.expiresAt)) return snapshot;
  return {
    ...snapshot,
    state: 'STALE',
    stale: true,
    rationale: `Previously ${snapshot.state} but the verification aged past its ${snapshot.ttlMs}ms TTL; a fresh probe is required.`,
  };
}

// --- Connector circuit breaker + probe timeout envelope ----------------------
// A live probe that hangs is worse than one that fails: it pins a socket, a
// timer, and — under load — a queue of retries, none of which the 8GB budget can
// afford. Two bounds fix that, and BOTH lower peak resource use:
//   1. Every live probe runs inside a hard timeout envelope. A probe that does
//      not settle in time is abandoned and surfaced as ERROR (UNVERIFIED) — the
//      honest opposite of an all-clear. A slow/hung connector never reports ready.
//   2. After N consecutive failures a per-connector breaker TRIPS: subsequent
//      probes short-circuit to ERROR without touching the network (quarantine),
//      so a dead connector stops being hammered. After a cooldown the breaker
//      goes half-open and allows a single trial probe; a clean success closes it,
//      another failure re-opens it. The consecutive-failure count is the value
//      surfaced as ConnectorHealth.retry_count.
// NEVER does a tripped or timed-out connector get reported as ready/verified.

export const DEFAULT_PROBE_TIMEOUT_MS = 1500;
export const DEFAULT_BREAKER_THRESHOLD = 3;
export const DEFAULT_BREAKER_COOLDOWN_MS = 30_000;

export interface ConnectorBreakerState {
  connectorId: string;
  tenantId: string;
  consecutiveFailures: number;
  tripped: boolean;
  openedAt: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
}

const breakers = new Map<string, ConnectorBreakerState>();
function breakerKey(tenantId: string, connectorId: string): string {
  return `${tenantId}::${connectorId}`;
}

function getOrCreateBreaker(tenantId: string, connectorId: string): ConnectorBreakerState {
  const k = breakerKey(tenantId, connectorId);
  let b = breakers.get(k);
  if (!b) {
    b = { connectorId, tenantId, consecutiveFailures: 0, tripped: false, openedAt: null, lastFailureAt: null, lastError: null };
    breakers.set(k, b);
  }
  return b;
}

/** Read-only snapshot of a connector's breaker (null if it has never been probed). */
export function getConnectorBreaker(tenantId: string, connectorId: string): ConnectorBreakerState | null {
  const b = breakers.get(breakerKey(tenantId, connectorId));
  return b ? { ...b } : null;
}

/**
 * The consecutive-failure count for a connector, surfaced as
 * ConnectorHealth.retry_count so the field is driven by real probe history
 * instead of staying inert at 0.
 */
export function connectorBreakerRetryCount(tenantId: string, connectorId: string): number {
  return breakers.get(breakerKey(tenantId, connectorId))?.consecutiveFailures ?? 0;
}

function recordBreakerFailure(b: ConnectorBreakerState, now: number, threshold: number, error: string): void {
  b.consecutiveFailures += 1;
  b.lastFailureAt = now;
  b.lastError = error;
  if (b.consecutiveFailures >= threshold) {
    b.tripped = true;
    if (b.openedAt === null) b.openedAt = now;
  }
}

function recordBreakerSuccess(b: ConnectorBreakerState): void {
  b.consecutiveFailures = 0;
  b.tripped = false;
  b.openedAt = null;
  b.lastError = null;
}

/** Test/ops reset of all breaker state. */
export function resetConnectorBreakers(): void {
  breakers.clear();
}

interface RaceResult<T> {
  timedOut: boolean;
  value?: T;
}

async function raceWithTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<RaceResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RaceResult<T>>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });
  try {
    return await Promise.race([work.then((value) => ({ timedOut: false, value })), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Live probe entry point. Runs `probeFn` inside a hard timeout envelope, times
 * it, feeds the outcome through the per-connector circuit breaker, and classifies
 * the result through `deriveCapabilityReadiness`. A thrown OR timed-out probe
 * becomes ERROR (fail-closed). A tripped breaker short-circuits to ERROR without
 * running the probe (quarantine). Mock lanes short-circuit to DEMO_FIXTURE.
 */
export async function probeCapabilityReadiness(
  descriptor: CapabilityDescriptor,
  configured: boolean,
  probeFn: () => Promise<ProbeOutcome>,
  options: { now?: () => number; timeoutMs?: number; breakerThreshold?: number; breakerCooldownMs?: number } = {},
): Promise<CapabilityReadinessSnapshot> {
  const clock = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const threshold = options.breakerThreshold ?? DEFAULT_BREAKER_THRESHOLD;
  const cooldownMs = options.breakerCooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS;
  const correlationId = randomUUID();

  if (descriptor.lane === 'mock') {
    return deriveCapabilityReadiness({ descriptor, configured, correlationId, now: clock() });
  }
  if (!configured) {
    return deriveCapabilityReadiness({ descriptor, configured, correlationId, now: clock() });
  }

  const breaker = getOrCreateBreaker(descriptor.tenantId, descriptor.connectorId);

  // Breaker OPEN → quarantine. Within the cooldown we do NOT touch the network:
  // a tripped connector is surfaced as ERROR (UNVERIFIED), never ready. Once the
  // cooldown elapses we fall through to a single half-open trial probe below.
  if (breaker.tripped && breaker.openedAt !== null && clock() - breaker.openedAt < cooldownMs) {
    const probe: ProbeOutcome = {
      verdict: 'error',
      latencyMs: 0,
      dimension: 'transport',
      error: `connector quarantined by circuit breaker after ${breaker.consecutiveFailures} consecutive failures; last error: ${breaker.lastError ?? 'unknown'}`,
    };
    return deriveCapabilityReadiness({ descriptor, configured, probe, correlationId, now: clock() });
  }

  const started = clock();
  let probe: ProbeOutcome;
  try {
    const raced = await raceWithTimeout(probeFn(), timeoutMs);
    if (raced.timedOut) {
      probe = { verdict: 'error', latencyMs: Math.max(0, clock() - started), dimension: 'transport', error: `probe timed out after ${timeoutMs}ms` };
    } else {
      probe = raced.value as ProbeOutcome;
    }
  } catch (error) {
    probe = {
      verdict: 'error',
      latencyMs: Math.max(0, clock() - started),
      dimension: 'transport',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  // Update the breaker: a clean 'ok' closes it; a timeout/thrown/error verdict is
  // a failure that counts toward the trip threshold. blocked/degraded are honest
  // responses from a reachable connector (not a hang), so they do not trip it.
  if (probe.verdict === 'ok') recordBreakerSuccess(breaker);
  else if (probe.verdict === 'error') recordBreakerFailure(breaker, clock(), threshold, probe.error ?? 'probe error');

  return deriveCapabilityReadiness({ descriptor, configured, probe, correlationId, now: clock() });
}

// --- Authoritative store -----------------------------------------------------
// In-memory latest-snapshot-per-capability store. Additive to connector_health;
// the UI must consume THIS as the truth for capability readiness.

const store = new Map<string, CapabilityReadinessSnapshot>();

function key(tenantId: string, connectorId: string, capabilityId: string): string {
  return `${tenantId}::${connectorId}::${capabilityId}`;
}

export function recordCapabilityReadiness(snapshot: CapabilityReadinessSnapshot): CapabilityReadinessSnapshot {
  store.set(key(snapshot.tenantId, snapshot.connectorId, snapshot.capabilityId), snapshot);
  return snapshot;
}

export function getCapabilityReadiness(
  tenantId: string,
  connectorId: string,
  capabilityId: string,
  now: number = Date.now(),
): CapabilityReadinessSnapshot | null {
  const snap = store.get(key(tenantId, connectorId, capabilityId));
  return snap ? applyStaleness(snap, now) : null;
}

export function listCapabilityReadiness(
  tenantId: string,
  now: number = Date.now(),
): CapabilityReadinessSnapshot[] {
  const out: CapabilityReadinessSnapshot[] = [];
  for (const snap of store.values()) {
    if (snap.tenantId === tenantId) out.push(applyStaleness(snap, now));
  }
  return out.sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
}

/** Tenant-scoped truthful summary for UI/audit consumption. */
export function summarizeCapabilityReadiness(tenantId: string, now: number = Date.now()) {
  const snapshots = listCapabilityReadiness(tenantId, now);
  const counts: Record<CapabilityReadinessState, number> = Object.fromEntries(
    CAPABILITY_READINESS_STATES.map((s) => [s, 0]),
  ) as Record<CapabilityReadinessState, number>;
  for (const s of snapshots) counts[s.state] += 1;
  return {
    tenantId,
    generatedAt: new Date(now).toISOString(),
    total: snapshots.length,
    liveVerified: snapshots.filter((s) => LIVE_VERIFIED_STATES.has(s.state)).length,
    counts,
    snapshots,
  };
}

/** Test-only reset of the in-memory store. */
export function resetCapabilityReadinessStore(): void {
  store.clear();
}
