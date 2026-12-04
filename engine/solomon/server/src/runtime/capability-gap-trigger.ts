// CAPABILITY GAP TRIGGER — the autonomous (but bounded) front door of capability acquisition.
//
// The capability-acquisition loop was built and route-wired, but nothing ever decided that Solomon NEEDED a
// capability: acquisition only ran when a ROOT operator posted to its route. This is the deterministic
// trigger, and it is deliberately narrow:
//
//   repeated unsatisfied capability requests (recorded on the governed audit chain)
//     → a gap, once the same capability key crosses a threshold
//     → a governed build proposal (capability-build-proposal.ts — the proposal engine, now with a live caller)
//     → a Kingmaker lifecycle item, routed ONLY by its risk class:
//          GREEN  → enqueued into the build queue (a program; not an acquisition run)
//          YELLOW → a research/scope/estimate brief waiting for a distinct approver
//          RED    → Founder Review Pending. Never auto-runs anything.
//
// What it never does: run the acquisition loop, execute code, install anything, or re-propose a gap it has
// already proposed. Detection is a pure function of the audit events (same events → same gaps, same order).
//
// GITHUB-SOURCED RESOURCES (a resource carrying a pinnedSha — found by the GitHub capability search): the
// lifecycle request is built by structuredCapabilityRequest from Solomon-owned and structured fields only,
// and its structured risk floor is passed to the lifecycle. The repository's own text (description, name,
// README) never reaches the risk classifier, so its wording can neither raise nor lower its class. Wiring
// into money, comms, credentials or customer data comes from CAPABILITY_GAP_WIRING — a fixed, code-owned
// table keyed by gap key — and floors the item at RED (per-capability owner approval). Each such proposal
// writes a capabilitySearch.proposal audit row naming the candidate, its snapshot, the floor and the
// lifecycle. Resources without a pinnedSha (catalog resources, the native default) keep the original path.

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { autonomousCapabilitySearchAllowed } from './capability-search-permission.js';
import { capabilityNeedForKey } from './capability-gap-needs.js';
import { buildGovernedProposal, structuredCapabilityRequest, type DiscoveredResource, type GovernedBuildProposal } from './capability-build-proposal.js';
import { enterKingmakerLifecycle, type EnterKingmakerLifecycleResult } from './kingmaker-lifecycle-join.js';
import { CAPABILITY_SEARCH_AUDIT, CAPABILITY_SEARCH_ENTITY, type SensitiveWiring } from './github-capability-contracts.js';

export const GAP_SIGNAL_EVENT = 'capability_gap.request_unsatisfied';
export const GAP_PROPOSED_EVENT = 'capability_gap.proposed';
export const DEFAULT_GAP_THRESHOLD = 3;

/**
 * Which known gaps would wire a capability into money, comms, credentials or customer data — keyed by the
 * curated gap key (capability-gap-specs.ts). Code-owned and fixed: nothing a candidate repository says, and
 * nothing a caller passes, can remove an entry. Any entry floors the lifecycle item at RED.
 */
export const CAPABILITY_GAP_WIRING: Readonly<Record<string, readonly SensitiveWiring[]>> = {
  // Holds the tokens of every MCP server it connects to.
  'mcp-connector': ['credentials'],
  // Account API tokens; D1/KV/R2 hold customer records.
  'cloudflare-connector': ['credentials', 'customer-data'],
  // OAuth tokens; mail, calendar, contacts and documents are customer data.
  'google-workspace-ingestion': ['credentials', 'customer-data'],
  // Recordings and camera frames of the people in the room.
  'speaker-diarization': ['customer-data'],
  'camera-task-context': ['customer-data'],
  'face-landmarks': ['customer-data'],
};

/** The fixed sensitive wiring for a gap key ([] when the gap touches none of money/comms/credentials/customer data). */
export function sensitiveWiringForGapKey(gapKey: string): SensitiveWiring[] {
  const key = String(gapKey ?? '');
  return Object.prototype.hasOwnProperty.call(CAPABILITY_GAP_WIRING, key) ? [...CAPABILITY_GAP_WIRING[key]!] : [];
}

/** Where a GitHub-sourced resource came from — for the capabilitySearch.proposal audit row. */
export interface GapResourceProvenance {
  /** The curated gap spec the search ran for. */
  specKey: string;
  fullName: string;
  pinnedSha: string;
  /** sha256 of the saved search snapshot the candidate was scored from. */
  snapshotSha256: string;
  score: number;
  /** runId (start stamp) of the search run the candidate came from. */
  searchRunId: string | null;
  searchSource: 'saved-run' | 'new-run';
  /** How the open-advisory list was established: checked now, read back from the audit trail, or not checked. */
  advisories: 'checked' | 'recorded' | 'unchecked';
}

function isGithubSourced(resource: DiscoveredResource): boolean {
  return typeof resource.pinnedSha === 'string' && resource.pinnedSha.trim().length > 0;
}

function fullNameFromResourceId(id: string): string | null {
  const match = /^github:([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100})@[0-9a-f]{7,64}$/i.exec(String(id ?? ''));
  return match ? match[1]! : null;
}

function requireTenant(value: unknown): string {
  const tenantId = typeof value === 'string' ? value.trim() : '';
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for capability gap detection.');
  return tenantId;
}

/** Normalize a capability label to a stable key ("Invoice PDF export!" → "invoice-pdf-export"). */
export function capabilityGapKey(capability: string): string {
  return String(capability ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/**
 * Record that a request asked for a capability Solomon could not satisfy. Only the neutral capability label
 * is recorded — never the customer's request text — so the gap signal carries no customer data.
 *
 * `needKey` names a capability need from the closed, code-owned table (capability-gap-needs.ts) when the turn
 * matched one. It is Solomon's key, not the request's words; an unknown key is dropped, never stored. A need
 * signal starts its GitHub discovery on the first signal (one search, one ask — capability-gap-discovery.ts).
 */
export function recordUnsatisfiedCapabilityRequest(input: { tenantId: string; capability: string; userId: string; surface?: string; needKey?: string | null }): { capabilityKey: string; auditEventId: string; needKey: string | null } {
  const tenantId = requireTenant(input.tenantId);
  const capability = String(input.capability ?? '').trim().slice(0, 200);
  const capabilityKey = capabilityGapKey(capability);
  if (!capabilityKey) throw new Error('FAIL_CLOSED: a capability label is required to record a gap signal.');
  const needKey = capabilityNeedForKey(input.needKey)?.key ?? null;
  const proof = appendAuditEvent({
    tenantId,
    userId: (input.userId ?? '').trim() || 'unknown-user',
    mutationType: GAP_SIGNAL_EVENT,
    entityType: 'capability_gap',
    entityId: capabilityKey,
    operation: GAP_SIGNAL_EVENT,
    payload: { capabilityKey, capability, surface: input.surface ?? null, needKey },
  });
  startAutonomousCapabilitySearch(tenantId, capabilityKey, needKey);
  return { capabilityKey, auditEventId: proof.eventId, needKey };
}

/**
 * Under the owner's standing permission, a gap signal starts the capability search
 * (capability-search-autorun.ts): a need's discovery on its first signal, a curated gap's pipeline once it
 * crosses its threshold. Without that permission this is one permission read and nothing else. Loaded
 * lazily: the pipeline imports this module.
 */
function startAutonomousCapabilitySearch(tenantId: string, capabilityKey: string, needKey: string | null): void {
  if (!autonomousCapabilitySearchAllowed(tenantId, 'search')) return;
  void import('./capability-search-autorun.js')
    .then((autorun) => autorun.autorunCapabilitySearch(tenantId, capabilityKey, needKey))
    .catch((error) => logger.warn('capability-gap-trigger', 'Autonomous capability search did not start', { capabilityKey, error: error instanceof Error ? error.message : String(error) }));
}

export interface DetectedCapabilityGap {
  capabilityKey: string;
  capability: string;
  unsatisfiedCount: number;
  distinctRequesters: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/** Deterministic: reads the tenant's audit chain; gaps at/over threshold that were never proposed. */
export function detectCapabilityGaps(input: { tenantId: string; threshold?: number }): DetectedCapabilityGap[] {
  const tenantId = requireTenant(input.tenantId);
  const threshold = Math.max(1, Math.floor(input.threshold ?? DEFAULT_GAP_THRESHOLD));
  const rows = getGovernanceStorage().read('detectCapabilityGaps', (db) => db.prepare(`
    SELECT mutationType, entityId, userId, timestamp, payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType IN (?, ?)
    ORDER BY sequence ASC
  `).all(tenantId, GAP_SIGNAL_EVENT, GAP_PROPOSED_EVENT) as Array<{ mutationType: string; entityId: string; userId: string; timestamp: string; payloadJson: string }>);
  const proposed = new Set(rows.filter((r) => r.mutationType === GAP_PROPOSED_EVENT).map((r) => r.entityId));
  const byKey = new Map<string, DetectedCapabilityGap & { requesters: Set<string> }>();
  for (const row of rows) {
    if (row.mutationType !== GAP_SIGNAL_EVENT || proposed.has(row.entityId)) continue;
    let capability = row.entityId;
    try { capability = String((JSON.parse(row.payloadJson) as { capability?: string }).capability ?? row.entityId); } catch { /* keep key */ }
    const current = byKey.get(row.entityId) ?? { capabilityKey: row.entityId, capability, unsatisfiedCount: 0, distinctRequesters: 0, firstSeenAt: row.timestamp, lastSeenAt: row.timestamp, requesters: new Set<string>() };
    current.unsatisfiedCount += 1;
    current.requesters.add(row.userId);
    current.lastSeenAt = row.timestamp;
    byKey.set(row.entityId, current);
  }
  return [...byKey.values()]
    .filter((gap) => gap.unsatisfiedCount >= threshold)
    .map(({ requesters, ...gap }) => ({ ...gap, distinctRequesters: requesters.size }))
    .sort((a, b) => b.unsatisfiedCount - a.unsatisfiedCount || a.capabilityKey.localeCompare(b.capabilityKey));
}

/**
 * The default resource for a gap: a NATIVE clean-room build. Its licence is not an acquired open-source
 * licence, so the proposal engine honestly marks it for licence review — which routes it YELLOW (research
 * first). A catalog resolver that finds a real, clean-licensed resource can make a gap GREEN.
 */
function defaultResourceFor(gap: DetectedCapabilityGap): DiscoveredResource {
  return {
    id: `gap:${gap.capabilityKey}`,
    name: gap.capability,
    kind: 'tool',
    capabilities: [gap.capability],
    license: null,
    auth: 'none',
    description: `Native clean-room capability requested ${gap.unsatisfiedCount} times without being satisfied`,
  };
}

export interface CapabilityGapTriggerOutcome {
  gap: DetectedCapabilityGap;
  proposal: GovernedBuildProposal;
  /** Absent when the proposal found every capability already covered by a registered skill. */
  lifecycle?: EnterKingmakerLifecycleResult;
  skippedReason?: string;
  /** Always false: the trigger enqueues or parks — it never runs acquisition itself. */
  acquisitionStarted: false;
}

export function runCapabilityGapTrigger(input: {
  tenantId: string;
  threshold?: number;
  registeredSkillIds?: string[];
  hasCuda?: boolean;
  resourceFor?: (gap: DetectedCapabilityGap) => DiscoveredResource | null;
  /** Provenance of a GitHub-sourced resource (snapshot, score, run) for its audit row. */
  provenanceFor?: (gap: DetectedCapabilityGap) => GapResourceProvenance | null;
  /**
   * Explicit gaps to propose instead of the threshold detection — the capability-search pipeline proposes
   * the one gap it just ran. The caller owns de-duplication for these.
   */
  gaps?: DetectedCapabilityGap[];
}): CapabilityGapTriggerOutcome[] {
  const tenantId = requireTenant(input.tenantId);
  const outcomes: CapabilityGapTriggerOutcome[] = [];
  for (const gap of input.gaps ?? detectCapabilityGaps({ tenantId, threshold: input.threshold })) {
    const resource = input.resourceFor?.(gap) ?? defaultResourceFor(gap);
    const proposal = buildGovernedProposal(resource, { registeredSkillIds: input.registeredSkillIds ?? [], hasCuda: input.hasCuda });

    if (proposal.gaps.length === 0) {
      appendAuditEvent({
        tenantId, userId: 'system-capability-gap-trigger', mutationType: GAP_PROPOSED_EVENT, entityType: 'capability_gap', entityId: gap.capabilityKey, operation: GAP_PROPOSED_EVENT,
        payload: { capabilityKey: gap.capabilityKey, outcome: 'ALREADY_COVERED', reuse: proposal.reuse },
      });
      outcomes.push({ gap, proposal, skippedReason: `already covered by registered capability: ${proposal.reuse.join(', ')}`, acquisitionStarted: false });
      continue;
    }

    if (isGithubSourced(resource)) {
      outcomes.push(proposeGithubSourced(tenantId, gap, resource, proposal, input.provenanceFor?.(gap) ?? null));
      continue;
    }

    // The request text the risk classifier sees: WHAT is being built (name + the resource's own description +
    // acceptance proof) — not the proposal engine's boilerplate summary, whose "N new capabilities" wording
    // would mark every gap YELLOW regardless of content — plus an explicit research marker when the proposal
    // cannot run locally yet (licence / credential / hardware), so such a gap can never be GREEN.
    const requestPlain = [
      `Build governed capability: ${proposal.name}.`,
      `${resource.description.replace(/\.$/, '')}.`,
      `Acceptance proof: ${proposal.acceptanceProof}`,
      proposal.runsLocal ? '' : `Research required before build: ${proposal.blockedReason ?? proposal.externalDependencies.join('; ')}.`,
    ].filter(Boolean).join('\n');

    const lifecycle = enterKingmakerLifecycle({
      tenantId,
      title: `Capability gap: ${proposal.name}`,
      requestPlain,
      requesterUserId: 'system-capability-gap-trigger',
      dependenciesRemaining: proposal.externalDependencies.length,
    });
    appendAuditEvent({
      tenantId, userId: 'system-capability-gap-trigger', mutationType: GAP_PROPOSED_EVENT, entityType: 'capability_gap', entityId: gap.capabilityKey, operation: GAP_PROPOSED_EVENT,
      payload: {
        capabilityKey: gap.capabilityKey,
        unsatisfiedCount: gap.unsatisfiedCount,
        outcome: lifecycle.riskClass,
        lifecycleId: lifecycle.lifecycle.lifecycleId,
        programId: lifecycle.program?.programId ?? null,
        founderReviewId: lifecycle.founderReviewId ?? null,
        briefId: lifecycle.brief?.briefId ?? null,
        acquisitionStarted: false,
      },
    });
    outcomes.push({ gap, proposal, lifecycle, acquisitionStarted: false });
  }
  return outcomes;
}

/**
 * A GitHub-sourced resource enters the lifecycle through the structured request only: the classifier sees
 * Solomon-owned labels and structured fields, and the structured floor (licence, advisories, activity,
 * fixed sensitive wiring) can only raise the class.
 */
function proposeGithubSourced(
  tenantId: string,
  gap: DetectedCapabilityGap,
  resource: DiscoveredResource,
  proposal: GovernedBuildProposal,
  provenance: GapResourceProvenance | null,
): CapabilityGapTriggerOutcome {
  const wiring = sensitiveWiringForGapKey(gap.capabilityKey);
  const structured = structuredCapabilityRequest(resource, proposal, { wiring });
  const lifecycle = enterKingmakerLifecycle({
    tenantId,
    title: `Capability gap: ${proposal.name}`,
    requestPlain: structured.requestPlain,
    requesterUserId: 'system-capability-gap-trigger',
    dependenciesRemaining: proposal.externalDependencies.length,
    structuredRiskFloor: structured.structuredRiskFloor,
  });
  const fullName = provenance?.fullName ?? fullNameFromResourceId(resource.id);
  const pinnedSha = String(resource.pinnedSha ?? '').trim().toLowerCase();
  appendAuditEvent({
    tenantId, userId: 'system-capability-gap-trigger', mutationType: GAP_PROPOSED_EVENT, entityType: 'capability_gap', entityId: gap.capabilityKey, operation: GAP_PROPOSED_EVENT,
    payload: {
      capabilityKey: gap.capabilityKey,
      unsatisfiedCount: gap.unsatisfiedCount,
      outcome: lifecycle.riskClass,
      lifecycleId: lifecycle.lifecycle.lifecycleId,
      programId: lifecycle.program?.programId ?? null,
      founderReviewId: lifecycle.founderReviewId ?? null,
      briefId: lifecycle.brief?.briefId ?? null,
      resourceSource: 'github',
      resourceId: resource.id,
      acquisitionStarted: false,
    },
  });
  appendAuditEvent({
    tenantId, userId: 'system-capability-gap-trigger', mutationType: CAPABILITY_SEARCH_AUDIT.proposal, entityType: CAPABILITY_SEARCH_ENTITY, entityId: gap.capabilityKey, operation: CAPABILITY_SEARCH_AUDIT.proposal,
    payload: {
      gapKey: gap.capabilityKey,
      specKey: provenance?.specKey ?? null,
      candidate: {
        resourceId: resource.id,
        fullName,
        pinnedSha,
        licence: resource.license,
        licenceClass: proposal.licenceClass,
        openAdvisories: (resource.advisories ?? []).map((advisory) => ({ id: advisory.id, severity: advisory.severity, source: advisory.source })),
        archived: resource.activity?.archived === true,
        inactive: resource.activity?.inactive === true,
        score: provenance?.score ?? null,
      },
      snapshotSha256: provenance?.snapshotSha256 ?? null,
      searchRunId: provenance?.searchRunId ?? null,
      searchSource: provenance?.searchSource ?? null,
      advisories: provenance?.advisories ?? null,
      wiring,
      ownerTapReasons: proposal.ownerTapReasons,
      disqualified: proposal.disqualified,
      riskFloor: structured.structuredRiskFloor,
      riskClass: lifecycle.riskClass,
      lifecycleId: lifecycle.lifecycle.lifecycleId,
      programId: lifecycle.program?.programId ?? null,
      founderReviewId: lifecycle.founderReviewId ?? null,
      briefId: lifecycle.brief?.briefId ?? null,
      acquisitionStarted: false,
    },
  });
  return { gap, proposal, lifecycle, acquisitionStarted: false };
}
