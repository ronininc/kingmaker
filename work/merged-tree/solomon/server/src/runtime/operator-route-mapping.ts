import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import type { OperatorObjective } from './intelligent-operator.js';

// PHASE-2 DISPATCH MAPPING — bridge the brain's objective id-space to the engine routes the
// governed turn dispatches. The brain reasons in connector/engine ids ('clover','gmail','codegen',
// 'website'); the turn dispatches GovernedWorkflowRoute names. This maps one to the other, or
// returns null to DEFER to the existing classifier (never guess a route).
//
// Domain-neutral: a WRITE or MESSAGE to ANY connector target runs on the connector engine — which
// already owns the governed propose→confirm→execute path, drift re-check, and rollback — and a
// BUILD runs on codegen. Reads and unresolved objectives are left to the existing router.

export function mapObjectiveToRoute(objective: OperatorObjective): GovernedWorkflowRoute | null {
  switch (objective.action) {
    case 'BUILD':
      return 'codegen';
    case 'WRITE':
      // The CRM has its own governed lane (planCrm: read, capture, import) — not the generic connector engine.
      if (objective.targetSystem === 'crm') return 'crm';
      return objective.targetSystem ? 'connector' : null;
    case 'MESSAGE':
      // A write/send needs a resolved target system; without one the objective is BLOCKED upstream
      // and never reaches here, but guard anyway so a routeless objective defers rather than guesses.
      return objective.targetSystem ? 'connector' : null;
    case 'READ':
    case 'ANSWER':
    case 'UNKNOWN':
    default:
      return null;
  }
}

// PHASE-2 TANDEM MAPPING — bridge an engine/target id (the name a decomposed goal stage carries)
// to the GovernedWorkflowRoute the turn actually DISPATCHES. Same discipline as mapObjectiveToRoute:
// only routes route-dispatch's switch handles are returned, and an id with no dispatched route
// yields null so the caller DEFERS that stage rather than emitting a route that would fall to NONE.
// Deliberately excludes any engine with no dispatched lane in v1 (e.g. Titan motion → 'showcase',
// which route-dispatch does not dispatch): those defer rather than guess.
export function mapEngineTargetToRoute(target: string): GovernedWorkflowRoute | null {
  switch (String(target || '').trim().toLowerCase()) {
    case 'codegen':
    case 'website':
      return 'codegen';
    case 'research':
    case 'answer-engine':
      return 'research';
    case 'titan':
      return 'create';
    case 'render':
    case 'render-mesh':
      return 'render';
    case 'fabrication':
      return 'fabrication';
    case 'clover':
    case 'gmail':
    case 'google_sheets':
    case 'google_docs':
    case 'google_calendar':
      return 'connector';
    default:
      return null;
  }
}
