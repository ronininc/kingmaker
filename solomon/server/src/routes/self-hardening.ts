import { Router, type Request, type Response } from 'express';
import { requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { exportImmuneLedgerForKingmaker } from '../runtime/self-hardening-orchestrator.js';
import { readKingmakerFeed } from '../runtime/kingmaker-alert-broadcast.js';

export const selfHardeningRouter = Router();

// ── The Kingmaker FEED — the one-way broadcast outbox Kingmaker consumes ──────
// Solomon EMITS alerts here (breach-defended, breakage, dangerous-creation escalations) as
// events happen; the isolated Kingmaker plane reads them. Read-only + ROOT-gated. Alerts are
// customer-data-scrubbed at emit time, so this surfaces only logic/breach/trigger data.
selfHardeningRouter.get('/feed', (req: Request, res: Response) => {
  const since = typeof req.query.since === 'string' ? req.query.since : undefined;
  res.json({ ok: true, data: { diode: 'SOLOMON_TO_KINGMAKER_BROADCAST', alerts: readKingmakerFeed(since, 200) } });
});

// ── The Kingmaker monitor DIODE — READ-ONLY, one-way ──────────────────────────
// Kingmaker (the separate, more-privileged plane) PULLS Solomon's immune state to monitor
// for breach activity. There is NO write path here and Solomon holds no reference/credential
// for Kingmaker, so this cannot be used to reach back into Solomon or out to Kingmaker — it
// is a pure read of what I have already hardened against. Mounted ROOT-only.
selfHardeningRouter.get('/immune-ledger', (req: Request, res: Response) => {
  let tenantId: string;
  try {
    tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
  } catch (err) {
    sendTenantAccessDenied(res, err);
    return;
  }
  res.json({ ok: true, data: exportImmuneLedgerForKingmaker(tenantId) });
});
