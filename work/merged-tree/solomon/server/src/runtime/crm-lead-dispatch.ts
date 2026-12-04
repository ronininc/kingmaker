// ── CRM LEAD → GOVERNED WORK ORDER DISPATCH (spine Stage 2) ───────────────────
//
// The heart of the fulfillment pipeline: a lead + the operator's NOTE-REPORT becomes a GOVERNED TURN
// where the note IS the command (verbatim) and the lead rides as grounding, so Solomon dispatches the
// work to its engines exactly as if the operator had typed the note — but bound to that lead. This is
// the "note-reports become commands Solomon fulfils" step from the product vision.
//
// It reuses the EXISTING governed turn path (runGovernedConversationTurn) and the sanctioned, bounded
// ambientContextFragments channel to carry the lead — NO turn-schema change, so it inherits every gate
// (routing, propose→confirm, egress firewall, engine dispatch) for free. Pure over its injected
// runTurn, so the dispatch is hermetically testable with no model/network.

import { leadNoteToWorkOrder, type CrmLead, type LeadNote, type LeadWorkOrder } from './crm-connector.js';
import { runGovernedConversationTurn } from './governed-conversation-service.js';

/** A compact, bounded grounding line naming the lead the command is bound to. Rides as one ambient
 *  context fragment (≤500 chars) — the same channel the map's location grounding uses. Carries only
 *  routing-relevant, non-identifying business context; no notes/PII beyond the business name. */
export function leadGroundingLine(order: LeadWorkOrder): string {
  const { lead } = order;
  const bits = [
    `Working CRM lead "${lead.name}"${lead.business && lead.business !== lead.name ? ` (${lead.business})` : ''}`,
    lead.domain ? `site: ${lead.domain}` : 'no website on record',
    lead.location?.label ? `at ${lead.location.label}` : '',
    order.accountRef ? `deploy account: ${order.accountRef}` : '',
    `[crm:${order.crmId}]`,
  ].filter(Boolean);
  return bits.join(' · ').slice(0, 500);
}

export interface LeadDispatchInput {
  lead: CrmLead;
  note: LeadNote;
  tenantId: string;
  userId?: string;
  conversationId?: string;
}

export interface LeadDispatchDeps {
  /** Injectable governed-turn runner (defaults to the real one); lets the dispatch be tested hermetically. */
  runTurn?: typeof runGovernedConversationTurn;
}

export interface LeadDispatchResult {
  order: LeadWorkOrder;
  /** The governed turn result (route, proposal/confirmation gate, answer, engine activity). */
  turn: Awaited<ReturnType<typeof runGovernedConversationTurn>>;
}

/**
 * Dispatch one lead's note-report as a governed command bound to that lead. The note text becomes the
 * turn transcript (the command); the lead grounds it via one ambient fragment. Returns the work order
 * + the governed turn result, so the caller can surface the route, any confirmation gate, and the
 * engine activity. Side-effecting only through the governed turn (which is itself gated).
 */
export async function dispatchLeadWorkOrder(input: LeadDispatchInput, deps: LeadDispatchDeps = {}): Promise<LeadDispatchResult> {
  const order = leadNoteToWorkOrder(input.lead, input.note);
  const runTurn = deps.runTurn ?? runGovernedConversationTurn;
  const grounding = leadGroundingLine(order);
  const turn = await runTurn({
    tenantId: input.tenantId,
    userId: input.userId ?? 'operator',
    transcript: order.command, // the note-report IS the command, verbatim
    mode: 'text',
    conversationId: input.conversationId,
    interactionContext: { ambientContextFragments: [grounding] },
  });
  return { order, turn };
}
