// ── GENERAL GOVERNED-MUTATION ENTRY (default-DENY) ───────────────────────────
//
// SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §3.2 [1] / §4.2 #0 — "the central hole".
//
// Before this file, `dispatchRoute` was a fixed 8-case switch with
// `default:{kind:'NONE'}` and `inferWorkflowRoute` a hand-written keyword
// classifier. A novel proposal shape — `{category:'filesystem-write', action:'save
// ~/Documents/offer.pdf'}` — matched nothing and fell through to the read/answer
// (question/research) lanes: it was NEITHER governed NOR executed, and worse, could
// be silently ANSWERED as prose. A read-only assistant that answers a mutation
// request instead of refusing it is the exact failure this closes.
//
// `executeGeneralProposal` is the single entry a proposer (Hermes, voice, HTTP)
// hands a `{category, provider, action, args}` mutation to. It routes a RECOGNIZED
// category to the correct EXISTING governed lane — where the proposal is created in
// a PROPOSED state that still requires the governed /api/execution approve+execute
// path — and, the whole point, returns a typed `UNSUPPORTED_MUTATION` **default-DENY**
// refusal for ANY category it does not explicitly wire. It NEVER falls through to a
// read/answer lane, and it never executes inline: creating a proposal is not
// performing it.
//
// FAIL-CLOSED by construction: the wired set is an explicit allowlist; the default
// arm of the switch is the refusal. Adding a category is a deliberate edit, never an
// accident of a missing branch.

import {
  sharedConnectorOrchestrationRuntime,
  type ConnectorAdapterId,
  type ConnectorActionKind,
} from './connector-orchestration-runtime.js';
import { MissionActionLedgerRuntime, type MissionActionKind } from './mission-action-ledger-runtime.js';

/** A proposed mutation as it arrives from a proposer. Shape only — never trusted to self-authorize. */
export interface GeneralProposalInput {
  /** The mutation family, e.g. 'connector' | 'crm'. Anything outside the wired set is default-DENIED. */
  category: string;
  /** The concrete provider/adapter within the category, e.g. 'clover', 'gmail'. */
  provider?: string;
  /** The verb, e.g. 'apply' | 'send' | 'capture'. */
  action?: string;
  /** Structured, provider-specific arguments. Carried onto the governed proposal payload verbatim. */
  args?: Record<string, unknown>;
  /**
   * The AUTHENTICATED initiating principal (§3.2: NOT a literal). Required — a proposal with no
   * identifiable requester cannot later satisfy the approver≠requester check, so it is rejected.
   */
  requestedBy: string;
  tenantId: string;
  userId: string;
}

export type GeneralProposalResult =
  /**
   * Routed to a real governed lane and created there in a PROPOSED state. It is NOT executed —
   * the operator must approve+execute it through /api/execution. `executed` is always false here.
   */
  | {
      status: 'PROPOSED';
      executed: false;
      category: string;
      lane: string;
      proposalId: string;
      requiresGovernedExecution: true;
      spoken: string;
    }
  /**
   * DEFAULT-DENY. The category is not wired to any governed mutation lane, so it is refused
   * rather than answered. This is the typed refusal §4.2 #0 requires — never a research answer.
   */
  | {
      status: 'UNSUPPORTED_MUTATION';
      code: 'UNSUPPORTED_MUTATION';
      executed: false;
      denied: true;
      category: string;
      reason: string;
      spoken: string;
    }
  /**
   * The proposal shape itself was malformed (no tenant/requester, or a wired lane rejected the
   * concrete args). Still a refusal, still never an answer.
   */
  | {
      status: 'INVALID';
      code: 'INVALID_PROPOSAL';
      executed: false;
      denied: true;
      category: string;
      reason: string;
      spoken: string;
    };

// The EXPLICIT allowlist — the unified governed-mutation authority. A category not present here is
// refused by the default arm below. Extended from {connector, crm} to cover EVERY real Solomon
// action tool (codegen/fabrication/create), so a proposer — voice or a governed appendage — can hand
// Solomon ANY of its actions and have it routed to the right lane as a PROPOSED (never inline)
// governed action: authority over all tools. A lane appears here only once a real governed proposal
// path backs it; truly unwired/dangerous categories (filesystem-write, payment-transfer, …) stay denied.
const WIRED_CATEGORIES = ['connector', 'crm', 'codegen', 'fabrication', 'create'] as const;
type WiredCategory = (typeof WIRED_CATEGORIES)[number];

function isWiredCategory(category: string): category is WiredCategory {
  return (WIRED_CATEGORIES as readonly string[]).includes(category);
}

// Provider name → connector adapter. An unrecognized provider is NOT force-routed; it falls to the
// INVALID refusal, so a connector-category proposal for an adapter I have no lane for is denied.
const CONNECTOR_PROVIDER_TO_ADAPTER: Readonly<Record<string, ConnectorAdapterId>> = {
  clover: 'clover',
  gmail: 'gmail',
  google_chat: 'google_chat',
  sms: 'sms_twilio',
  sms_twilio: 'sms_twilio',
  twilio: 'sms_twilio',
  os_terminal: 'os_terminal',
  http_read: 'http_read',
};

function toConnectorActionKind(action: string | undefined): ConnectorActionKind {
  const a = String(action ?? '').trim().toLowerCase();
  if (a === 'read') return 'read';
  if (a === 'draft') return 'draft';
  if (a === 'send') return 'send';
  if (a === 'terminal_command' || a === 'terminal') return 'terminal_command';
  // Every write verb (apply/update/create/write/delete/refund/…) maps to the governed 'apply' kind.
  return 'apply';
}

// One process-wide ledger so the general lane's CRM proposals share the same audit store as
// the HTTP mission-action-ledger route.
const sharedMissionActionLedger = new MissionActionLedgerRuntime();

/** Test-only reset so exact-count assertions in the proof suite are deterministic. */
export function __resetGeneralProposalLedgerForTests(): void {
  sharedMissionActionLedger.resetForTests();
}

/**
 * Record a CONFIRMED, committed governed action on the shared ledger — used by a wired lane (e.g.
 * `planCrm`) after the operator has confirmed and the real write happened. Recording is audit, not
 * execution: the caller performs the write; this leaves the truthful receipt. `approvedBy` is the
 * authenticated approver, `operatorConfirmed` is forced true (a committed record without confirmation
 * would be downgraded to PROPOSED by the ledger's fail-closed rule).
 */
export function recordGeneralProposalCommitted(input: {
  tenantId: string;
  kind: MissionActionKind;
  adapterId?: string | null;
  naturalLanguageRequest: string;
  approvedBy: string;
  result: 'EXECUTED_OK' | 'EXECUTED_FAILED' | 'BLOCKED';
  reason?: string;
}): { actionId: string; state: string } {
  const record = sharedMissionActionLedger.record({
    tenantId: input.tenantId,
    kind: input.kind,
    adapterId: input.adapterId ?? null,
    naturalLanguageRequest: input.naturalLanguageRequest,
    state: input.result === 'EXECUTED_OK' ? 'EXECUTED' : input.result === 'BLOCKED' ? 'BLOCKED' : 'FAILED',
    operatorConfirmed: true,
    result: input.result,
    reason: input.reason ?? `Committed by ${input.approvedBy}; ledger receipt for a governed write.`,
  });
  return { actionId: record.actionId, state: record.state };
}

function deny(category: string, reason: string): GeneralProposalResult {
  return {
    status: 'UNSUPPORTED_MUTATION',
    code: 'UNSUPPORTED_MUTATION',
    executed: false,
    denied: true,
    category,
    reason,
    spoken: `I can't run that. "${category || '(none)'}" is not a governed mutation lane I have wired, so I am refusing it rather than answering it. Nothing was changed.`,
  };
}

function invalid(category: string, reason: string): GeneralProposalResult {
  return {
    status: 'INVALID',
    code: 'INVALID_PROPOSAL',
    executed: false,
    denied: true,
    category,
    reason,
    spoken: `I can't run that proposal: ${reason} Nothing was changed.`,
  };
}

/**
 * THE SINGLE ENTRY for a proposed mutation. Routes a recognized category to its governed lane and
 * DEFAULT-DENIES everything else with a typed UNSUPPORTED_MUTATION refusal. Never answers, never
 * executes inline — a PROPOSED result must still traverse /api/execution to commit.
 */
export function executeGeneralProposal(input: GeneralProposalInput): GeneralProposalResult {
  const category = String(input?.category ?? '').trim().toLowerCase();
  const tenantId = String(input?.tenantId ?? '').trim();
  const requestedBy = String(input?.requestedBy ?? '').trim();

  // Shape guards first — a malformed proposal is refused, not answered.
  if (!tenantId) return invalid(category, 'no tenant was supplied.');
  if (!requestedBy) return invalid(category, 'no authenticated requester was supplied.');

  // DEFAULT-DENY: the allowlist check is the gate. Anything not wired is refused here,
  // BEFORE any lane-specific logic, so a novel category can never reach a read/answer path.
  if (!isWiredCategory(category)) {
    return deny(category, `Category "${category}" has no governed mutation lane; default-deny.`);
  }

  switch (category as WiredCategory) {
    case 'connector':
      return routeConnectorProposal(input, requestedBy);
    case 'crm':
      // crm is genuinely wired: route-dispatch's planCrm uses this PROPOSED as its propose-gate and then
      // performs the real capture (captureCrmCustomer) on the operator's confirmation, recording a committed
      // ledger receipt. So the proposal here IS executed — just by planCrm, not by handing the id to /api/execution.
      return routeCrmProposal(input, requestedBy);
    case 'codegen':
    case 'fabrication':
    case 'create':
      // Recognized, but NOT executable via this lane. routeBuildProposal only ever recorded an AUDIT-ONLY
      // mission action (MissionActionLedgerRuntime never executes), and NOTHING consumes that id: no
      // production caller passes these categories here, and /api/execution operates unrelated
      // execution-package/graph stores that cannot run a mission-action id — so returning PROPOSED promised
      // an approve+execute path the operator can never run. Refuse honestly with UNSUPPORTED_MUTATION until a
      // real <category> executor store is wired. (The direct engines — planCodegen / planFabrication — run
      // through their own governed routes; this general-proposal entry for them is what was never wired.)
      return deny(category, `the ${category} lane has no wired approve+execute path through the general-proposal entry — a mission-action record is audit-only and nothing can run it, so a PROPOSED result would promise an execution you can never approve. UNSUPPORTED_MUTATION until a real ${category} executor store is wired here.`);
    default:
      // Unreachable given isWiredCategory, but the default arm is STILL a refusal, never a fallthrough.
      return deny(category, 'no governed mutation lane; default-deny.');
  }
}

function routeConnectorProposal(input: GeneralProposalInput, requestedBy: string): GeneralProposalResult {
  const provider = String(input.provider ?? '').trim().toLowerCase();
  const adapterId = CONNECTOR_PROVIDER_TO_ADAPTER[provider];
  if (!adapterId) {
    return invalid('connector', `provider "${provider || '(none)'}" has no connector adapter wired.`);
  }
  const actionKind = toConnectorActionKind(input.action);
  try {
    const proposal = sharedConnectorOrchestrationRuntime.createProposal({
      tenantId: input.tenantId,
      adapterId,
      actionKind,
      naturalLanguageRequest: `General proposal: ${input.action ?? actionKind} via ${provider} (requested by ${requestedBy})`,
      // requestedBy is threaded as the proposal owner — the authenticated initiating principal,
      // so the later approver≠requester comparison runs against a real identity, not a literal.
      owner: requestedBy,
      resources: ['authenticated proposer', `${provider} adapter`],
      blockers: [],
      payload: { ...(input.args ?? {}), generalProposalCategory: 'connector', requestedBy },
    });
    return {
      status: 'PROPOSED',
      executed: false,
      category: 'connector',
      lane: `connector-orchestration:${adapterId}`,
      proposalId: proposal.proposalId,
      requiresGovernedExecution: true,
      spoken: `Proposed a ${provider} ${actionKind} for governed approval. It is held in ${proposal.state} and will only run after you approve and execute it through the governed execution path.`,
    };
  } catch (error) {
    // A lane that rejects the concrete args (unknown adapter, unsupported provider op, payment
    // boundary) is a refusal — surface it typed, never as an answer.
    return invalid('connector', `the connector lane refused it (${error instanceof Error ? error.message : String(error)}).`);
  }
}

// CRM is a WIRED lane: this records a PROPOSED audit action as the propose-gate, and route-dispatch's
// planCrm performs the real capture (captureCrmCustomer) + a committed ledger receipt on the operator's
// confirmation. Recording is NOT execution — the ledger downgrades any confirmed state that arrives without
// operator confirmation, so a bare proposal can never masquerade as a committed write; the real write is
// planCrm's, gated on this PROPOSED status.
function routeCrmProposal(input: GeneralProposalInput, requestedBy: string): GeneralProposalResult {
  const args = input.args ?? {};
  const fullName = String(args.fullName ?? args.name ?? '').trim();
  if (!fullName) return invalid('crm', 'a CRM proposal needs a customer name in args.fullName.');
  try {
    const record = sharedMissionActionLedger.record({
      tenantId: input.tenantId,
      kind: 'connector-apply',
      adapterId: 'crm',
      naturalLanguageRequest: `CRM ${String(input.action ?? 'capture').trim() || 'capture'} proposal: ${fullName} (requested by ${requestedBy})`,
      state: 'PROPOSED',
      operatorConfirmed: false,
      reason: 'General proposal routed to CRM lane; awaiting governed approval before capture.',
    });
    return {
      status: 'PROPOSED',
      executed: false,
      category: 'crm',
      lane: 'mission-action-ledger:crm',
      proposalId: record.actionId,
      requiresGovernedExecution: true,
      spoken: `Proposed a CRM ${String(input.action ?? 'capture').trim() || 'capture'} for ${fullName} for governed approval. It is recorded as ${record.state}; nothing is written until you approve it.`,
    };
  } catch (error) {
    return invalid('crm', `the CRM lane refused it (${error instanceof Error ? error.message : String(error)}).`);
  }
}

