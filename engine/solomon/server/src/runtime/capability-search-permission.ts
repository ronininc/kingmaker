// CAPABILITY SEARCH — the owner's STANDING permission for steps 1–5 to run on their own.
//
//   1 gaps · 2 search · 3 research · 4 sandbox trial · 5 build (glue code / clean-room)   ← may be standing
//   6 activation                                                                           ← NEVER standing
//
// The owner gives this once; until then it is OFF. While it is OFF, nothing in the capability search runs
// unless the operator explicitly asks for that run. Activation (step 6) is outside this permission by
// construction: there is no step value for it, a scope naming it is refused, and every state this module
// returns says coversActivation: false. Each capability still needs the owner's own tap to activate.
//
// Persistence = the hash-chained audit trail itself. A grant IS its audit event and a revoke IS its audit
// event; the current state is the tenant's latest grant/revoke event (the same "state from the governed
// chain" pattern capability-gap-trigger uses for proposed gaps). There is no side file that could be
// edited to fake a grant, a grant can never exist without its audit row, and the chain's verification
// covers every change. Any read failure fails closed: not granted.

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { CAPABILITY_SEARCH_ENTITY } from './github-capability-contracts.js';

/** Audit mutation types for the standing permission (the shared CAPABILITY_SEARCH_AUDIT has no entry for it). */
export const STANDING_PERMISSION_AUDIT = {
  granted: 'capabilitySearch.standingPermission.granted',
  revoked: 'capabilitySearch.standingPermission.revoked',
} as const;

/** entityId of every standing-permission audit row (entityType is CAPABILITY_SEARCH_ENTITY). */
export const STANDING_PERMISSION_ENTITY_ID = 'standing-permission';

/** The pipeline steps a standing permission may cover — steps 1–5 only. There is no activation step. */
export type StandingPermissionStep = 'gaps' | 'search' | 'research' | 'trial' | 'build';
export const STANDING_PERMISSION_STEPS: readonly StandingPermissionStep[] = ['gaps', 'search', 'research', 'trial', 'build'];

const STEP_SET = new Set<string>(STANDING_PERMISSION_STEPS);
const ACTIVATION_WORDS = /^(?:6|step-?6|activate|activation|activating|tap|owner-tap|release|install|enable|deploy|go-live|live)$/i;

export interface StandingCapabilitySearchPermission {
  tenantId: string;
  granted: boolean;
  /** Steps the permission covers, in pipeline order; empty when not granted. */
  scope: StandingPermissionStep[];
  grantedBy: string | null;
  grantedAt: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  /** The audit event that set the current state; null when nothing was ever granted. */
  auditEventId: string | null;
  /** Always false: activation is the owner's tap, per capability. No standing permission covers it. */
  coversActivation: false;
}

export class StandingPermissionError extends Error {
  constructor(message: string) {
    super(message.startsWith('FAIL_CLOSED:') ? message : `FAIL_CLOSED: ${message}`);
    this.name = 'StandingPermissionError';
  }
}

function requireTenant(value: unknown): string {
  const tenantId = typeof value === 'string' ? value.trim() : '';
  if (!tenantId) throw new StandingPermissionError('tenantId is required for the capability search permission.');
  return tenantId;
}

function requireOwner(value: unknown, field: string): string {
  const actor = typeof value === 'string' ? value.trim() : '';
  if (!actor) throw new StandingPermissionError(`${field} is required: a standing permission names the owner who gave or withdrew it.`);
  // A system actor can never give itself standing permission.
  if (/^system(?:[-_:]|$)/i.test(actor)) throw new StandingPermissionError(`${field} must be the owner, never a system actor.`);
  return actor.slice(0, 200);
}

/** Validate a requested scope against the closed set of steps 1–5. Activation is refused by name. */
export function normaliseStandingScope(scope: unknown): StandingPermissionStep[] {
  if (!Array.isArray(scope) || scope.length === 0) {
    throw new StandingPermissionError(`a standing permission needs a scope: one or more of ${STANDING_PERMISSION_STEPS.join(', ')}.`);
  }
  const requested = new Set<string>();
  for (const entry of scope) {
    const step = typeof entry === 'string' ? entry.trim().toLowerCase() : '';
    if (ACTIVATION_WORDS.test(step)) {
      throw new StandingPermissionError('activation is never covered by a standing permission; each capability needs the owner\'s own tap.');
    }
    if (!STEP_SET.has(step)) throw new StandingPermissionError(`"${step.slice(0, 40)}" is not a capability search step (${STANDING_PERMISSION_STEPS.join(', ')}).`);
    requested.add(step);
  }
  return STANDING_PERMISSION_STEPS.filter((step) => requested.has(step));
}

function offState(tenantId: string): StandingCapabilitySearchPermission {
  return { tenantId, granted: false, scope: [], grantedBy: null, grantedAt: null, revokedBy: null, revokedAt: null, auditEventId: null, coversActivation: false };
}

interface PermissionRow { eventId: string; mutationType: string; timestamp: string; payloadJson: string }

function latestPermissionEvent(tenantId: string): PermissionRow | null {
  return getGovernanceStorage().read('standingCapabilitySearchPermission', (db) => db.prepare(`
    SELECT eventId, mutationType, timestamp, payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND entityType = ? AND entityId = ? AND mutationType IN (?, ?)
    ORDER BY sequence DESC LIMIT 1
  `).get(tenantId, CAPABILITY_SEARCH_ENTITY, STANDING_PERMISSION_ENTITY_ID, STANDING_PERMISSION_AUDIT.granted, STANDING_PERMISSION_AUDIT.revoked) as PermissionRow | undefined) ?? null;
}

/** The tenant's current standing permission. Default OFF; any unreadable or malformed state is OFF. */
export function getStandingCapabilitySearchPermission(tenantId: string): StandingCapabilitySearchPermission {
  const tenant = requireTenant(tenantId);
  let row: PermissionRow | null;
  try {
    row = latestPermissionEvent(tenant);
  } catch {
    return offState(tenant);
  }
  if (!row) return offState(tenant);
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
  } catch {
    return offState(tenant);
  }
  if (row.mutationType === STANDING_PERMISSION_AUDIT.revoked) {
    return {
      ...offState(tenant),
      revokedBy: typeof payload.revokedBy === 'string' ? payload.revokedBy : null,
      revokedAt: row.timestamp,
      auditEventId: row.eventId,
    };
  }
  // A stored scope is re-validated against today's closed set: anything else is dropped, never widened.
  const stored = Array.isArray(payload.scope) ? payload.scope.map((s) => String(s).trim().toLowerCase()) : [];
  const scope = STANDING_PERMISSION_STEPS.filter((step) => stored.includes(step));
  const grantedBy = typeof payload.grantedBy === 'string' && payload.grantedBy.trim() ? payload.grantedBy : null;
  if (payload.granted !== true || scope.length === 0 || !grantedBy) return offState(tenant);
  return {
    tenantId: tenant,
    granted: true,
    scope,
    grantedBy,
    grantedAt: row.timestamp,
    revokedBy: null,
    revokedAt: null,
    auditEventId: row.eventId,
    coversActivation: false,
  };
}

/** The owner gives the standing permission for the named steps (1–5 only). Audited; replaces any earlier grant. */
export function grantStandingCapabilitySearchPermission(input: {
  tenantId: string;
  grantedBy: string;
  scope: ReadonlyArray<StandingPermissionStep | string>;
}): StandingCapabilitySearchPermission {
  const tenantId = requireTenant(input?.tenantId);
  const grantedBy = requireOwner(input?.grantedBy, 'grantedBy');
  const scope = normaliseStandingScope(input?.scope);
  const previous = getStandingCapabilitySearchPermission(tenantId);
  appendAuditEvent({
    tenantId,
    userId: grantedBy,
    mutationType: STANDING_PERMISSION_AUDIT.granted,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: STANDING_PERMISSION_ENTITY_ID,
    operation: STANDING_PERMISSION_AUDIT.granted,
    payload: {
      granted: true,
      scope,
      grantedBy,
      coversActivation: false,
      replaces: previous.granted ? { scope: previous.scope, grantedBy: previous.grantedBy, auditEventId: previous.auditEventId } : null,
    },
  });
  return getStandingCapabilitySearchPermission(tenantId);
}

/**
 * The owner withdraws the standing permission. Audited when it changes something; revoking a permission that
 * is already off records nothing and returns the current (off) state.
 */
export function revokeStandingCapabilitySearchPermission(input: { tenantId: string; revokedBy: string }): StandingCapabilitySearchPermission {
  const tenantId = requireTenant(input?.tenantId);
  const revokedBy = requireOwner(input?.revokedBy, 'revokedBy');
  const previous = getStandingCapabilitySearchPermission(tenantId);
  if (!previous.granted) return previous;
  appendAuditEvent({
    tenantId,
    userId: revokedBy,
    mutationType: STANDING_PERMISSION_AUDIT.revoked,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: STANDING_PERMISSION_ENTITY_ID,
    operation: STANDING_PERMISSION_AUDIT.revoked,
    payload: { granted: false, revokedBy, previousScope: previous.scope, previousGrantEventId: previous.auditEventId },
  });
  return getStandingCapabilitySearchPermission(tenantId);
}

/**
 * Fail closed unless the owner's standing permission is granted and covers `step` (default: search). Called
 * before any capability search step runs without the operator's explicit request. Activation is refused.
 */
export function assertAutonomousCapabilitySearchAllowed(tenantId: string, step: StandingPermissionStep = 'search'): StandingCapabilitySearchPermission {
  const wanted = String(step ?? '').trim().toLowerCase();
  if (ACTIVATION_WORDS.test(wanted)) {
    throw new StandingPermissionError('activation is never autonomous; each capability needs the owner\'s own tap.');
  }
  if (!STEP_SET.has(wanted)) throw new StandingPermissionError(`"${wanted.slice(0, 40)}" is not a capability search step.`);
  const permission = getStandingCapabilitySearchPermission(tenantId);
  if (!permission.granted) {
    throw new StandingPermissionError('the owner has not given the standing capability search permission; this step runs only on the operator\'s explicit request.');
  }
  if (!permission.scope.includes(wanted as StandingPermissionStep)) {
    throw new StandingPermissionError(`the owner's standing permission does not cover the ${wanted} step (it covers: ${permission.scope.join(', ')}).`);
  }
  return permission;
}

/** Non-throwing form of the check, for callers that branch on it. */
export function autonomousCapabilitySearchAllowed(tenantId: string, step: StandingPermissionStep = 'search'): boolean {
  try {
    assertAutonomousCapabilitySearchAllowed(tenantId, step);
    return true;
  } catch {
    return false;
  }
}
