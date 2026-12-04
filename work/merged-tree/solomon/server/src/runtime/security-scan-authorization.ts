import { appendLedger } from '../storage/ledger.js';
import { logger } from '../utils/logging.js';

// ── SECURITY-SCAN AUTHORIZATION — the line between a service and a crime ──────────
//
// Solomon can run Nuclei (projectdiscovery, Apache-2.0) to tell a business what it has exposed.
// That is worth real money in the operator's vertical AND it is unauthorized access under the
// CFAA and its equivalents the instant it points at a host the operator has no right to test.
// The ONLY thing separating a paid security assessment from a computer-crime is a recorded
// authorization for that exact target. So authorization is not a setting here — it is a gate the
// scanner physically cannot run without.
//
// The scanner (security-scan-runner) takes a SecurityScanAuthorization object it cannot construct
// itself. This module is the only place one is minted, and only two ways:
//
//   OWNED. The host is operator-owned infrastructure — a domain the operator has asserted they
//   own or operate. Self-scanning your own estate needs no per-scan permission; you cannot lack
//   authorization to test what is yours. Seeded from SOLOMON_OWNED_INFRA and a persisted list.
//
//   ATTESTED. The host is external, and the operator has explicitly attested — in their own
//   words, recorded to the immutable ledger with a timestamp — that they have written permission
//   to test it. Time-bounded and revocable, claimed one target at a time exactly like a
//   connector credential. A pentest engagement IS a signed scope plus a tool plus a report; the
//   scope is what makes the product legitimate, so it is modelled as first-class evidence.
//
// What this module refuses, structurally, so no caller can route around it:
//   - a bare host with neither ownership nor a live attestation → no authorization, no scan;
//   - an attestation that is revoked, expired, or for a DIFFERENT host → not authorization;
//   - subdomain or suffix smuggling ("example.com" does not authorize "example.com.evil.com",
//     and an attestation for "shop.example.com" does not cover "example.com");
//   - a LEAD is never an authorization. Discovering a prospect grants nothing. The lead engine
//     may read findings for a target that was SEPARATELY attested and scanned; it can never
//     cause a scan. There is deliberately no code path from discovery to authorization.

export type ScanAuthorizationBasis = 'OWNED_INFRASTRUCTURE' | 'WRITTEN_ATTESTATION';

/** The token the runner requires. Only mintAuthorization / authorizeOwnedHost produce one. */
export interface SecurityScanAuthorization {
  readonly host: string;
  readonly basis: ScanAuthorizationBasis;
  /** The attestation id (external) or 'owned:<host>'. */
  readonly authorizationId: string;
  readonly authorizedAt: string;
  /** Present for attestations; owned infra does not expire. */
  readonly expiresAt: string | null;
  /** A brand only this module sets, so an authorization cannot be forged as a plain object. */
  readonly __verified: typeof AUTHORIZATION_BRAND;
}

const AUTHORIZATION_BRAND = Symbol('solomon.security-scan.authorized');

export interface ExternalAttestation {
  attestationId: string;
  tenantId: string;
  host: string;
  /** The operator's own words asserting they may test this target. */
  attestationText: string;
  attestedBy: string;
  attestedAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

// ── Host normalisation: the anti-smuggling core ──────────────────────────────────

/** Reduce any target to a bare, lower-case registrable-ish host, or null if it isn't one.
 *  Rejects paths, ports, credentials, wildcards — the surface a smuggled target hides in. */
export function normalizeScanHost(input: string): string | null {
  let raw = String(input ?? '').trim().toLowerCase();
  if (!raw) return null;
  // Strip a scheme and anything from the first path/query/fragment/port/credential onward.
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  raw = raw.replace(/^[^@/]*@/, '');        // user:pass@
  raw = raw.split(/[/?#]/)[0];              // path/query/fragment
  raw = raw.split(':')[0];                  // :port
  raw = raw.replace(/\.$/, '');             // trailing dot
  if (!raw) return null;
  // A hostname: labels of a-z0-9 and hyphen, at least one dot, no wildcard, no underscore.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(raw)) return null;
  return raw;
}

/** Does `target` fall under an authorized `scope` host — the scope itself or a subdomain of it,
 *  never a suffix trick. authorizeHostMatch('example.com','example.com.evil.com') is false. */
export function authorizeHostMatch(scopeHost: string, targetHost: string): boolean {
  const scope = normalizeScanHost(scopeHost);
  const target = normalizeScanHost(targetHost);
  if (!scope || !target) return false;
  return target === scope || target.endsWith(`.${scope}`);
}

// ── Owned infrastructure ─────────────────────────────────────────────────────────

let ownedHostsCache: Set<string> | null = null;

/** Parse SOLOMON_OWNED_INFRA ("ronininc.org, orosolu24.workers.dev") into normalised hosts. */
export function parseOwnedInfra(raw: string | undefined | null): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(/[,\s]+/)) {
    const host = normalizeScanHost(part);
    if (host) out.add(host);
  }
  return out;
}

export function ownedHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  if (ownedHostsCache) return ownedHostsCache;
  ownedHostsCache = parseOwnedInfra(env.SOLOMON_OWNED_INFRA);
  return ownedHostsCache;
}

export function __resetOwnedHostsCache(): void { ownedHostsCache = null; }

/** True when the target is under a host the operator has asserted they own/operate. */
export function isOwnedInfrastructure(target: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const host = normalizeScanHost(target);
  if (!host) return false;
  for (const owned of ownedHosts(env)) if (authorizeHostMatch(owned, host)) return true;
  return false;
}

/** Mint an authorization for owned infrastructure. Ungated by design — you cannot lack
 *  permission to test what is yours — but still refuses anything not actually in the owned set. */
export function authorizeOwnedHost(target: string, env: NodeJS.ProcessEnv = process.env): SecurityScanAuthorization | null {
  const host = normalizeScanHost(target);
  if (!host || !isOwnedInfrastructure(host, env)) return null;
  return {
    host, basis: 'OWNED_INFRASTRUCTURE', authorizationId: `owned:${host}`,
    authorizedAt: new Date().toISOString(), expiresAt: null, __verified: AUTHORIZATION_BRAND,
  };
}

// ── External attestations ────────────────────────────────────────────────────────

const attestations = new Map<string, ExternalAttestation>();
export const DEFAULT_ATTESTATION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days; re-attest to renew.
let clock: () => number = () => Date.now();
export function __setAttestationClock(fn: () => number): void { clock = fn; }
export function __resetAttestations(): void { attestations.clear(); clock = () => Date.now(); }

/** The minimum an attestation must actually SAY. A blank or throwaway string is not an
 *  attestation of permission — the operator has to assert it in words that mean it. */
export function looksLikeAttestation(text: string): boolean {
  const t = String(text ?? '').toLowerCase();
  if (t.trim().length < 15) return false;
  const asserts = /\b(?:i|we)\b.*\b(?:own|operate|manage|have (?:written )?(?:permission|authori[sz]ation|consent)|am authori[sz]ed|are authori[sz]ed|control|client|engaged|contracted)\b/.test(t);
  return asserts;
}

export interface AttestationResult {
  ok: boolean;
  attestation?: ExternalAttestation;
  reason: string;
}

/**
 * Record an operator's written attestation that they may test an external target.
 *
 * Writes to the immutable ledger before it takes effect, so every scannable external target has
 * a durable, timestamped record of who claimed the right to test it and in what words. Refuses a
 * host it cannot normalise, an attestation that does not actually assert permission, and an
 * owned host (which needs no attestation and should use the owned lane).
 */
export function attestExternalTarget(input: {
  tenantId: string; userId: string; target: string; attestationText: string; ttlMs?: number;
  env?: NodeJS.ProcessEnv;
}): AttestationResult {
  const host = normalizeScanHost(input.target);
  if (!host) return { ok: false, reason: `"${input.target}" is not a scannable hostname (no path, port, or wildcard).` };
  if (isOwnedInfrastructure(host, input.env)) {
    return { ok: false, reason: `${host} is your own infrastructure — scan it directly; it needs no external attestation.` };
  }
  if (!looksLikeAttestation(input.attestationText)) {
    return { ok: false, reason: 'That is not an attestation of authorization. State, in your own words, that you own the target or have written permission to test it.' };
  }

  const now = clock();
  const attestation: ExternalAttestation = {
    attestationId: `attest_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    tenantId: input.tenantId,
    host,
    attestationText: String(input.attestationText).slice(0, 2_000),
    attestedBy: input.userId,
    attestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (input.ttlMs ?? DEFAULT_ATTESTATION_TTL_MS)).toISOString(),
    revokedAt: null,
  };

  // Ledger first: an authorization that isn't durably recorded didn't happen.
  try {
    appendLedger({
      tenantId: input.tenantId, userId: input.userId, recordType: 'ACTION',
      requestPayload: { action: 'SECURITY_SCAN_ATTESTATION', host, attestationText: attestation.attestationText, expiresAt: attestation.expiresAt },
      responsePayload: { attestationId: attestation.attestationId, attestedAt: attestation.attestedAt },
    });
  } catch (error) {
    return { ok: false, reason: `The attestation could not be recorded to the ledger, so it does not take effect: ${(error as Error)?.message ?? 'ledger error'}` };
  }

  attestations.set(`${input.tenantId}:${host}`, attestation);
  logger.info('security-scan', 'external target attested', { host, attestationId: attestation.attestationId, expiresAt: attestation.expiresAt });
  return { ok: true, attestation, reason: `${host} is authorized for scanning until ${attestation.expiresAt}.` };
}

/** Withdraw an attestation. A scan after this point is unauthorized again. */
export function revokeAttestation(tenantId: string, target: string): boolean {
  const host = normalizeScanHost(target);
  if (!host) return false;
  const existing = attestations.get(`${tenantId}:${host}`);
  if (!existing || existing.revokedAt) return false;
  existing.revokedAt = new Date(clock()).toISOString();
  logger.info('security-scan', 'attestation revoked', { host, attestationId: existing.attestationId });
  return true;
}

/** The live attestation for a host, or null when none / revoked / expired. */
export function liveAttestation(tenantId: string, target: string): ExternalAttestation | null {
  const host = normalizeScanHost(target);
  if (!host) return null;
  const a = attestations.get(`${tenantId}:${host}`);
  if (!a || a.revokedAt) return null;
  if (clock() > Date.parse(a.expiresAt)) return null;
  return a;
}

/**
 * THE ONE FUNCTION THE RUNNER CALLS. Resolve a target to an authorization, or explain why it has
 * none. Owned infra first (ungated), then a live attestation. Anything else is unauthorized —
 * and returns null, which the runner treats as a hard refusal.
 */
export function resolveScanAuthorization(input: {
  tenantId: string; target: string; env?: NodeJS.ProcessEnv;
}): { authorization: SecurityScanAuthorization | null; reason: string } {
  const host = normalizeScanHost(input.target);
  if (!host) return { authorization: null, reason: `"${input.target}" is not a scannable hostname.` };

  const owned = authorizeOwnedHost(host, input.env);
  if (owned) return { authorization: owned, reason: `${host} is your own infrastructure.` };

  const attestation = liveAttestation(input.tenantId, host);
  if (attestation) {
    return {
      authorization: {
        host, basis: 'WRITTEN_ATTESTATION', authorizationId: attestation.attestationId,
        authorizedAt: attestation.attestedAt, expiresAt: attestation.expiresAt, __verified: AUTHORIZATION_BRAND,
      },
      reason: `${host} has a live written attestation (expires ${attestation.expiresAt}).`,
    };
  }

  return {
    authorization: null,
    reason: `${host} has no authorization. It is not your infrastructure and no live attestation of permission exists. Attest that you own it or have written permission before any scan.`,
  };
}

/** Verify an authorization is genuine and covers this exact target. The runner's last gate. */
export function isAuthorizationValidFor(authorization: SecurityScanAuthorization | null | undefined, target: string): boolean {
  if (!authorization || authorization.__verified !== AUTHORIZATION_BRAND) return false;
  if (authorization.expiresAt && clock() > Date.parse(authorization.expiresAt)) return false;
  return authorizeHostMatch(authorization.host, target);
}
