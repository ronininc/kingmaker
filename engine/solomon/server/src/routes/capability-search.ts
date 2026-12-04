// /api/capability-search — the read model behind the capability-search board, and the owner-tap request.
//
//   GET  /board?gapKey=          one gap's whole pipeline, read from the audit chain and the saved snapshots:
//                                gap → ranked candidates (score + reasons) → research route/facts → trial
//                                receipt → proposal → activation requests → the audit rows with their hashes.
//                                Read-only. No gapKey = the gap with the newest audit activity.
//   POST /activation-request     {gapKey, fullName, conversationId?} — PROPOSES activation through the
//                                control-surface broker (origin 'capability-activation', always RED, so the
//                                owner confirms on the card with the two-word challenge via confirmById).
//                                The route itself never activates anything: it returns once the proposal is
//                                PENDING. Only the owner's confirmation runs the continuation
//                                (capability-activation-continuation.ts), which approves the capability's
//                                STAGED Vault entry as the owner. Audited as capabilitySearch.activationRequested.
//   POST /run                    {gapKey} — the owner's explicit request to run one curated gap through search →
//                                research → contained trial → proposal (capability-search-pipeline.ts). It stops
//                                at the owner's tap and returns where it stopped and why; every stage audits itself.
//
// Doctrine:
//   • The tenant is ALWAYS the server-bound one (requireBoundTenantIdFromRequest).
//   • Audit payloads are DATA. Each field is read by name and bounded; an unknown shape is shown as missing,
//     never guessed. Research text is not carried — only its route and structured facts.
//   • Sandbox first: a candidate can be proposed for activation only with a PASSED trial receipt on the audit
//     chain for the exact commit — contained, network denied, within its memory budget. There is no VM; the
//     board says "contained", never "VM-isolated".

import { Router, type Request, type Response } from 'express';
import { CAPABILITY_ACTIVATION_ORIGIN } from '../runtime/capability-activation-continuation.js';
import { resolveApprovalIdentity } from '../runtime/approval-identity.js';
import { createFileLedger, type AcquisitionLedger } from '../runtime/capability-acquisition-loop.js';
import { runCapabilitySearchPipeline, type CapabilitySearchPipelineResult } from '../runtime/capability-search-pipeline.js';
import { appendAuditEvent } from '../storage/db.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  CS_KEYS, getControlService, maxTier,
  type ActionBroker, type EffectModel, type EffectVerdict, type Principal, type PrincipalVerifier, type ProposeDecision,
  type ToolCall, type ToolDescriptor,
} from '../runtime/control-surface/contracts.js';
import {
  auditGapKey, loadGapShortlist, resolveCapabilitySearchDeps, LICENCE_WORDS, OWNER_TAP_WORDS,
  type CapabilitySearchAuditRow, type CapabilitySearchLaneDeps, type GapShortlist, type ShortlistCandidate,
} from '../runtime/capability-search-lane.js';
import {
  CAPABILITY_SEARCH_AUDIT, CAPABILITY_SEARCH_ENTITY,
  type GapSpec, type OwnerTapReason, type ResearchRoute,
} from '../runtime/github-capability-contracts.js';

export const ACTIVATION_ORIGIN = CAPABILITY_ACTIVATION_ORIGIN;
export const ACTIVATION_TOOL_ID = 'capability-search.activate';
/** Audit rows the board shows for one gap (newest last). */
export const BOARD_AUDIT_ROWS = 40;

// ── Board shape (mirrored in app/src/machine/capabilitySearchView.ts) ───────────────────────────────

export interface BoardGap {
  key: string;
  capability: string;
  tier: string;
  memoryBudgetMb: number;
  platforms: string[];
  acceptance: string;
  source: string | null;
  status: 'SEARCHABLE' | 'NEEDS_OWNER_TEST';
}

export interface BoardResearch {
  eventId: string;
  at: string;
  kind: 'research' | 'buildSpec';
  fullName: string;
  pinnedSha: string;
  route: ResearchRoute | null;
  facts: { installMethod: string | null; platforms: string[]; dependencies: string[]; lastRelease: { tag: string; publishedAt: string } | null } | null;
}

export interface BoardTrial {
  eventId: string;
  at: string;
  receiptId: string;
  fullName: string;
  pinnedSha: string;
  executed: boolean;
  stage: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  peakRssMb: number | null;
  memoryBudgetMb: number | null;
  withinBudget: boolean;
  networkDenied: boolean;
  /** 'contained' when the receipt says so; anything else is shown as unknown (there is no VM). */
  isolation: 'contained' | 'unknown';
  containment: string;
  logsSha256: string;
  reasons: string[];
}

export interface BoardProposal {
  eventId: string;
  at: string;
  fullName: string;
  riskClass: 'GREEN' | 'YELLOW' | 'RED' | null;
  ownerTapReasons: OwnerTapReason[];
  disqualified: boolean | null;
  licenceClass: string | null;
}

export interface BoardActivation {
  eventId: string;
  at: string;
  fullName: string;
  pinnedSha: string;
  outcome: string;
  proposalId: string | null;
  riskTier: string | null;
}

export interface BoardAuditEntry {
  sequence: number;
  eventId: string;
  type: string;
  step: string;
  entityId: string;
  at: string;
  newHash: string;
  prevHash: string;
  payloadHash: string;
}

export interface BoardRunState {
  at: string;
  runId: string;
  outcome: 'COMPLETED' | 'FAILED' | 'UNKNOWN';
  code: string | null;
  error: string | null;
}

export interface CapabilitySearchBoard {
  ok: true;
  standingPermission: boolean;
  channelApproved: boolean;
  gaps: { searchable: BoardGap[]; needsOwnerTest: BoardGap[] };
  gap: BoardGap | null;
  search: (Omit<GapShortlist, 'gapKey'>) | null;
  /** Why the saved search could not be ranked (a snapshot that no longer matches its sha256, …). */
  searchError: string | null;
  lastRun: BoardRunState | null;
  research: BoardResearch[];
  trials: BoardTrial[];
  proposals: BoardProposal[];
  activations: BoardActivation[];
  audit: BoardAuditEntry[];
}

// ── Defensive payload readers ───────────────────────────────────────────────────────────────────────

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean => v === true;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strList = (v: unknown, maxItems = 12, maxLen = 80): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, maxItems).map((x) => str(x, maxLen)) : []);

const OWNER_TAP_ORDER: OwnerTapReason[] = ['LICENCE_COPYLEFT', 'LICENCE_WEAK_COPYLEFT', 'LICENCE_UNKNOWN', 'OPEN_ADVISORY', 'ARCHIVED', 'INACTIVE', 'SENSITIVE_WIRING'];
function tapReasons(...lists: unknown[]): OwnerTapReason[] {
  const seen = new Set<string>();
  for (const list of lists) for (const r of Array.isArray(list) ? list : []) if (typeof r === 'string') seen.add(r);
  return OWNER_TAP_ORDER.filter((r) => seen.has(r));
}

const STEP_LABEL: Record<string, string> = {
  [CAPABILITY_SEARCH_AUDIT.gapSpecs]: 'Gap specs',
  [CAPABILITY_SEARCH_AUDIT.run]: 'Search',
  [CAPABILITY_SEARCH_AUDIT.advisoryCheck]: 'Advisory check',
  [CAPABILITY_SEARCH_AUDIT.research]: 'Research',
  [CAPABILITY_SEARCH_AUDIT.trial]: 'Trial',
  [CAPABILITY_SEARCH_AUDIT.buildSpec]: 'Build spec',
  [CAPABILITY_SEARCH_AUDIT.proposal]: 'Proposal',
  [CAPABILITY_SEARCH_AUDIT.activationRequested]: 'Activation requested',
};

const RESEARCH_ROUTES: ReadonlySet<string> = new Set(['glue-build', 'clean-room', 'no-fit']);
const INSTALL_METHODS: ReadonlySet<string> = new Set(['npm', 'pip', 'cargo', 'go', 'brew', 'binary-release', 'source-build', 'unknown']);

export function readResearchRow(row: CapabilitySearchAuditRow): BoardResearch {
  const p = row.payload;
  const facts = obj(p.facts ?? obj(p.research).facts);
  const hasFacts = Object.keys(facts).length > 0;
  const release = obj(facts.lastRelease);
  const route = str(p.route ?? obj(p.research).route ?? obj(p.buildSpec).route);
  return {
    eventId: row.eventId,
    at: row.timestamp,
    kind: row.mutationType === CAPABILITY_SEARCH_AUDIT.buildSpec ? 'buildSpec' : 'research',
    fullName: str(p.fullName ?? obj(p.candidate).fullName, 140),
    pinnedSha: str(p.pinnedSha ?? obj(p.candidate).pinnedSha, 40),
    route: RESEARCH_ROUTES.has(route) ? route as ResearchRoute : null,
    facts: hasFacts ? {
      installMethod: INSTALL_METHODS.has(str(facts.installMethod)) ? str(facts.installMethod) : null,
      platforms: strList(facts.platforms),
      dependencies: strList(facts.dependencies, 20, 80),
      lastRelease: str(release.tag) ? { tag: str(release.tag, 80), publishedAt: str(release.publishedAt, 40) } : null,
    } : null,
  };
}

export function readTrialRow(row: CapabilitySearchAuditRow): BoardTrial {
  const p = row.payload;
  return {
    eventId: row.eventId,
    at: row.timestamp,
    receiptId: str(p.receiptId, 120) || row.entityId,
    fullName: str(p.fullName, 140),
    pinnedSha: str(p.pinnedSha, 40),
    executed: bool(p.executed),
    stage: str(p.stage, 60),
    passed: bool(p.passed),
    exitCode: num(p.exitCode),
    timedOut: bool(p.timedOut),
    peakRssMb: num(p.peakRssMb),
    memoryBudgetMb: num(p.memoryBudgetMb),
    withinBudget: bool(p.withinBudget),
    networkDenied: bool(p.networkDenied),
    isolation: p.isolation === 'contained' ? 'contained' : 'unknown',
    containment: str(p.containment, 60),
    logsSha256: str(p.logsSha256, 64),
    reasons: strList(p.reasons, 8, 300),
  };
}

export function readProposalRow(row: CapabilitySearchAuditRow): BoardProposal {
  const p = row.payload;
  const proposal = obj(p.proposal);
  const risk = str(p.riskClass ?? p.risk ?? proposal.riskClass).toUpperCase();
  const disq = p.disqualified ?? proposal.disqualified;
  return {
    eventId: row.eventId,
    at: row.timestamp,
    fullName: str(p.fullName ?? proposal.name ?? obj(p.candidate).fullName, 140),
    riskClass: risk === 'GREEN' || risk === 'YELLOW' || risk === 'RED' ? risk : null,
    ownerTapReasons: tapReasons(p.ownerTapReasons, proposal.ownerTapReasons),
    disqualified: typeof disq === 'boolean' ? disq : null,
    licenceClass: str(p.licenceClass ?? proposal.licenceClass, 20) || null,
  };
}

function readActivationRow(row: CapabilitySearchAuditRow): BoardActivation {
  const p = row.payload;
  return {
    eventId: row.eventId,
    at: row.timestamp,
    fullName: str(p.fullName, 140),
    pinnedSha: str(p.pinnedSha, 40),
    outcome: str(p.outcome, 40) || 'UNKNOWN',
    proposalId: str(p.proposalId, 80) || null,
    riskTier: str(p.riskTier, 12) || null,
  };
}

function readRunRow(row: CapabilitySearchAuditRow): BoardRunState {
  const p = row.payload;
  const outcome = p.outcome === 'COMPLETED' || p.outcome === 'FAILED' ? p.outcome : 'UNKNOWN';
  return { at: row.timestamp, runId: str(p.runId, 40), outcome, code: str(p.code, 40) || null, error: str(p.error, 300) || null };
}

function auditEntry(row: CapabilitySearchAuditRow): BoardAuditEntry {
  return {
    sequence: row.sequence,
    eventId: row.eventId,
    type: row.mutationType,
    step: STEP_LABEL[row.mutationType] ?? row.mutationType,
    entityId: str(row.entityId, 140),
    at: row.timestamp,
    newHash: row.newHash,
    prevHash: row.prevHash,
    payloadHash: row.payloadHash,
  };
}

function boardGap(gap: GapSpec, status: BoardGap['status']): BoardGap {
  return {
    key: gap.key,
    capability: str(gap.capability, 140),
    tier: str(gap.tier, 20),
    memoryBudgetMb: num(gap.memoryBudgetMb) ?? 0,
    platforms: strList(gap.platforms),
    acceptance: str(gap.acceptanceTest?.description, 300),
    source: gap.source ?? null,
    status,
  };
}

// ── The board ───────────────────────────────────────────────────────────────────────────────────────

/** Rows that belong to one gap; advisory rows join through the candidates they name. */
function rowsForGap(rows: readonly CapabilitySearchAuditRow[], gapKey: string, names: ReadonlySet<string>): CapabilitySearchAuditRow[] {
  return rows.filter((row) => {
    const key = auditGapKey(row);
    if (key) return key === gapKey;
    return row.mutationType === CAPABILITY_SEARCH_AUDIT.advisoryCheck && names.has(str(row.payload.fullName, 140));
  });
}

/**
 * The whole board for one gap. Read-only: audit rows and saved snapshots only — nothing is fetched, ranked
 * anew from the network, or written.
 */
export function buildCapabilitySearchBoard(input: { tenantId: string; gapKey?: string | null }, deps: CapabilitySearchLaneDeps = {}): CapabilitySearchBoard {
  const d = resolveCapabilitySearchDeps(deps);
  const tenantId = String(input.tenantId ?? '').trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for the capability-search board.');
  const listed = d.listGaps({ tenantId });
  const searchable = listed.searchable.map((g) => boardGap(g, 'SEARCHABLE'));
  const needsOwnerTest: BoardGap[] = listed.needsOwnerTest.map((g) => ({
    key: g.key, capability: str(g.capability, 140), tier: '', memoryBudgetMb: 0, platforms: [], acceptance: '', source: g.source ?? null, status: 'NEEDS_OWNER_TEST',
  }));
  const rows = d.auditRows(tenantId);

  // Which gap: the asked one, else the searchable gap with the newest audit activity, else the first.
  const asked = String(input.gapKey ?? '').trim();
  let spec: GapSpec | null = null;
  if (asked) spec = listed.searchable.find((g) => g.key === asked) ?? d.gapForKey(asked);
  if (!asked) {
    for (let i = rows.length - 1; i >= 0 && !spec; i -= 1) {
      const key = auditGapKey(rows[i]!);
      spec = key ? listed.searchable.find((g) => g.key === key) ?? null : null;
    }
    spec = spec ?? listed.searchable[0] ?? null;
  }
  const gap: BoardGap | null = spec ? boardGap(spec, 'SEARCHABLE') : needsOwnerTest.find((g) => g.key === asked) ?? null;
  const board: CapabilitySearchBoard = {
    ok: true,
    standingPermission: Boolean(d.standingPermission(tenantId)),
    channelApproved: d.channelApproved(),
    gaps: { searchable, needsOwnerTest },
    gap,
    search: null,
    searchError: null,
    lastRun: null,
    research: [],
    trials: [],
    proposals: [],
    activations: [],
    audit: [],
  };
  if (!gap) return board;

  let shortlist: GapShortlist | null = null;
  if (spec) {
    try {
      shortlist = loadGapShortlist(spec, { auditRows: rows, dataDir: d.dataDir });
    } catch (error) {
      board.searchError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
  }
  if (shortlist) {
    const { gapKey: _omit, ...rest } = shortlist;
    void _omit;
    board.search = rest;
  }
  const names = new Set<string>([...(shortlist?.ranked ?? []), ...(shortlist?.rejected ?? [])].map((c) => c.fullName));
  const mine = rowsForGap(rows, gap.key, names);
  for (const row of mine) {
    if (row.mutationType === CAPABILITY_SEARCH_AUDIT.run) board.lastRun = readRunRow(row);
    else if (row.mutationType === CAPABILITY_SEARCH_AUDIT.research || row.mutationType === CAPABILITY_SEARCH_AUDIT.buildSpec) board.research.push(readResearchRow(row));
    else if (row.mutationType === CAPABILITY_SEARCH_AUDIT.trial) board.trials.push(readTrialRow(row));
    else if (row.mutationType === CAPABILITY_SEARCH_AUDIT.proposal) board.proposals.push(readProposalRow(row));
    else if (row.mutationType === CAPABILITY_SEARCH_AUDIT.activationRequested) board.activations.push(readActivationRow(row));
  }
  board.audit = mine.slice(-BOARD_AUDIT_ROWS).map(auditEntry);
  return board;
}

// ── Activation request (the owner's tap is the broker's confirm, never this route) ────────────────

export interface ActivationRequestDeps extends CapabilitySearchLaneDeps {
  broker?: ActionBroker | null;
  effect?: EffectModel | null;
}

export interface ActivationRequestResult {
  status: number;
  body: Record<string, unknown>;
}

function decisionView(decision: ProposeDecision): Record<string, unknown> {
  if (decision.kind === 'PROPOSED') {
    const p = decision.proposal;
    return { kind: decision.kind, spoken: decision.spoken, proposal: { proposalId: p.proposalId, origin: p.origin, riskTier: p.riskTier, summary: p.summary, challenge: p.challenge, expiresAt: p.expiresAt, status: p.status } };
  }
  if (decision.kind === 'AUTO_APPROVED') return { kind: decision.kind, reason: decision.reason };
  return { kind: decision.kind, spoken: decision.spoken, ...(decision.kind === 'REFUSED' ? { reason: decision.reason } : {}) };
}

const ACTIVATION_DESCRIPTOR: ToolDescriptor = {
  toolId: ACTIVATION_TOOL_ID, providerId: 'capability-search', source: 'system', title: 'Activate a searched capability',
  description: 'Wire a GitHub capability that passed its contained trial into Solomon (owner tap, per capability).',
  inputSchema: { type: 'object', required: ['gapKey', 'fullName', 'pinnedSha', 'trialReceiptId'] },
  riskTier: 'RED', actionClass: ACTIVATION_TOOL_ID, reversible: false, externalWrite: false, movesMoney: false,
  touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: ['capability', 'activate'], verbs: ['activate'], latencyClass: 'slow',
};

/**
 * Propose activating one candidate for one gap. Preconditions come from the audit chain and the saved
 * snapshots only. Every outcome past "unknown gap" is audited as capabilitySearch.activationRequested.
 * Returns once the broker has decided; it never confirms, and nothing here can activate.
 */
export async function requestCapabilityActivation(
  input: { tenantId: string; userId: string; gapKey: string; fullName: string; conversationId: string | null; principal: Principal },
  deps: ActivationRequestDeps = {},
): Promise<ActivationRequestResult> {
  const d = resolveCapabilitySearchDeps(deps);
  const tenantId = String(input.tenantId ?? '').trim();
  const gapKey = String(input.gapKey ?? '').trim();
  const fullName = String(input.fullName ?? '').trim();
  if (!tenantId || !gapKey || !fullName) return { status: 400, body: { ok: false, error: 'GAP_AND_CANDIDATE_REQUIRED', activated: false } };
  const gap = d.listGaps({ tenantId }).searchable.find((g) => g.key === gapKey) ?? d.gapForKey(gapKey);
  if (!gap) return { status: 404, body: { ok: false, error: 'UNKNOWN_GAP', message: 'That gap is not a curated, searchable gap.', activated: false } };

  const audit = (payload: Record<string, unknown>): string | null => {
    try {
      return appendAuditEvent({
        tenantId, userId: input.userId || 'operator',
        mutationType: CAPABILITY_SEARCH_AUDIT.activationRequested, entityType: CAPABILITY_SEARCH_ENTITY, entityId: fullName,
        operation: CAPABILITY_SEARCH_AUDIT.activationRequested,
        payload: { gapKey, fullName, ...payload },
      }).eventId;
    } catch {
      return null;
    }
  };
  const refuse = (status: number, error: string, message: string, extra: Record<string, unknown> = {}): ActivationRequestResult => {
    const auditEventId = audit({ outcome: 'PRECONDITION_FAILED', reason: error, ...extra });
    return { status, body: { ok: false, error, message, activated: false, auditEventId } };
  };

  const rows = d.auditRows(tenantId);
  let shortlist: GapShortlist | null;
  try {
    shortlist = loadGapShortlist(gap, { auditRows: rows, dataDir: d.dataDir });
  } catch (error) {
    return refuse(409, 'SAVED_SEARCH_UNVERIFIED', (error instanceof Error ? error.message : String(error)).slice(0, 300));
  }
  if (!shortlist) return refuse(409, 'NO_SAVED_SEARCH', 'This gap has no saved search; nothing can be proposed.');
  if (shortlist.rejected.some((c) => c.fullName === fullName)) {
    return refuse(409, 'ARCHIVED_NEEDS_TAP_BEFORE_SANDBOX', 'An archived repository needs your tap before it even enters the sandbox.');
  }
  const candidate: ShortlistCandidate | undefined = shortlist.ranked.find((c) => c.fullName === fullName);
  if (!candidate) return refuse(404, 'NOT_A_CANDIDATE', 'That repository is not in the gap\'s latest saved ranking.');

  // Sandbox first: the newest trial for this candidate must have passed, contained, offline and in budget.
  const trialRow = [...rows].reverse().find((r) => r.mutationType === CAPABILITY_SEARCH_AUDIT.trial && auditGapKey(r) === gapKey && str(r.payload.fullName, 140) === fullName);
  const trial = trialRow ? readTrialRow(trialRow) : null;
  if (!trial) return refuse(409, 'NO_TRIAL', 'No trial receipt for this candidate: it runs in the sandbox before it can be proposed.');
  if (!trial.executed || !trial.passed) return refuse(409, 'TRIAL_NOT_PASSED', 'The latest trial did not pass.', { trialReceiptId: trial.receiptId });
  if (trial.isolation !== 'contained' || !trial.networkDenied) return refuse(409, 'TRIAL_NOT_CONTAINED', 'The latest trial was not proven contained with the network denied.', { trialReceiptId: trial.receiptId });
  if (!trial.withinBudget) return refuse(409, 'TRIAL_OVER_BUDGET', 'The latest trial ran over the gap\'s memory budget.', { trialReceiptId: trial.receiptId });
  if (!/^[0-9a-f]{40}$/.test(trial.pinnedSha)) return refuse(409, 'TRIAL_UNPINNED', 'The trial receipt is not pinned to a commit.', { trialReceiptId: trial.receiptId });
  if (candidate.pinnedSha && candidate.pinnedSha !== trial.pinnedSha) {
    return refuse(409, 'PIN_MISMATCH', 'The trial ran on a different commit than the one now pinned; trial the pinned commit first.', { trialReceiptId: trial.receiptId, pinnedSha: candidate.pinnedSha, trialSha: trial.pinnedSha });
  }

  const proposalRow = [...rows].reverse().find((r) => r.mutationType === CAPABILITY_SEARCH_AUDIT.proposal && auditGapKey(r) === gapKey && readProposalRow(r).fullName === fullName);
  const proposal = proposalRow ? readProposalRow(proposalRow) : null;
  const ownerTapReasons = tapReasons(candidate.ownerTapReasons, proposal?.ownerTapReasons ?? []);

  const broker = deps.broker === undefined ? getControlService<ActionBroker>(CS_KEYS.broker) : deps.broker;
  if (!broker) {
    const auditEventId = audit({ outcome: 'AUTHORITY_UNAVAILABLE', pinnedSha: trial.pinnedSha, trialReceiptId: trial.receiptId });
    return { status: 503, body: { ok: false, error: 'authority_unavailable', message: 'The confirmation authority is not running; nothing was proposed.', activated: false, auditEventId } };
  }

  const sha7 = trial.pinnedSha.slice(0, 7);
  const toolCall: ToolCall = {
    toolId: ACTIVATION_TOOL_ID,
    args: {
      gapKey, fullName, pinnedSha: trial.pinnedSha, trialReceiptId: trial.receiptId, trialAuditEventId: trial.eventId,
      licenceClass: candidate.licenceClass, ownerTapReasons, snapshotSha256: candidate.snapshotSha256,
    },
    rationale: 'owner asked to activate a capability that passed its contained trial',
  };
  const effect = deps.effect === undefined ? getControlService<EffectModel>(CS_KEYS.effect) : deps.effect;
  let modelVerdict: EffectVerdict | null = null;
  try { modelVerdict = effect ? effect.classify(ACTIVATION_DESCRIPTOR, toolCall) : null; } catch { modelVerdict = null; }
  // Always RED: new code into the live system, per capability, the owner's two-word confirm.
  const verdict: EffectVerdict = {
    tier: maxTier('RED', modelVerdict?.tier ?? 'RED'),
    reasons: ['activates third-party code in Solomon', ...ownerTapReasons.map((r) => `owner_tap:${r}`), ...(modelVerdict?.reasons ?? [])],
    reversible: false, externalWrite: false, movesMoney: false, actionClass: ACTIVATION_TOOL_ID,
  };
  const rss = trial.peakRssMb === null ? 'peak memory not measured' : `peak ${Math.round(trial.peakRssMb)} MB of ${gap.memoryBudgetMb} MB`;
  const taps = ownerTapReasons.length ? ` Needs your tap for: ${ownerTapReasons.map((r) => OWNER_TAP_WORDS[r]).join(', ')}.` : '';
  const summary = `Activate ${fullName} at ${sha7} for ${gap.capability || gap.key} (${LICENCE_WORDS[candidate.licenceClass]}; trial passed, contained, network denied, ${rss}).${taps}`;

  const decision = await broker.propose({
    tenantId, userId: input.userId || 'operator', conversationId: input.conversationId, origin: ACTIVATION_ORIGIN, runId: null,
    toolCall, descriptor: ACTIVATION_DESCRIPTOR, verdict, summary, requester: input.principal, plannerSource: 'ui', untrustedInputsUsed: false,
  });
  // A RED proposal is never auto-approved by the broker; if anything else ever comes back, nothing runs here.
  const proposalId = decision.kind === 'PROPOSED' ? decision.proposal.proposalId : null;
  const auditEventId = audit({
    outcome: decision.kind, proposalId, riskTier: verdict.tier, pinnedSha: trial.pinnedSha, trialReceiptId: trial.receiptId,
    trialAuditEventId: trial.eventId, licenceClass: candidate.licenceClass, ownerTapReasons,
    ...(decision.kind === 'REFUSED' ? { reason: decision.reason } : {}),
  });
  const status = decision.kind === 'PROPOSED' ? 202 : decision.kind === 'NEEDS_OWNER' ? 403 : 409;
  return { status, body: { ok: decision.kind === 'PROPOSED', decision: decisionView(decision), activated: false, auditEventId } };
}

// ── HTTP ────────────────────────────────────────────────────────────────────────────────────────────

function ids(req: Request, res: Response): { tenantId: string; userId: string } {
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
  const account = (res.locals as { authSession?: { account?: { id?: unknown } } })?.authSession?.account;
  return { tenantId, userId: typeof account?.id === 'string' ? account.id : 'operator' };
}

function fail(res: Response, error: unknown): void {
  if (sendTenantAccessDenied(res, error)) return;
  res.status(500).json({ ok: false, error: 'CAPABILITY_SEARCH_ERROR', message: error instanceof Error ? error.message.slice(0, 300) : 'unexpected error' });
}

export const capabilitySearchRouter = Router();

capabilitySearchRouter.get('/board', (req, res) => {
  try {
    const { tenantId } = ids(req, res);
    const gapKey = typeof req.query.gapKey === 'string' ? req.query.gapKey.slice(0, 120) : null;
    res.json(buildCapabilitySearchBoard({ tenantId, gapKey }));
  } catch (error) { fail(res, error); }
});

capabilitySearchRouter.post('/activation-request', async (req, res) => {
  try {
    const who = ids(req, res);
    const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
    if (!verifier) { res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The principal verifier is not available; nothing was proposed.', activated: false }); return; }
    const principal = verifier.fromHttpRequest(req, who);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await requestCapabilityActivation({
      ...who, principal,
      gapKey: typeof body.gapKey === 'string' ? body.gapKey.slice(0, 120) : '',
      fullName: typeof body.fullName === 'string' ? body.fullName.slice(0, 140) : '',
      conversationId: typeof body.conversationId === 'string' && body.conversationId.trim() ? body.conversationId.trim().slice(0, 200) : null,
    });
    res.status(result.status).json(result.body);
  } catch (error) { fail(res, error); }
});

let _ledger: AcquisitionLedger | null = null;

/** The pipeline result without its bulky research payload: where it stopped, why, and what each stage decided. */
export function pipelineRunView(run: CapabilitySearchPipelineResult): Record<string, unknown> {
  const candidate = run.resolution?.candidate ?? null;
  return {
    gapKey: run.gapKey,
    authority: run.authority,
    status: run.status,
    reached: run.reached,
    why: run.why,
    search: run.resolution ? { status: run.resolution.status, why: run.resolution.why, source: run.resolution.searchSource } : null,
    candidate: candidate ? { fullName: candidate.fullName, pinnedSha: candidate.pinnedSha, score: candidate.score, licenceClass: candidate.licenceClass, snapshotSha256: candidate.snapshotSha256 } : null,
    research: run.research ? { route: run.research.route, reasons: run.research.reasons, buildSpecSha256: run.research.buildSpecSha256 ?? null, auditEventIds: run.research.auditEventIds } : null,
    trial: run.trial ? {
      receiptId: run.trial.receiptId, executed: run.trial.executed, passed: run.trial.passed, isolation: run.trial.isolation,
      containment: run.trial.containment, networkDenied: run.trial.networkDenied, peakRssMb: run.trial.peakRssMb,
      memoryBudgetMb: run.trial.memoryBudgetMb, withinBudget: run.trial.withinBudget, logsSha256: run.trial.logsSha256,
      reasons: run.trial.reasons, auditEventId: run.trial.auditEventId ?? null,
    } : null,
    proposal: run.proposal,
    build: run.build,
  };
}

capabilitySearchRouter.post('/run', async (req, res) => {
  try {
    const { tenantId } = ids(req, res);
    const approver = resolveApprovalIdentity(req);
    if (!approver) { res.status(401).json({ ok: false, error: 'APPROVER_NOT_AUTHENTICATED', message: 'A pipeline run is the owner\'s explicit request; sign in first.' }); return; }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const gapKey = typeof body.gapKey === 'string' ? body.gapKey.trim().slice(0, 120) : '';
    if (!gapKey) { res.status(400).json({ ok: false, error: 'GAP_REQUIRED' }); return; }
    _ledger ??= createFileLedger();
    const run = await runCapabilitySearchPipeline({
      tenantId, gapKey, actorId: approver.approverId, operatorRequested: true,
      registeredSkillIds: _ledger.coreCapabilities().map((c) => c.id),
    });
    res.json({ ok: run.status === 'WAITING_FOR_OWNER', run: pipelineRunView(run) });
  } catch (error) { fail(res, error); }
});
