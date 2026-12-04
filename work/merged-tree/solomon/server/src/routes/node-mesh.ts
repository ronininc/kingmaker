import { Router, type Request, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';
import {
  createNodeWorkflow,
  getNode,
  listNodeWorkflows,
  listNodes,
  registerNode,
  updateNodeStatus,
  type NodeKind,
  type NodeStatus,
  type SolomonNodeRecord,
  type WorkflowAuthority,
} from '../runtime/node-registry-runtime.js';

export const nodeMeshRouter = Router();

// The mesh registry is separate from downloadable node packs (/api/nodes): a phone, desktop or
// CRM node is part of the tenant's own mesh whether or not the edition ships installable packs,
// so this surface is deliberately not behind the node-pack edition gate.

// Every record here is tenant-scoped, so even a read needs an identified session. A guest has no
// tenant to be scoped to, and getAuthenticatedSession fails closed when no session is present.
function meshTenantId(res: Response): string {
  return normalizeTenantId(getAuthenticatedSession(res).account.defaultTenantId, 'defaultTenantId');
}

// Matches /api/nodes: the router is mounted under optional auth so the surface is reachable, and
// each write asserts ROOT itself rather than trusting the mount to have gated it.
function requireRootMeshTenant(res: Response, action: string): string {
  const session = getAuthenticatedSession(res);
  if (session.account.role !== 'ROOT') {
    throw new Error(`FAIL_CLOSED: ${action} requires ROOT authority.`);
  }
  return normalizeTenantId(session.account.defaultTenantId, 'defaultTenantId');
}

// The registry looks nodes up by nodeId alone, so any route that accepts a caller-supplied nodeId
// has to re-assert tenancy here — otherwise it would hand one tenant a write handle on another
// tenant's node, which is exactly what evaluateNodeRoute refuses to do at routing time.
function requireOwnedNode(nodeId: string, tenantId: string): SolomonNodeRecord {
  const node = getNode(nodeId);
  if (node.tenantId !== tenantId) {
    throw new Error('FAIL_CLOSED: Cross-tenant node access is blocked.');
  }
  return node;
}

function normalizeRequestedStatus(value: unknown): NodeStatus {
  if (value === 'ONLINE' || value === 'OFFLINE' || value === 'DEGRADED' || value === 'BLOCKED') return value;
  throw new Error('FAIL_CLOSED: Node status must be ONLINE, OFFLINE, DEGRADED or BLOCKED.');
}

function failWith(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

nodeMeshRouter.get('/', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listNodes(meshTenantId(res)) });
  } catch (error) {
    return failWith(res, error);
  }
});

nodeMeshRouter.post('/register', (req: Request, res: Response) => {
  try {
    const tenantId = requireRootMeshTenant(res, 'Node mesh registration');
    const body = (req.body ?? {}) as {
      tenantId?: string;
      nodeKind?: string;
      displayName?: string;
      capabilities?: unknown;
      authority?: string;
      locationHint?: string;
      healthScore?: number;
    };

    // Tenancy comes from the session, never the body. Honouring a caller-supplied tenantId would
    // let one tenant seed routable nodes inside another and hollow out the cross-tenant block.
    const requestedTenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';
    if (requestedTenantId && requestedTenantId !== tenantId) {
      throw new Error('FAIL_CLOSED: Nodes can only be registered into the session tenant.');
    }

    return res.json({
      ok: true,
      // nodeKind and authority are passed through as-is: registerNode normalizes both, so this
      // route must not pre-coerce them into something the registry would have refused.
      data: registerNode({
        tenantId,
        nodeKind: body.nodeKind as NodeKind,
        displayName: typeof body.displayName === 'string' ? body.displayName : '',
        capabilities: Array.isArray(body.capabilities) ? body.capabilities.map((capability) => String(capability)) : [],
        authority: body.authority as WorkflowAuthority | undefined,
        locationHint: typeof body.locationHint === 'string' ? body.locationHint : undefined,
        healthScore: typeof body.healthScore === 'number' ? body.healthScore : undefined,
      }),
    });
  } catch (error) {
    return failWith(res, error);
  }
});

nodeMeshRouter.post('/heartbeat', (req: Request, res: Response) => {
  try {
    const tenantId = requireRootMeshTenant(res, 'Node mesh heartbeat');
    const body = (req.body ?? {}) as { nodeId?: string; status?: unknown; healthScore?: number };
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : '';
    if (!nodeId) throw new Error('FAIL_CLOSED: nodeId is required for a node mesh heartbeat.');
    requireOwnedNode(nodeId, tenantId);
    return res.json({
      ok: true,
      data: updateNodeStatus(
        nodeId,
        normalizeRequestedStatus(body.status),
        typeof body.healthScore === 'number' ? body.healthScore : undefined,
      ),
    });
  } catch (error) {
    return failWith(res, error);
  }
});

nodeMeshRouter.get('/workflows', (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: listNodeWorkflows(meshTenantId(res)) });
  } catch (error) {
    return failWith(res, error);
  }
});

nodeMeshRouter.post('/workflows', (req: Request, res: Response) => {
  try {
    const tenantId = requireRootMeshTenant(res, 'Node mesh routing');
    const body = (req.body ?? {}) as {
      originNodeId?: string;
      targetNodeId?: string;
      objective?: string;
      requiredCapability?: string;
      payload?: Record<string, unknown>;
      requiresApproval?: boolean;
    };
    const originNodeId = typeof body.originNodeId === 'string' ? body.originNodeId.trim() : '';
    const targetNodeId = typeof body.targetNodeId === 'string' ? body.targetNodeId.trim() : '';
    if (!originNodeId || !targetNodeId) throw new Error('FAIL_CLOSED: originNodeId and targetNodeId are required.');

    // Only the origin is checked against the session tenant. The target is left to
    // evaluateNodeRoute, which refuses any origin/target pair that spans tenants — re-checking it
    // here would duplicate that rule and risk the two drifting apart.
    requireOwnedNode(originNodeId, tenantId);

    return res.json({
      ok: true,
      data: createNodeWorkflow({
        tenantId,
        originNodeId,
        targetNodeId,
        objective: typeof body.objective === 'string' ? body.objective : '',
        requiredCapability: typeof body.requiredCapability === 'string' ? body.requiredCapability : '',
        payload: body.payload,
        requiresApproval: typeof body.requiresApproval === 'boolean' ? body.requiresApproval : undefined,
      }),
    });
  } catch (error) {
    return failWith(res, error);
  }
});
