import { Router } from 'express';
import { deleteKnowledgeSource, engineKnowledgeStatus, ensureSovereignKnowledgeCoreStores, searchKnowledge, SOVEREIGN_KNOWLEDGE_TOPOLOGY, syncKnowledgeVault, KNOWLEDGE_ENGINE_IDS, type KnowledgeEngineId } from '../runtime/sovereign-knowledge-base.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { getOpenAlephConfig, ingestOpenAlephFile } from '../runtime/openaleph-runtime.js';
import { skillLibraryStatus, skillsForEngine, syncSkillLibrary } from '../runtime/skill-library.js';

export const sovereignKnowledgeRouter = Router();

sovereignKnowledgeRouter.get('/status', async (req, res) => {
  try {
    const stores = await ensureSovereignKnowledgeCoreStores();
    const openAleph = getOpenAlephConfig();
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery:true, guestTenantId:'primary' });
    const engineShards = await engineKnowledgeStatus(tenantId);
    res.json({
      ok: true,
      data: {
        ready: true,
        sourceVault: process.env.SOLOMON_CORPUS_DIR ?? `${process.env.SOLOMON_DATA_DIR ?? 'data'}/knowledge/sources`,
        lancePath: stores.lancePath,
        duckdbPath: stores.duckdbPath,
        topology: SOVEREIGN_KNOWLEDGE_TOPOLOGY,
        openAlephIngestion: { configured: Boolean(openAleph.apiKey && openAleph.collectionId), collectionId: openAleph.collectionId ?? null },
        engineShards,
        machineLearningReady: engineShards.every((shard) => shard.ready),
      },
    });
  } catch (error) {
    res.status(503).json({ ok: false, error: error instanceof Error ? error.message : 'SOVEREIGN_KNOWLEDGE_UNAVAILABLE' });
  }
});

sovereignKnowledgeRouter.post('/sync', async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: 'primary' });
    const sourceVault = process.env.SOLOMON_CORPUS_DIR ?? `${process.env.SOLOMON_DATA_DIR ?? 'data'}/knowledge/sources`;
    const openAleph = getOpenAlephConfig();
    const data = await syncKnowledgeVault({ tenantId, sourceVault, openAlephIngest: openAleph.apiKey && openAleph.collectionId ? (receipt) => ingestOpenAlephFile(receipt.absolutePath, openAleph) : undefined });
    res.json({ ok: true, data });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'KNOWLEDGE_SYNC_FAILED' });
  }
});

// The operator's skill library in the engine shards (runtime/skill-library.ts). The owner's tenant only: these are the
// machine owner's own skill files, never a guest's or another tenant's to read or re-index.
const skillLibraryTenant = (req: import('express').Request, res: import('express').Response): string | null => {
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  if (tenantId !== 'primary') { res.status(403).json({ ok: false, error: 'SKILL_LIBRARY_OWNER_ONLY' }); return null; }
  return tenantId;
};

/** What each engine holds; with ?engine=blender&q=… it previews the skills that engine would be handed for that task. */
sovereignKnowledgeRouter.get('/skills', async (req, res) => {
  try {
    const tenantId = skillLibraryTenant(req, res); if (!tenantId) return;
    const status = await skillLibraryStatus();
    const engine = String(req.query.engine ?? '');
    const q = String(req.query.q ?? '').trim();
    const preview = engine && q && (KNOWLEDGE_ENGINE_IDS as readonly string[]).includes(engine)
      ? (await skillsForEngine({ tenantId, engineId: engine as KnowledgeEngineId, task: q, limit: 3, maxChars: 600 })).map((s) => ({ id: s.id, name: s.name, description: s.description, excerpt: s.instructions.slice(0, 600) }))
      : undefined;
    res.json({ ok: true, data: { ...status, ...(preview ? { preview } : {}) } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'SKILL_LIBRARY_STATUS_FAILED' });
  }
});

/** Re-index now (only changed skills are re-embedded). */
sovereignKnowledgeRouter.post('/skills/sync', async (req, res) => {
  try {
    const tenantId = skillLibraryTenant(req, res); if (!tenantId) return;
    res.json({ ok: true, data: await syncSkillLibrary({ tenantId }) });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'SKILL_LIBRARY_SYNC_FAILED' });
  }
});

sovereignKnowledgeRouter.get('/search', async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    const data = await searchKnowledge({ tenantId, query: String(req.query.q ?? ''), limit: Number(req.query.limit ?? 8) });
    res.json({ ok: true, data });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'KNOWLEDGE_SEARCH_FAILED' });
  }
});

sovereignKnowledgeRouter.delete('/sources/:sourceId', async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    await deleteKnowledgeSource(tenantId, req.params.sourceId);
    res.json({ ok: true, data: { deleted: true, sourceId: req.params.sourceId } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'KNOWLEDGE_DELETE_FAILED' });
  }
});
