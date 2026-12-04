// Ronin / Solomon — Cross-Node Workflow Routing Contract v1
// Any properly configured node may initiate a governed workflow on another node owned/authorized by the same user.

import type { RoninNodeType, NodeTransport } from './node-connectivity';

export type NodeWorkflowRouteStatus =
  | 'READY'
  | 'QUEUED'
  | 'BLOCKED'
  | 'AWAITING_AUTHORITY'
  | 'TARGET_UNAVAILABLE';

export type NodeWorkflowAuthority = 'SAME_USER' | 'ORG_ADMIN' | 'FOUNDER' | 'DENIED';

export interface NodeIdentityRef {
  nodeId: string;
  nodeType: RoninNodeType;
  ownerUserId: string;
  organizationId?: string;
  displayName: string;
}

export interface NodeWorkflowRouteRequestV1 {
  schemaVersion: '1.0';
  routeRequestId: string;
  workflowId: string;
  initiatingNode: NodeIdentityRef;
  targetNode: NodeIdentityRef;
  requestedByUserId: string;
  authority: NodeWorkflowAuthority;
  preferredTransport: NodeTransport;
  fallbackTransports: NodeTransport[];
  createdAt: string;
  reasonPlain: string;
}

export interface NodeWorkflowRouteDecisionV1 {
  schemaVersion: '1.0';
  routeRequestId: string;
  status: NodeWorkflowRouteStatus;
  mayInitiate: boolean;
  requiresQueue: boolean;
  selectedTransport?: NodeTransport;
  reasonPlain: string;
}

export function sameUserOwnsBothNodes(request: NodeWorkflowRouteRequestV1): boolean {
  return (
    request.initiatingNode.ownerUserId === request.requestedByUserId &&
    request.targetNode.ownerUserId === request.requestedByUserId
  );
}

export function organizationAuthorityMatches(request: NodeWorkflowRouteRequestV1): boolean {
  return Boolean(
    request.initiatingNode.organizationId &&
      request.targetNode.organizationId &&
      request.initiatingNode.organizationId === request.targetNode.organizationId,
  );
}

export function decideNodeWorkflowRoute(request: NodeWorkflowRouteRequestV1): NodeWorkflowRouteDecisionV1 {
  const sameUser = sameUserOwnsBothNodes(request);
  const sameOrg = organizationAuthorityMatches(request);

  if (request.authority === 'DENIED') {
    return {
      schemaVersion: '1.0',
      routeRequestId: request.routeRequestId,
      status: 'BLOCKED',
      mayInitiate: false,
      requiresQueue: false,
      reasonPlain: 'Cross-node workflow blocked: authority denied.',
    };
  }

  if (!sameUser && !sameOrg && request.authority !== 'FOUNDER') {
    return {
      schemaVersion: '1.0',
      routeRequestId: request.routeRequestId,
      status: 'AWAITING_AUTHORITY',
      mayInitiate: false,
      requiresQueue: true,
      reasonPlain: 'Cross-node workflow requires matching owner, organization authority, or founder authority.',
    };
  }

  return {
    schemaVersion: '1.0',
    routeRequestId: request.routeRequestId,
    status: 'READY',
    mayInitiate: true,
    requiresQueue: false,
    selectedTransport: request.preferredTransport,
    reasonPlain: 'Cross-node workflow route approved.',
  };
}

export function createQueuedNodeWorkflowDecision(request: NodeWorkflowRouteRequestV1): NodeWorkflowRouteDecisionV1 {
  return {
    schemaVersion: '1.0',
    routeRequestId: request.routeRequestId,
    status: 'QUEUED',
    mayInitiate: false,
    requiresQueue: true,
    selectedTransport: 'DEFERRED_QUEUE',
    reasonPlain: 'Target node unavailable. Workflow queued for store-and-forward synchronization.',
  };
}
