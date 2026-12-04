import { Router, type Request, type Response } from 'express';
import { submitShowcaseJob, getShowcaseJob, listShowcaseJobs } from '../runtime/showcase-jobs.js';
import { planShowcase, type ShowcaseItem } from '../runtime/product-showcase.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export const showcaseRouter = Router();

/**
 * Items from a request body, keeping only what the caller actually supplied.
 *
 * imagePath and priceText are read but never invented: an item with no
 * photograph renders as a name card, and that difference is the whole point of
 * the tier split.
 */
function itemsFromBody(value: unknown): ShowcaseItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const label = String(item.label ?? '').trim();
      if (!label) return null;
      const out: ShowcaseItem = { label };
      const imagePath = String(item.imagePath ?? '').trim();
      const priceText = String(item.priceText ?? '').trim();
      const blurb = String(item.blurb ?? '').trim();
      const itemId = String(item.itemId ?? '').trim();
      if (imagePath) out.imagePath = imagePath;
      if (priceText) out.priceText = priceText;
      if (blurb) out.blurb = blurb;
      if (itemId) out.itemId = itemId;
      return out;
    })
    .filter((item): item is ShowcaseItem => item !== null);
}

/**
 * Plan a showcase WITHOUT rendering it.
 *
 * Every scene is GPU minutes, and the tier split — how many items have real
 * photographs and how many will be name cards — is the thing an operator most
 * wants to know before spending them, not after.
 */
showcaseRouter.post('/plan', (req: Request, res: Response) => {
  const tenantId = normalizeTenantId(req.body?.tenantId, 'tenantId');
  const items = itemsFromBody(req.body?.items);
  const plan = planShowcase({
    merchantName: String(req.body?.merchantName ?? '').trim(),
    items,
    maxItems: Number(req.body?.maxItems) || undefined,
  });
  return res.json({
    ok: true,
    data: {
      tenantId,
      summary: plan.summary,
      photographic: plan.photographic,
      typographic: plan.typographic,
      toImprove: plan.toImprove,
      scenes: plan.scenes.map((s) => ({ label: s.item.label, tier: s.tier, tierReason: s.tierReason })),
    },
  });
});

/** Start a showcase. Returns immediately; the renders run in the background. */
showcaseRouter.post('/', (req: Request, res: Response) => {
  const tenantId = normalizeTenantId(req.body?.tenantId, 'tenantId');
  const items = itemsFromBody(req.body?.items);
  if (items.length === 0) {
    return res.status(400).json({
      ok: false,
      error: 'items_required',
      message: 'A showcase needs items with labels. Nothing is rendered from an empty list, and an empty showcase would look like a successful one.',
    });
  }
  const job = submitShowcaseJob({
    tenantId,
    merchantName: String(req.body?.merchantName ?? '').trim(),
    items,
    maxItems: Number(req.body?.maxItems) || undefined,
    frames: Number(req.body?.frames) || undefined,
    width: Number(req.body?.width) || undefined,
    height: Number(req.body?.height) || undefined,
  });
  return res.status(202).json({
    ok: true,
    data: {
      job,
      pollPath: `/api/showcase/${job.id}`,
      note: 'Accepted. Each item renders on the GPU and lands on the job as it finishes; poll for progress.',
    },
  });
});

/** Poll one showcase. Items appear here as they land, not only at the end. */
showcaseRouter.get('/:jobId', (req: Request, res: Response) => {
  const job = getShowcaseJob(String(req.params.jobId));
  if (!job) return res.status(404).json({ ok: false, error: 'job_not_found' });
  return res.json({ ok: true, data: { job } });
});

/** All showcases for a tenant, newest first. */
showcaseRouter.get('/', (req: Request, res: Response) => {
  const tenantId = normalizeTenantId(req.query?.tenantId, 'tenantId');
  return res.json({ ok: true, data: { showcases: listShowcaseJobs(tenantId) } });
});
