// ── CRM FULFILMENT LOOP (spine Stage 2) ───────────────────────────────────────
//
// Drains a local CRM's PENDING note-reports: pull every lead whose note still awaits dispatch →
// run each note as a governed command (dispatchLeadWorkOrder) → retire the note so it never
// re-runs. This is the operator-facing "do the work on my leads" pass.
//
// HONEST QUEUE SEMANTICS: a note is retired only when its dispatch SUCCEEDS (the command reached the
// governed pipeline — whether that pipeline executed it or returned a proposal awaiting the
// operator's confirmation, which is correct: side effects are never auto-committed). A dispatch that
// THROWS leaves the note pending, so the next run retries it — never an at-least-once hammer that
// spawns duplicate proposals, never a silent drop. Pure over an injected dispatch → hermetic.

import { dispatchLeadWorkOrder } from './crm-lead-dispatch.js';
import type { OperableCrmConnector } from './crm-connector.js';

export interface FulfilledNote {
  leadId: string;
  noteId: string;
  command: string;
  ok: boolean;
  /** The governed route the command took (build / research / crm / …), from turn.workflowRoute. */
  route?: string;
  /** What Solomon said back — the proposal to confirm, or the executed result (turn.responsePlain). */
  spoken?: string;
  /** True when the turn is a proposal awaiting the operator's confirmation (nothing committed yet). */
  confirmationRequired?: boolean;
  /** True only when an engine genuinely executed the command this turn. */
  executed?: boolean;
  error?: string;
}

export interface FulfillmentLoopResult {
  crmId: string;
  /** Total notes that were pending at the start of this pass. */
  pending: number;
  /** Notes retired this pass (ok=true) and notes left pending for retry (ok=false). */
  processed: FulfilledNote[];
}

export interface FulfillmentLoopInput {
  connector: OperableCrmConnector;
  tenantId: string;
  userId?: string;
  /** Cap the notes drained in one pass (default: all pending). */
  limit?: number;
}

export interface FulfillmentLoopDeps {
  dispatch?: typeof dispatchLeadWorkOrder;
}

export async function runFulfillmentLoop(input: FulfillmentLoopInput, deps: FulfillmentLoopDeps = {}): Promise<FulfillmentLoopResult> {
  const dispatch = deps.dispatch ?? dispatchLeadWorkOrder;
  const pending = await input.connector.pullLeadsWithNewNotes();
  const slice = typeof input.limit === 'number' ? pending.slice(0, Math.max(0, input.limit)) : pending;
  const processed: FulfilledNote[] = [];
  for (const { lead, note } of slice) {
    try {
      const { order, turn } = await dispatch({ lead, note, tenantId: input.tenantId, userId: input.userId }, {});
      // Reached the governed pipeline → retire so it never re-dispatches (a proposal awaiting
      // confirmation is a success: the command is now in flight, gated by the normal confirm step).
      await input.connector.markNoteProcessed(note.id);
      const t = turn as { workflowRoute?: string; responsePlain?: string; confirmationRequired?: boolean; dispatchExecuted?: boolean } | undefined;
      // Surface the outcome to the mission-breakdown review sidebar. writeBack sanitizes (dev links /
      // price only on operator-owned CRMs). Best-effort: the note is already retired, so a write-back
      // hiccup must never re-run it.
      try {
        await input.connector.writeBack({
          leadId: lead.id,
          crmId: input.connector.binding.crmId,
          status: t?.dispatchExecuted ? 'ready-for-review' : 'in-progress',
          summary: String(t?.responsePlain || order.command).slice(0, 500),
        });
      } catch { /* best-effort review surface; the dispatch itself succeeded */ }
      processed.push({
        leadId: lead.id, noteId: note.id, command: order.command, ok: true,
        route: t?.workflowRoute, spoken: t?.responsePlain,
        confirmationRequired: !!t?.confirmationRequired, executed: !!t?.dispatchExecuted,
      });
    } catch (error) {
      // Left PENDING on purpose — the next pass retries it.
      processed.push({ leadId: lead.id, noteId: note.id, command: note.text, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { crmId: input.connector.binding.crmId, pending: pending.length, processed };
}
