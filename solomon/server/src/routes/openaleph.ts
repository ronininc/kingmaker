import { Router } from 'express';
import { inspectOpenAleph, searchOpenAleph } from '../runtime/openaleph-runtime.js';

export const openAlephRouter = Router();

openAlephRouter.get('/status', async (_req, res) => {
  const status = await inspectOpenAleph();
  res.status(status.healthy ? 200 : 503).json({ ok: status.healthy, data: status });
});

openAlephRouter.get('/search', async (req, res) => {
  try {
    const data = await searchOpenAleph(String(req.query.q ?? ''));
    res.json({ ok: true, data });
  } catch (error) {
    res.status(502).json({ ok: false, error: error instanceof Error ? error.message : 'OPENALEPH_SEARCH_FAILED' });
  }
});
