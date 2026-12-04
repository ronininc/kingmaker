import { Router, type Request, type Response } from 'express';
import {
  getKnowledgeEntity,
  normalizeKnowledgeSources,
  recordKnowledgeForFileId,
  searchKnowledge,
} from '../runtime/knowledge-engine.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const knowledgeRouter = Router();

function tenantIdFrom(req: Request): string {
  return requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
}

function safeLimit(value: unknown, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(Math.floor(parsed), 100));
}

knowledgeRouter.get('/status', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const sources = normalizeKnowledgeSources({ tenantId, limit: 25, includeMemory: true });
    return res.json({
      ok: true,
      data: {
        tenantId,
        status: 'KNOWLEDGE_NORMALIZATION_READY',
        uploadSources: sources.filter((source) => source.sourceKind === 'UPLOAD').length,
        internetSources: sources.filter((source) => source.sourceKind === 'INTERNET').length,
        memorySources: sources.filter((source) => source.sourceKind === 'MEMORY').length,
        truth: {
          ocr: 'SCAFFOLDED_ONLY',
          cadReadiness: 'NOT_CAD',
          cloudVectorDependency: false,
        },
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});

knowledgeRouter.get('/search', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    const limit = safeLimit(req.query.limit, 10);
    return res.json({
      ok: true,
      data: searchKnowledge({ tenantId, query, limit }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});

knowledgeRouter.get('/entity', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const entity = typeof req.query.entity === 'string' ? req.query.entity : '';
    if (!entity.trim()) {
      return res.status(400).json({ ok: false, error: 'ENTITY_REQUIRED', message: 'entity query parameter is required' });
    }
    const limit = safeLimit(req.query.limit, 10);
    return res.json({
      ok: true,
      data: getKnowledgeEntity({ tenantId, entity, limit }),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});

knowledgeRouter.get('/sources', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const limit = safeLimit(req.query.limit, 25);
    return res.json({
      ok: true,
      data: {
        tenantId,
        sources: normalizeKnowledgeSources({ tenantId, limit, includeMemory: true }),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});

knowledgeRouter.post('/normalize-upload', (req: Request, res: Response) => {
  try {
    const tenantId = tenantIdFrom(req);
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    if (!fileId) {
      return res.status(400).json({ ok: false, error: 'FILE_ID_REQUIRED', message: 'fileId is required' });
    }
    const memory = recordKnowledgeForFileId({ tenantId, fileId });
    if (!memory) {
      return res.status(404).json({
        ok: false,
        error: 'KNOWLEDGE_NORMALIZATION_BLOCKED',
        message: 'File was not found for this tenant or is not usable for governed knowledge normalization.',
      });
    }
    return res.json({
      ok: true,
      data: {
        memoryId: memory.memoryId,
        auditEventId: memory.auditEventId,
        source: memory.source,
        confidence: memory.confidence,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});
