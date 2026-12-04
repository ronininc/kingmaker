// MAINTENANCE ROUTE — the monthly pass, and the trash can in Settings.
//
// The purge endpoints are the only destructive pair in this file, and they are
// split deliberately: /confirm is a READ that shows what is in the bin and issues
// a challenge, /purge is the act. Showing the trash is safe from anywhere —
// asking "what's in the trash" out loud should get an answer. Only emptying it
// is gated.

import { Router, type Request, type Response } from 'express';
import { runMonthlyMaintenance, maintenanceDue } from '../runtime/monthly-maintenance.js';
import { listRetired, requestPurge, confirmPurge, type PurgeOrigin } from '../runtime/retired-purge-gate.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const maintenanceRouter = Router();

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** What is in the trash. A read, safe from any surface including voice. */
maintenanceRouter.get('/retired', (_req: Request, res: Response) => {
  const files = listRetired();
  return res.json({ ok: true, data: { files, count: files.length } });
});

/**
 * Issue a purge challenge.
 *
 * Not itself destructive — it returns the file list and a phrase to type back.
 * Kept as a POST because it mints single-use state, not because it changes
 * anything the operator can see.
 */
maintenanceRouter.post('/retired/confirm', (_req: Request, res: Response) => {
  const challenge = requestPurge();
  return res.json({ ok: true, data: challenge, ...challenge });
});

/**
 * Empty the trash. The one irreversible action here.
 *
 * The origin is taken from the BODY and refused unless it is SETTINGS_UI. That
 * is a declaration, not a proof — the server cannot see a mouse — so the real
 * boundary is that the voice path must never construct this call. Stated plainly
 * so it is not mistaken for something the server enforces on its own.
 */
maintenanceRouter.post('/retired/purge', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = confirmPurge({
    challengeId: text(body.challengeId),
    typedPhrase: text(body.typedPhrase),
    origin: (text(body.origin) || 'API') as PurgeOrigin,
  });
  return res.json({ ok: true, data: result, ...result });
});

/** Run the monthly pass. Dry unless the caller asks to apply. */
maintenanceRouter.post('/run', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const report = await runMonthlyMaintenance({
      tenantId: requireTenantIdFromRequest(req, { includeBody: true }),
      apply: body.apply === true,
      broadcast: body.broadcast !== false,
    });
    return res.json({ ok: true, data: report });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error instanceof Error ? error.message : 'maintenance failed' });
  }
});

/** Is the pass due? Asked at startup — a month missed while off must still run. */
maintenanceRouter.get('/due', (req: Request, res: Response) => {
  const lastRanAt = text(req.query.lastRanAt) || null;
  return res.json({ ok: true, data: { due: maintenanceDue(lastRanAt), lastRanAt } });
});
