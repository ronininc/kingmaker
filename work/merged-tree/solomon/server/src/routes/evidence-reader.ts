// GET /api/evidence/article — the evidence READER's one read: the full article behind a source the
// caller's OWN turn cited (runtime/evidence-source-reader.ts). Tenant-bound to the session (a guest is the
// local 'primary' tenant; a mismatched tenant header is refused), and it serves only cited sources, so it
// is never a general fetch proxy. The page is read through the governed egress lane (Online Mode gated,
// DNS-pinned, redirect-checked) only when grounding did not already hold it.
import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { readCitedArticle, type ReadCitedArticleDeps } from '../runtime/evidence-source-reader.js';

export function createEvidenceReaderRouter(deps: ReadCitedArticleDeps = {}): Router {
  const router = Router();
  router.get('/article', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    let tenantId: string;
    try {
      tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
    } catch (error) {
      if (sendTenantAccessDenied(res, error)) return;
      return res.status(400).json({ ok: false, error: 'TENANT_REQUIRED' });
    }
    const url = typeof req.query.url === 'string' ? req.query.url.slice(0, 4096) : undefined;
    const proofId = typeof req.query.proofId === 'string' ? req.query.proofId.slice(0, 200) : undefined;
    if (!url && !proofId) return res.status(400).json({ ok: false, error: 'SOURCE_REQUIRED', message: 'Name the cited source (url or proofId).' });
    try {
      const out = await readCitedArticle(tenantId, { url, proofId }, deps);
      if (!out.ok) return res.status(out.status).json({ ok: false, error: out.code, message: out.message });
      return res.json({ ok: true, data: out.article });
    } catch (error) {
      return res.status(500).json({ ok: false, error: 'ARTICLE_READ_FAILED', message: error instanceof Error ? error.message.slice(0, 160) : 'read failed' });
    }
  });
  return router;
}

export const evidenceReaderRouter = createEvidenceReaderRouter();
