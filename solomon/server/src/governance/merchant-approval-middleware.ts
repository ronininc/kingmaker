// Solomon — Merchant Approval Middleware
// Phase 1B.1 enforcement layer for merchant governance actions.
// This module turns governance from advisory structure into runtime control.

import {
  type FailureLevel,
  type MerchantGovernanceAction,
  type MerchantGovernanceActor,
  type MerchantGovernanceAuditEvent,
  type MerchantGovernancePermissionResult,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';

import { merchantAuditStore } from './merchant-audit-store.js';
import { merchantGovernanceEngine } from './merchant-governance-engine.js';

export interface MerchantApprovalRequest {
  workspaceId: string;
  workspaceName: string;
  actor: MerchantGovernanceActor;
  action: MerchantGovernanceAction;
  actionLabel: string;
  observedFact?: string;
  failureLevel?: FailureLevel;
  downstreamImpact?: string;
  recommendedActions?: string[];
}

export interface MerchantApprovalEnforcementResult {
  allowed: boolean;
  blocked: boolean;
  escalated: boolean;
  decision: MerchantGovernancePermissionResult;
  auditEvent: MerchantGovernanceAuditEvent;
  nextStepPlain: string;
}

function statusFromDecision(decision: MerchantGovernancePermissionResult): MerchantGovernanceAuditEvent['status'] {
  if (decision.decision === 'ALLOW') return 'APPROVED';
  if (decision.decision === 'ESCALATE') return 'ESCALATED';
  return 'BLOCKED';
}

function nextStepFromDecision(decision: MerchantGovernancePermissionResult): string {
  if (decision.decision === 'ALLOW') return 'Action may proceed under current access mode.';
  if (decision.decision === 'ESCALATE') return `Action requires ${decision.escalationMode ?? 'higher'} approval before execution.`;
  return 'Action blocked by merchant governance policy.';
}

export function enforceMerchantApproval(request: MerchantApprovalRequest): MerchantApprovalEnforcementResult {
  const decision = merchantGovernanceEngine.canPerformAction(request.actor.accessMode, request.action);
  const auditEvent = merchantGovernanceEngine.createAuditEvent({
    workspaceId: request.workspaceId,
    workspaceName: request.workspaceName,
    action: request.actionLabel,
    actor: request.actor,
    status: statusFromDecision(decision),
    failureLevel: request.failureLevel,
    originatingLevel: request.failureLevel,
    affectedLevel: request.failureLevel,
    observedFact: request.observedFact ?? decision.reasonPlain,
    downstreamImpact: request.downstreamImpact,
    recommendedActions: request.recommendedActions ?? [nextStepFromDecision(decision)],
    approvalRequired: decision.decision === 'ESCALATE' ? decision.escalationMode ?? 'CORPORATE' : null,
  });

  merchantAuditStore.addAuditEvent(auditEvent);

  return {
    allowed: decision.decision === 'ALLOW',
    blocked: decision.decision === 'BLOCK',
    escalated: decision.decision === 'ESCALATE',
    decision,
    auditEvent,
    nextStepPlain: nextStepFromDecision(decision),
  };
}

export function requireCorporateApprovalForAction(action: MerchantGovernanceAction): boolean {
  return [
    'APPROVE_SMS_CAMPAIGN',
    'APPROVE_BUILD',
    'APPROVE_RELEASE',
    'APPROVE_CODEGEN_EXECUTION',
    'APPROVE_FABRICATION_EXECUTION',
    'MANAGE_CONNECTORS',
    'EXPORT_DATA',
    'MANAGE_USERS',
    'VIEW_COMPANY_FINANCIALS',
    'VIEW_PAYROLL',
  ].includes(action);
}

export function isModeCorporate(mode: SolomonAccessMode): boolean {
  return mode === 'CORPORATE';
}

export function assertMerchantApproval(request: MerchantApprovalRequest): MerchantApprovalEnforcementResult {
  const result = enforceMerchantApproval(request);
  if (!result.allowed) return result;
  return result;
}
