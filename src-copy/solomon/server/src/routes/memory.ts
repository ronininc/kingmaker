import { Router, type Request, type Response } from 'express';
import {
  listGovernedMemory,
  markMemoryStale,
  recordGovernedMemory,
  type GovernedMemoryType,
} from '../storage/memory.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import {
  indexMemoryForSemanticRecall,
  retrieveRelevantMemoriesSemantic,
} from '../runtime/semantic-memory-recall.js';

export const memoryRouter = Router();

const MEMORY_TYPES = new Set<GovernedMemoryType>([
  'user_memory',
  'business_memory',
  'project_memory',
  'session_memory',
  'uploaded_context_memory',
  'source_memory',
  'codegen_memory',
  'fabrication_memory',
  'decision_memory',
  'outcome_memory',
]);

function normalizeMemoryType(value: unknown): GovernedMemoryType {
  const candidate = String(value || 'session_memory') as GovernedMemoryType;
  return MEMORY_TYPES.has(candidate) ? candidate : 'session_memory';
}

memoryRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const type = typeof req.query.type === 'string' && MEMORY_TYPES.has(req.query.type as GovernedMemoryType)
      ? req.query.type as GovernedMemoryType
      : undefined;
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;

    res.json({
      ok: true,
      memory: listGovernedMemory({ tenantId, type, projectId, limit }),
      disclosure: 'Memory is retrieved from governed local storage and includes audit linkage. No missing memory is invented.',
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

memoryRouter.get('/retrieve', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;

    res.json({
      ok: true,
      results: await retrieveRelevantMemoriesSemantic({ tenantId, query, projectId, limit }),
      disclosure: 'Memory retrieval ranks locally embedded semantic matches first, falling back to deterministic lexical term overlap. Stale or conflicting records are disclosed instead of silently overriding newer evidence.',
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

memoryRouter.get('/search', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;

    res.json({
      ok: true,
      results: await retrieveRelevantMemoriesSemantic({ tenantId, query, projectId, limit }),
      disclosure: 'Memory search ranks locally embedded semantic matches first, falling back to local governed lexical matching. It reports stale or conflicting records rather than inventing continuity.',
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

memoryRouter.post('/', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const userId = typeof body.userId === 'string' ? body.userId : 'memory-operator';
    const content = body.content && typeof body.content === 'object' && !Array.isArray(body.content)
      ? body.content as Record<string, unknown>
      : { text: String(body.content ?? '') };

    const memory = recordGovernedMemory({
      tenantId,
      userId,
      projectId: typeof body.projectId === 'string' ? body.projectId : 'default',
      type: normalizeMemoryType(body.type),
      content,
      source: typeof body.source === 'string' ? body.source : 'manual_memory_entry',
      confidence: typeof body.confidence === 'number' ? body.confidence : 0.6,
      provenance: 'LOCAL_GOVERNED_STORAGE',
      tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    });

    // Best-effort: the memory record above is already durably persisted, so a
    // semantic-indexing hiccup (e.g. local embedding endpoint unavailable) must
    // not fail this write. Semantic recall degrades to the lexical fallback.
    await indexMemoryForSemanticRecall(memory, userId);

    res.json({ ok: true, memory });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

memoryRouter.post('/stale', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const memory = markMemoryStale({
      tenantId: requireTenantIdFromRequest(req, { includeBody: true }),
      userId: typeof body.userId === 'string' ? body.userId : 'memory-operator',
      memoryId: String(body.memoryId || ''),
      reason: typeof body.reason === 'string' ? body.reason : 'Marked stale by governed memory endpoint.',
    });
    res.json({
      ok: Boolean(memory),
      memory,
      disclosure: 'Marking memory stale creates a ledger-linked update; stale memory remains visible and cannot silently override newer proof.',
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
