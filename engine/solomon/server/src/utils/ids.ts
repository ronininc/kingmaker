import { randomBytes } from 'crypto';

/**
 * Generate a cryptographically random prefixed ID.
 * Format: sol_<prefix>_<timestamp>_<random>
 */
export function generateId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = randomBytes(8).toString('hex');
  return `sol_${prefix}_${ts}_${rand}`;
}

export function decisionId(): string { return generateId('dec'); }
export function ledgerId(): string   { return generateId('led'); }
export function reviewId(): string   { return generateId('rev'); }
export function reviewActionId(): string { return generateId('rva'); }
export function actionApprovalId(): string { return generateId('apa'); }
export function actionExecutionId(): string { return generateId('axe'); }
export function outcomeId(): string { return generateId('out'); }
export function certId(): string     { return generateId('crt'); }
export function replayId(): string   { return generateId('rpl'); }
export function updateEventId(): string { return generateId('upd'); }
export function traceId(): string    { return generateId('trc'); }
export function stateTransitionId(): string { return generateId('stt'); }
export function policyDecisionId(): string { return generateId('pld'); }
export function permissionDecisionId(): string { return generateId('prm'); }
export function systemEventId(): string { return generateId('evt'); }
export function workflowId(): string { return generateId('wfl'); }
export function workflowStepId(): string { return generateId('wst'); }
export function boundaryActionId(): string { return generateId('bnd'); }
export function scheduledJobId(): string { return generateId('sch'); }
export function secretAccessEventId(): string { return generateId('sec'); }
export function runtimeSnapshotId(): string { return generateId('snp'); }
export function hardwareSafetyEventId(): string { return generateId('hse'); }
export function economicAssessmentId(): string { return generateId('eco'); }
export function learningBoundaryId(): string { return generateId('lrn'); }

