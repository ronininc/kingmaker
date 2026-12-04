import { Router, type Request, type Response } from 'express';
import { listSessionHistory } from '../storage/session-history.js';
import { listFilesForTenant } from '../storage/file-catalog.js';
import { listGovernedMemory } from '../storage/memory.js';
import { getCrmCoreSnapshot } from '../runtime/crm-core.js';
import { detectKnowledgeConflicts, normalizeKnowledgeSources } from '../runtime/knowledge-engine.js';
import { getConnectivityStatus } from '../runtime/internet-governance.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const projectStateRouter = Router();
export const decisionLineageRouter = Router();

function tenantIdFrom(req: Request): string {
  return requireTenantIdFromRequest(req, { includeQuery: true });
}

function userIdFrom(req: Request): string | undefined {
  const value = req.query.userId ?? req.headers['x-user-id'];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

projectStateRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const userId = userIdFrom(req);
    const sessions = listSessionHistory({ tenantId, userId, limit: 12 });
    const uploads = listFilesForTenant(tenantId, 8);
    const memories = listGovernedMemory({ tenantId, limit: 20 });
    const sources = normalizeKnowledgeSources({ tenantId, limit: 20, includeMemory: true });
    const crm = getCrmCoreSnapshot(tenantId);
    const connectivity = getConnectivityStatus();
    const conflicts = detectKnowledgeConflicts(sources);

    return res.json({
      ok: true,
      data: {
        tenantId,
        generatedFrom: 'GOVERNED_LOCAL_STATE',
        activeProjects: sessions.slice(0, 6).map((session) => ({
          sessionId: session.sessionId,
          title: session.title,
          capabilityClass: session.capabilityClass,
          status: session.status,
          timestamp: session.timestamp,
          auditEventId: session.auditEventId,
        })),
        previousWork: sessions.slice(0, 6).map((session) => ({
          title: session.title,
          responseSummary: session.responseSummary,
          memoryRecordIds: session.memoryRecordIds,
        })),
        likelyNextSteps: sessions.length > 0
          ? [
              'Review the most recent audit-linked decision before changing direction.',
              'Attach or select fresh context if the next decision depends on current facts.',
              'Use governed internet acquisition only when source freshness matters.',
            ]
          : [
              'Start a new governed decision.',
              'Upload source context only if you want it used.',
              'Create the first CRM/customer record if this is merchant deployment work.',
            ],
        unresolvedBlockers: [
          ...conflicts,
          !connectivity.gatewayValidated ? 'Internet gateway is not currently validated.' : null,
          uploads.some((upload) => upload.ingestionStatus === 'FAILED') ? 'At least one recent upload failed extraction.' : null,
          memories.some((memory) => memory.stale) ? 'One or more governed memories are marked stale.' : null,
        ].filter((item): item is string => Boolean(item)),
        recentUploads: uploads.map((upload) => ({
          id: upload.id,
          filename: upload.filename,
          ingestionStatus: upload.ingestionStatus,
          parseNotes: upload.parseNotes,
          uploadedAt: upload.uploadedAt,
        })),
        pendingCrmTasks: crm.activeQueue.slice(0, 10).map((entry) => ({
          customerId: entry.customerId,
          customerName: entry.customerName,
          status: entry.status,
          joinedAt: entry.joinedAt,
        })),
        knowledge: {
          sourceCount: sources.length,
          staleWarnings: sources.map((source) => source.staleWarning).filter(Boolean),
          conflictWarnings: conflicts,
        },
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

decisionLineageRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const userId = userIdFrom(req);
    const sessions = listSessionHistory({ tenantId, userId, limit: 50 })
      .filter((session) => session.capabilityClass === 'BUSINESS_SCALING' || session.capabilityClass === 'ASK_SOLOMON');
    const memories = listGovernedMemory({ tenantId, type: 'decision_memory', limit: 50 });
    const sources = normalizeKnowledgeSources({ tenantId, limit: 50, includeMemory: true });
    const conflicts = detectKnowledgeConflicts(sources);

    return res.json({
      ok: true,
      data: {
        tenantId,
        lineageState: sessions.length > 0 ? 'DECISION_LINEAGE_AVAILABLE' : 'DECISION_LINEAGE_EMPTY',
        priorDecisions: sessions.map((session) => ({
          sessionId: session.sessionId,
          title: session.title,
          prompt: session.prompt,
          responseSummary: session.responseSummary,
          confidence: session.confidence,
          auditEventId: session.auditEventId,
          memoryRecordIds: session.memoryRecordIds,
          timestamp: session.timestamp,
        })),
        decisionMemories: memories.map((memory) => ({
          memoryId: memory.memoryId,
          source: memory.source,
          confidence: memory.confidence,
          stale: memory.stale,
          auditEventId: memory.auditEventId,
          updatedAt: memory.updatedAt,
        })),
        changedAssumptions: conflicts,
        unresolvedRisks: [
          ...conflicts,
          memories.some((memory) => memory.stale) ? 'Decision memory contains stale records that must be reviewed before reuse.' : null,
        ].filter((item): item is string => Boolean(item)),
        disclosure: 'Decision lineage is reconstructed from governed sessions and memory. Missing outcomes are reported as gaps, not inferred.',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
