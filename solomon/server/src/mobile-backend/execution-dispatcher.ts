import { defaultOwnerAuthority, evaluateAuthority, type AuthorityEvaluation, type AuthorityGrant } from './authority-engine.js';
import { actionSpecForNode, type ConnectorActionSpec } from './connector-registry.js';
import type { ExecutionGraphNode } from './execution-graph.js';

export type DispatchMode = 'DRY_RUN' | 'STAGE' | 'EXECUTE_AFTER_APPROVAL';
export type DispatchStatus = 'STAGED' | 'READY' | 'NEEDS_APPROVAL' | 'BLOCKED' | 'EXECUTED' | 'FAILED';

export interface DispatchRequest {
  node: ExecutionGraphNode;
  tenantId?: string;
  userId?: string;
  env?: Record<string, unknown>;
  approved?: boolean;
  /**
   * The identity of whoever granted the approval. Required for `approved` to take
   * effect, and it must differ from `userId` — the requester who staged this node.
   * Without this separation, the same caller that builds the ExecutionGraph could
   * also mark its own external-action nodes approved by simply sending
   * `approved: true` (or listing the node in `approvedNodeIds`), which is
   * self-approval wearing an approval's clothes rather than a real external
   * approval decision.
   */
  approvedBy?: string;
  authorityGrants?: AuthorityGrant[];
  mode?: DispatchMode;
}

export interface DispatchResult {
  nodeId: string;
  connectorKind: ExecutionGraphNode['connectorKind'];
  mode: DispatchMode;
  status: DispatchStatus;
  externalActionTaken: boolean;
  approvalRequired: boolean;
  approved: boolean;
  authority: AuthorityEvaluation;
  actionSpec: ConnectorActionSpec;
  audit: {
    id: string;
    event: string;
    createdAt: string;
    truthfulState: string;
    authorityDecision: AuthorityEvaluation['decision'];
    reasonCode: AuthorityEvaluation['reasonCode'];
  };
  nextRequiredAction: string;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function statusFromAuthority(authority: AuthorityEvaluation, spec: ConnectorActionSpec, approved: boolean, mode: DispatchMode): DispatchStatus {
  if (authority.decision === 'BLOCK' || spec.status === 'BLOCKED') return 'BLOCKED';
  if (authority.decision === 'REQUIRE_APPROVAL' && !approved) return 'NEEDS_APPROVAL';
  if (mode === 'DRY_RUN') return 'STAGED';
  if (mode === 'STAGE') return 'READY';
  if (mode === 'EXECUTE_AFTER_APPROVAL' && authority.decision === 'ALLOW' && approved && spec.capability.canExecute && spec.capability.availability === 'AVAILABLE') return 'EXECUTED';
  if (mode === 'EXECUTE_AFTER_APPROVAL' && approved && !spec.capability.canExecute) return 'BLOCKED';
  return 'STAGED';
}

function nextAction(status: DispatchStatus, spec: ConnectorActionSpec, authority: AuthorityEvaluation): string {
  if (status === 'BLOCKED') return authority.reason || spec.truthfulState;
  if (status === 'NEEDS_APPROVAL') return authority.reason || 'Request explicit approval before external connector action.';
  if (status === 'READY') return 'Ready to dispatch after approval and connector-specific adapter implementation.';
  if (status === 'EXECUTED') return 'Record outcome, proof, and replay checkpoint.';
  return 'Review staged connector action spec and authority evaluation.';
}

function requireScopedValue(value: unknown, field: 'tenantId' | 'userId'): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error(`FAIL_CLOSED: ${field} is required for execution dispatch.`);
  return raw;
}

/**
 * An approval is only real when it was granted by someone other than the
 * requester. `request.approved` alone is a claim; it becomes authority only
 * when paired with an `approvedBy` identity distinct from `request.userId`
 * (case-insensitively — the same defeat separation-of-duties checks elsewhere
 * in the runtime already guard against). Anything else — no approvedBy, or an
 * approvedBy equal to the requester — is self-approval and is treated as NOT
 * approved, so the node fails closed to REQUIRE_APPROVAL/NEEDS_APPROVAL.
 */
function externalApprovalGranted(request: DispatchRequest): boolean {
  if (!request.approved) return false;
  const approvedBy = (request.approvedBy ?? '').trim();
  if (!approvedBy) return false;
  const requestedBy = (request.userId ?? '').trim();
  if (requestedBy && approvedBy.toLowerCase() === requestedBy.toLowerCase()) return false;
  return true;
}

export function dispatchExecutionNode(request: DispatchRequest): DispatchResult {
  const mode = request.mode ?? 'DRY_RUN';
  const approved = externalApprovalGranted(request);
  const actionSpec = actionSpecForNode(request.node, request.env ?? {});
  const tenantId = requireScopedValue(request.tenantId, 'tenantId');
  const userId = requireScopedValue(request.userId, 'userId');
  const authorityGrants = request.authorityGrants ?? defaultOwnerAuthority(tenantId, userId);
  const authority = evaluateAuthority({ action: actionSpec, tenantId, userId, grants: authorityGrants, approved });
  const status = statusFromAuthority(authority, actionSpec, approved, mode);
  const externalActionTaken = status === 'EXECUTED';

  return {
    nodeId: request.node.id,
    connectorKind: request.node.connectorKind,
    mode,
    status,
    externalActionTaken,
    approvalRequired: authority.approvalRequired,
    approved,
    authority,
    actionSpec,
    audit: {
      id: nowId('dispatch_audit'),
      event: externalActionTaken ? 'CONNECTOR_ACTION_EXECUTED' : 'CONNECTOR_ACTION_STAGED',
      createdAt: new Date().toISOString(),
      truthfulState: actionSpec.truthfulState,
      authorityDecision: authority.decision,
      reasonCode: authority.reasonCode,
    },
    nextRequiredAction: nextAction(status, actionSpec, authority),
  };
}

export function dispatchExecutionGraph(params: {
  nodes: ExecutionGraphNode[];
  tenantId?: string;
  userId?: string;
  env?: Record<string, unknown>;
  approvedNodeIds?: string[];
  /** External approver for every node in `approvedNodeIds`. Must differ from `userId` — see externalApprovalGranted. */
  approvedBy?: string;
  authorityGrants?: AuthorityGrant[];
  mode?: DispatchMode;
}): DispatchResult[] {
  const approved = new Set(params.approvedNodeIds ?? []);
  return params.nodes.map((node) => dispatchExecutionNode({
    node,
    tenantId: params.tenantId,
    userId: params.userId,
    env: params.env,
    approved: approved.has(node.id),
    approvedBy: params.approvedBy,
    authorityGrants: params.authorityGrants,
    mode: params.mode ?? 'DRY_RUN',
  }));
}
