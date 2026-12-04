// ── CRM FUNCTIONS ← SOLOMON ENGINES (assist routing) + USAGE ATTRIBUTION ──────
//
// The operator's framing: the CRM is the surface, and Solomon's ENGINES ASSIST the CRM's functions.
// Each CRM function routes to the engine(s) that power it. This module is the routing table + a pure
// informational activity roll-up; it invokes nothing.
//
// OPERATOR DECISION 2026-09-28: engine assist is LOCAL and FREE. There is NO per-use billing, metering
// charge, price or charge amount on this path. Solomon's local engines are the brain when Solomon is
// attached (brain: 'solomon-local'); when Solomon is absent the CRM falls back to its own Cloudflare
// Workers AI — that fallback lives CRM-side, not here. The binding's BillingModel (crm-connector.ts)
// is deliberately NOT read on the assist path; summarizeCrmUsage is an activity log only.
//
//   CRM function            →  assisting Solomon engines
//   ────────────────────────────────────────────────────
//   map-data                →  OSIRIS (world-intelligence spine) + God's Eye (geo-intel)
//   website-build           →  codegen + Titan (render/build)
//   marketing-research      →  evidence dashboard + task-queue (data-holding across a plan)
//   game-art                →  OpenToonz (animated sprites / sprite sheets — PRODUCTION only; listing,
//                              pricing or selling the art is a proposal that needs the operator's go-ahead)
//
// Adding a CRM function = one row here; the engines are the existing ones, not new builds.

import type { CrmBinding, DisciplineStack } from './crm-connector.js';

/** A function the CRM asks Solomon to perform on its behalf. */
export type CrmFunction = 'map-data' | 'website-build' | 'marketing-research' | 'game-art';

/** Which Solomon engines assist each CRM function. Engine ids are the existing runtime engines. */
export const CRM_FUNCTION_ENGINES: Record<CrmFunction, readonly string[]> = {
  'map-data': ['osiris', 'gods-eye'],
  'website-build': ['codegen', 'titan'],
  'marketing-research': ['evidence-dashboard', 'task-queue'],
  'game-art': ['opentoonz'],
};

/** Which discipline stack a CRM function belongs to — the unit the client must have purchased. */
export const STACK_FOR_FUNCTION: Record<CrmFunction, DisciplineStack> = {
  'map-data': 'map-data',
  'website-build': 'website-build',
  'marketing-research': 'marketing-research',
  'game-art': 'game-art',
};

/** The engines that assist a CRM function (honest empty for an unknown function). */
export function enginesForFunction(fn: CrmFunction): readonly string[] {
  return CRM_FUNCTION_ENGINES[fn] ?? [];
}

/** The result of gating a CRM function against a binding's entitlement — default-deny. */
export interface AssistDecision {
  enabled: boolean;
  engines: readonly string[];
  reason: string;
  /** Which brain runs the engines. 'solomon-local' = Solomon's own local engines (free). */
  brain: AssistBrain;
}

/** Where the assist runs. Never a paid/metered lane (operator decision 2026-09-28). */
export type AssistBrain = 'solomon-local' | 'byo' | 'none';

/**
 * DEFAULT-DENY entitlement gate. A CRM function's engines fire ONLY when the client has purchased
 * that discipline stack AND has an AI brain. No stack → shut off. No brain → basic lead finder only.
 * This is the per-client permission wall: capabilities are off until paid for + installed.
 */
export function resolveAssist(binding: CrmBinding, fn: CrmFunction): AssistDecision {
  const stack = STACK_FOR_FUNCTION[fn];
  const brain: AssistBrain = binding.entitlement.brain === 'byo' ? 'byo' : binding.entitlement.brain === 'solomon' ? 'solomon-local' : 'none';
  if (!stack) return { enabled: false, engines: [], reason: `Unknown CRM function "${fn}".`, brain };
  if (!binding.entitlement.stacks.includes(stack)) {
    return { enabled: false, engines: [], reason: `The "${stack}" discipline stack is not installed for ${binding.label} — install it to unlock this.`, brain };
  }
  if (binding.entitlement.brain === 'none') {
    return { enabled: false, engines: [], reason: `${binding.label} has no AI brain — it runs as a basic lead finder. Attach Solomon (local, free) or bring your own to enable this.`, brain };
  }
  return { enabled: true, engines: enginesForFunction(fn), reason: `Assisting via ${brain === 'byo' ? "the client's own brain" : "Solomon's local engines (free)"}.`, brain };
}

/** One use of a Solomon engine on behalf of an attached CRM — an ACTIVITY record, never a charge. */
export interface EngineUsageEvent {
  crmId: string;
  fn: CrmFunction;
  engineId: string;
  /** Work units (e.g. engine calls) — informational load only; no price is ever attached. */
  units: number;
  at: string;
}

/** A per-CRM activity roll-up. INFORMATIONAL ONLY (operator decision 2026-09-28): no pricing fields,
 *  no billable flag, no charge amounts — assist is local and free. */
export interface CrmUsageSummary {
  crmId: string;
  party: string;
  informational: true;
  totalUnits: number;
  byEngine: Record<string, number>;
  byFunction: Record<string, number>;
}

/**
 * Roll up activity events for ONE binding. Pure. Events for other CRMs are ignored (never mixed), so
 * the operator sees each CRM's own engine load. Nothing here is billed.
 */
export function summarizeCrmUsage(binding: CrmBinding, events: readonly EngineUsageEvent[]): CrmUsageSummary {
  const byEngine: Record<string, number> = {};
  const byFunction: Record<string, number> = {};
  let totalUnits = 0;
  for (const ev of events) {
    if (ev.crmId !== binding.crmId) continue; // never attribute one CRM's activity to another
    if (!(ev.units >= 0)) continue;           // ignore negative/NaN units
    totalUnits += ev.units;
    byEngine[ev.engineId] = (byEngine[ev.engineId] ?? 0) + ev.units;
    byFunction[ev.fn] = (byFunction[ev.fn] ?? 0) + ev.units;
  }
  return {
    crmId: binding.crmId,
    party: binding.party,
    informational: true,
    totalUnits,
    byEngine,
    byFunction,
  };
}
