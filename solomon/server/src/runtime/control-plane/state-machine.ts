import type { DeterministicStateId, StateTransitionRecord } from '../../../../contracts/types.js';
import { getGovernanceStorage } from '../../storage/db.js';
import { appendMetaStateTransition } from '../../storage/meta-governance.js';
import { mapStateTransitionRecord } from './shared.js';

type StateMachineName =
  | 'workspace'
  | 'inquiry'
  | 'codegen'
  | 'fabrication'
  | 'node_install'
  | 'node_execution'
  | 'runtime_update'
  | 'recovery';

const MACHINE_TRANSITIONS: Record<StateMachineName, Record<string, DeterministicStateId[]>> = {
  workspace: {
    NONE: ['REQUESTED', 'CLOSED'],
    REQUESTED: ['OPEN', 'BLOCKED'],
    OPEN: ['LAUNCHED', 'CLOSED', 'BLOCKED'],
    LAUNCHED: ['CLOSED', 'COMPLETED'],
    CLOSED: ['OPEN', 'COMPLETED'],
    BLOCKED: ['CLOSED'],
  },
  inquiry: {
    NONE: ['REQUESTED'],
    REQUESTED: ['GOVERNANCE_PASSED', 'BLOCKED'],
    GOVERNANCE_PASSED: ['UPLOAD_CONTEXT_VALIDATED', 'BLOCKED'],
    UPLOAD_CONTEXT_VALIDATED: ['INTERNET_APPROVED', 'COMPLETED', 'BLOCKED'],
    INTERNET_APPROVED: ['INTERNET_GOVERNED', 'BLOCKED'],
    INTERNET_GOVERNED: ['COMPLETED', 'BLOCKED'],
    BLOCKED: ['FAILED'],
  },
  codegen: {
    NONE: ['REQUESTED'],
    REQUESTED: ['GOVERNANCE_PASSED', 'BLOCKED'],
    GOVERNANCE_PASSED: ['REQUIREMENTS_EXTRACTED', 'BLOCKED'],
    REQUIREMENTS_EXTRACTED: ['CONTRACT_SELECTED', 'BLOCKED'],
    CONTRACT_SELECTED: ['GENERATED', 'BLOCKED'],
    GENERATED: ['VALIDATED', 'BLOCKED'],
    VALIDATED: ['PROVED', 'BLOCKED'],
    PROVED: ['COMPLETED', 'BLOCKED'],
    BLOCKED: ['FAILED'],
  },
  fabrication: {
    NONE: ['REQUESTED'],
    REQUESTED: ['UPLOAD_CONTEXT_VALIDATED', 'BLOCKED'],
    UPLOAD_CONTEXT_VALIDATED: ['INTERNET_APPROVED', 'PROVED', 'COMPLETED', 'BLOCKED'],
    INTERNET_APPROVED: ['PROVED', 'BLOCKED'],
    PROVED: ['COMPLETED', 'BLOCKED'],
    BLOCKED: ['FAILED'],
  },
  node_install: {
    NONE: ['REQUESTED'],
    REQUESTED: ['GOVERNANCE_PASSED', 'BLOCKED'],
    GOVERNANCE_PASSED: ['VALIDATED', 'BLOCKED'],
    VALIDATED: ['COMPLETED', 'BLOCKED'],
    BLOCKED: ['FAILED'],
  },
  node_execution: {
    NONE: ['REQUESTED'],
    REQUESTED: ['GOVERNANCE_PASSED', 'BLOCKED'],
    GOVERNANCE_PASSED: ['UPLOAD_CONTEXT_VALIDATED', 'BLOCKED'],
    UPLOAD_CONTEXT_VALIDATED: ['COMPLETED', 'BLOCKED'],
    BLOCKED: ['FAILED'],
  },
  runtime_update: {
    NONE: ['REQUESTED'],
    REQUESTED: ['VALIDATED', 'BLOCKED'],
    VALIDATED: ['STAGED', 'BLOCKED'],
    STAGED: ['SNAPSHOT_CREATED', 'BLOCKED'],
    SNAPSHOT_CREATED: ['APPLIED', 'BLOCKED'],
    APPLIED: ['COMPLETED', 'RESTORED', 'BLOCKED'],
    RESTORED: ['COMPLETED'],
    COMPLETED: ['ROLLED_BACK'],
    ROLLED_BACK: ['REQUESTED'],
    BLOCKED: ['FAILED', 'ROLLED_BACK'],
  },
  recovery: {
    NONE: ['REQUESTED'],
    REQUESTED: ['PAUSED', 'RESUMED', 'BLOCKED'] as DeterministicStateId[],
    PAUSED: ['REQUESTED', 'COMPLETED', 'BLOCKED'],
    RESUMED: ['COMPLETED', 'PAUSED', 'BLOCKED'] as DeterministicStateId[],
    BLOCKED: ['FAILED', 'ROLLED_BACK'],
  } as unknown as Record<string, DeterministicStateId[]>,
};

const LEGACY_RECOVERY_ALIASES: Record<string, DeterministicStateId> = {
  RESUMED: 'REQUESTED',
};

function normalizeState(machine: StateMachineName, state: string | null | undefined): string {
  const value = (state ?? 'NONE').trim().toUpperCase() || 'NONE';
  if (machine === 'recovery' && LEGACY_RECOVERY_ALIASES[value]) {
    return LEGACY_RECOVERY_ALIASES[value];
  }
  return value;
}

function assertAllowedTransition(machine: StateMachineName, previousState: string, nextState: DeterministicStateId): void {
  const allowed = MACHINE_TRANSITIONS[machine][previousState] ?? [];
  if (!allowed.includes(nextState)) {
    throw new Error(`FAIL_CLOSED: Invalid ${machine} state transition ${previousState} -> ${nextState}.`);
  }
}

function persistedState(params: {
  tenantId: string;
  stateMachine: StateMachineName;
  entityType: string;
  entityId: string;
}): string {
  return getGovernanceStorage().read('getLatestMetaStateTransition', (db) => {
    const row = db.prepare(`
      SELECT nextState
      FROM meta_state_transitions
      WHERE tenantId = ? AND stateMachine = ? AND entityType = ? AND entityId = ?
      ORDER BY createdAt DESC, rowid DESC
      LIMIT 1
    `).get(params.tenantId, params.stateMachine, params.entityType, params.entityId) as { nextState: string } | undefined;
    return normalizeState(params.stateMachine, row?.nextState);
  });
}

export function transitionDeterministicState(params: {
  tenantId: string;
  actorId: string;
  authorityMode: string;
  stateMachine: StateMachineName;
  entityType: string;
  entityId: string;
  previousState?: string | null;
  nextState: DeterministicStateId;
  reason: string;
  workflowId?: string | null;
  eventId?: string | null;
  policyDecisionId?: string | null;
  permissionDecisionId?: string | null;
}): StateTransitionRecord {
  const actualPreviousState = persistedState(params);
  const claimedPreviousState = params.previousState == null
    ? actualPreviousState
    : normalizeState(params.stateMachine, params.previousState);
  if (claimedPreviousState !== actualPreviousState) {
    throw new Error(`FAIL_CLOSED: Stale ${params.stateMachine} state for ${params.entityId}; expected ${actualPreviousState}, received ${claimedPreviousState}.`);
  }
  const previousState = actualPreviousState;
  assertAllowedTransition(params.stateMachine, previousState, params.nextState);
  return mapStateTransitionRecord(
    appendMetaStateTransition({
      tenantId: params.tenantId,
      actorId: params.actorId,
      authorityMode: params.authorityMode,
      stateMachine: params.stateMachine,
      entityType: params.entityType,
      entityId: params.entityId,
      previousState,
      nextState: params.nextState,
      reason: params.reason,
      workflowId: params.workflowId ?? null,
      eventId: params.eventId ?? null,
      policyDecisionId: params.policyDecisionId ?? null,
      permissionDecisionId: params.permissionDecisionId ?? null,
    }),
  );
}

export function validStateTransitionsFor(machine: StateMachineName, previousState?: string | null): DeterministicStateId[] {
  return [...(MACHINE_TRANSITIONS[machine][normalizeState(machine, previousState)] ?? [])];
}
