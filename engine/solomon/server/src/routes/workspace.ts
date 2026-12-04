import { Router, type Request, type Response } from 'express';
import type { PromptSurfaceOrigin, WorkspaceCapabilitySummary, WorkspaceStatus } from '../../../contracts/types.js';
import { appendLedger } from '../storage/ledger.js';
import { getRuntimeEditionProfile, listCoreSubsystems } from '../runtime/edition-profile.js';
import { listInstalledNodes } from '../runtime/node-packs.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { evaluateMetaPolicy } from '../runtime/control-plane/meta-policy.js';
import { evaluateCapabilityPermission, resolveAuthorityModeForRole } from '../runtime/control-plane/permission-matrix.js';
import { publishSystemEvent } from '../runtime/control-plane/event-bus.js';
import { transitionDeterministicState } from '../runtime/control-plane/state-machine.js';
import {
  CAPABILITY_TAXONOMY,
  detectMissingResources,
  type SolomonCapabilityId,
} from '../runtime/capability-taxonomy.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { normalizeTenantId, requireBoundTenantIdFromRequest, requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';

export const workspaceRouter = Router();

function resolveSession(res: Response) {
  try {
    return getAuthenticatedSession(res);
  } catch {
    return null;
  }
}

function buildCoreCapabilities(tenantId: string, userId: string, role: WorkspaceStatus['role']): WorkspaceCapabilitySummary[] {
  const coreSubsystems = listCoreSubsystems();
  const advancedCore = coreSubsystems.filter((subsystem) =>
    subsystem.subsystemId === 'fabrication' || subsystem.subsystemId === 'code_generation',
  );

  return advancedCore.map((subsystem) => {
    const capabilityKey = subsystem.subsystemId === 'fabrication' ? 'workspace.launch.fabrication' : 'workspace.launch.codegen';
    const permission = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey,
      role,
      authorityMode: resolveAuthorityModeForRole(role),
    });
    const capabilityClass: SolomonCapabilityId = subsystem.subsystemId === 'fabrication'
      ? 'FABRICATION_CORE'
      : 'CODE_GENERATION_CORE';
    const missing = detectMissingResources({ query: subsystem.summaryPlain, surfaceOrigin: 'advanced_workspace' }, {});
    return {
      capabilityId: subsystem.subsystemId,
      displayName: subsystem.subsystemId === 'fabrication' ? 'Fabrication' : 'Code Generation',
      category: 'core',
      status: permission.outcome === 'ALLOWED' ? 'CORE' : 'BLOCKED',
      reasonPlain: permission.outcome === 'ALLOWED'
        ? subsystem.summaryPlain
        : `${subsystem.summaryPlain} Permission decision: ${permission.reasonCode}.`,
      launchTarget: subsystem.subsystemId === 'fabrication' ? 'fabrication' : 'codegen',
      available: permission.outcome === 'ALLOWED',
      coreSubsystemId: subsystem.subsystemId,
      capabilityClass,
      operatorDepth: capabilityClass === 'FABRICATION_CORE' ? 'HIGH_RISK_GOVERNED' : 'TECHNICAL_BUILDER',
      riskTier: CAPABILITY_TAXONOMY[capabilityClass].riskLevel,
      missingInputs: missing.requiredFiles.length > 0 ? missing.requiredFiles : [],
      missingResources: [
        ...missing.missingMachinery,
        ...missing.missingMaterials,
        ...missing.missingApprovals,
        ...missing.missingValidationEvidence,
      ],
      executionState: permission.outcome === 'ALLOWED' ? 'PLANNING' : 'BLOCKED',
      nextSafeStep: permission.outcome === 'ALLOWED'
        ? 'Open the governed workspace and keep execution behind approval gates.'
        : 'Resolve the permission decision before launching this workspace.',
    };
  });
}

function buildInstalledNodeCapabilities(tenantId: string, userId: string, role: WorkspaceStatus['role']): WorkspaceCapabilitySummary[] {
  return listInstalledNodes().map((node) => {
    const permission = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey: `workspace.launch.node:${node.nodeId}`,
      role,
      authorityMode: resolveAuthorityModeForRole(role),
    });
    const capabilityClass: SolomonCapabilityId = node.capabilities.some((capability) => /fabricat|machine|robot|cnc/i.test(capability))
      ? 'FABRICATION_CORE'
      : node.capabilities.some((capability) => /code|repo|build/i.test(capability))
        ? 'CODE_GENERATION_CORE'
        : 'ENGINEERING_ORCHESTRATION';
    return {
      capabilityId: node.nodeId,
      displayName: node.displayName,
      category: 'node',
      status: node.enabled && permission.outcome === 'ALLOWED' ? 'INSTALLED' : 'BLOCKED',
      reasonPlain: node.enabled && permission.outcome === 'ALLOWED'
        ? `${node.displayName} is installed and governed through the core node runtime.`
        : `${node.displayName} is installed but currently blocked by ${permission.reasonCode}.`,
      launchTarget: 'node',
      available: node.enabled && permission.outcome === 'ALLOWED',
      nodeId: node.nodeId,
      capabilities: node.capabilities,
      executionKind: node.executionKind,
      capabilityClass,
      operatorDepth: capabilityClass === 'FABRICATION_CORE' ? 'HIGH_RISK_GOVERNED' : 'TECHNICAL_BUILDER',
      riskTier: CAPABILITY_TAXONOMY[capabilityClass].riskLevel,
      missingInputs: [],
      missingResources: permission.outcome === 'ALLOWED' ? [] : ['governance permission'],
      executionState: node.enabled && permission.outcome === 'ALLOWED' ? 'PLANNING' : 'BLOCKED',
      nextSafeStep: node.enabled && permission.outcome === 'ALLOWED'
        ? 'Launch only through the governed node runtime.'
        : `Resolve ${permission.reasonCode} before launching this node.`,
    };
  });
}

workspaceRouter.get('/status', (req: Request, res: Response) => {
  try {
    const session = resolveSession(res);
    const tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeQuery: true,
      guestTenantId: LOCAL_PRIMARY_TENANT,
    });
    const userId = session?.account.id ?? 'guest-customer';
    const payload: WorkspaceStatus = {
      runtimeEdition: getRuntimeEditionProfile().editionId,
      authenticated: Boolean(session),
      role: session?.account.role ?? null,
      runtimeSurface: resolveRuntimeSurface(),
      coreCapabilities: buildCoreCapabilities(tenantId, userId, session?.account.role ?? null),
      installedNodeCapabilities: buildInstalledNodeCapabilities(tenantId, userId, session?.account.role ?? null),
    };
    return res.json({ ok: true, data: payload });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

workspaceRouter.post('/event', async (req: Request, res: Response) => {
  try {
    const session = resolveSession(res);
    const body = (req.body ?? {}) as {
      tenantId?: string;
      userId?: string;
      eventType?: 'OPEN' | 'CLOSE' | 'LAUNCH';
      capabilityId?: string;
      surfaceOrigin?: PromptSurfaceOrigin;
    };
    const tenantId = typeof body.tenantId === 'string' && body.tenantId.trim().length > 0
      ? normalizeTenantId(body.tenantId)
      : session?.account.defaultTenantId
        ? normalizeTenantId(session.account.defaultTenantId)
        : requireTenantIdFromRequest(req, { includeBody: true });
    // An authenticated caller cannot nominate a different subject for policy,
    // permission, state-transition, or audit decisions.
    const userId = session?.account.id
      ?? (typeof body.userId === 'string' && body.userId.trim().length > 0
        ? body.userId.trim()
        : 'guest-customer');
    const eventType = body.eventType === 'CLOSE' || body.eventType === 'LAUNCH' ? body.eventType : 'OPEN';
    const role = session?.account.role ?? null;
    const capabilityKey =
      eventType === 'OPEN' ? 'workspace.open'
      : eventType === 'CLOSE' ? 'workspace.close'
      : body.capabilityId === 'fabrication' ? 'workspace.launch.fabrication'
      : body.capabilityId === 'code_generation' ? 'workspace.launch.codegen'
      : `workspace.launch.node:${body.capabilityId ?? 'unknown'}`;
    const policy = evaluateMetaPolicy({
      tenantId,
      userId,
      subjectType: 'workspace',
      subjectId: body.capabilityId ?? 'advanced_workspace',
      policyDomain: 'workspace_navigation',
      input: {
        eventType,
        capabilityId: body.capabilityId ?? null,
      },
    });
    const permission = evaluateCapabilityPermission({
      tenantId,
      userId,
      capabilityKey,
      role,
      authorityMode: resolveAuthorityModeForRole(role),
    });
    if (policy.outcome === 'BLOCKED' || permission.outcome === 'BLOCKED') {
      return res.status(403).json({
        ok: false,
        error: 'WORKSPACE_ACTION_BLOCKED',
        message: policy.outcome === 'BLOCKED' ? policy.detailPlain : `Workspace action blocked by ${permission.reasonCode}.`,
      });
    }
    const event = await publishSystemEvent({
      tenantId,
      userId,
      eventType: `workspace.${eventType.toLowerCase()}`,
      payload: {
        capabilityId: body.capabilityId ?? null,
        surfaceOrigin: body.surfaceOrigin ?? 'advanced_workspace',
      },
      idempotencyKey: `workspace:${tenantId}:${userId}:${eventType}:${body.capabilityId ?? 'none'}:${Date.now()}`,
    });
    const transitionBase = {
      tenantId,
      actorId: userId,
      authorityMode: resolveAuthorityModeForRole(role),
      stateMachine: 'workspace',
      entityType: 'advanced_workspace',
      entityId: body.capabilityId ?? 'advanced_workspace',
      eventId: event.event.id,
      policyDecisionId: policy.id,
      permissionDecisionId: permission.id,
    } as const;
    // Navigation events may be the first observation of this entity. Materialize
    // the deterministic prerequisites instead of claiming a stale prior state.
    if (eventType === 'OPEN' || eventType === 'LAUNCH') {
      transitionDeterministicState({
        ...transitionBase,
        nextState: 'REQUESTED',
        reason: 'Workspace access requested.',
      });
    }
    const openTransition = eventType === 'OPEN' || eventType === 'LAUNCH'
      ? transitionDeterministicState({
          ...transitionBase,
          nextState: 'OPEN',
          reason: 'Workspace opened.',
        })
      : null;
    const stateTransition = eventType === 'OPEN'
      ? openTransition!
      : transitionDeterministicState({
          ...transitionBase,
          nextState: eventType === 'CLOSE' ? 'CLOSED' : 'LAUNCHED',
          reason: `Workspace ${eventType.toLowerCase()} event recorded.`,
        });
    const auditHash = appendLedger({
      tenantId,
      userId,
      requestPayload: {
        action: 'advanced_workspace.event',
        eventType,
        capabilityId: body.capabilityId ?? null,
        surfaceOrigin: body.surfaceOrigin ?? 'advanced_workspace',
      },
      responsePayload: {
        recorded: true,
        runtimeSurface: resolveRuntimeSurface(),
      },
      recordType: 'ACTION',
    }).hash;
    return res.json({
      ok: true,
      data: {
        auditHash,
        eventType,
        policyDecisionId: policy.id,
        permissionDecisionId: permission.id,
        eventId: event.event.id,
        stateTransitionId: stateTransition.id,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
