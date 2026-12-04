import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { buildNotification, createProductionJob } from '../runtime/production-jobs.js';
import { saveQueuedProductionJob, runSavedProductionJob, resumeSavedProductionJob, cancelSavedProductionJob, getSavedProductionJob, listSavedProductionJobs, reconcileSavedProductionJob, getSavedProductionHistory, getSavedProductionRepair, listProductionNotifications, acknowledgeProductionNotification } from '../runtime/production-job-store.js';
import { getProductionConfirmationHistory } from '../runtime/pending-production.js';
import { restoreProductionToConsole } from '../runtime/production-console-restore.js';
import { productionExecutors } from '../runtime/production-engine-executors.js';
import { withSelfRepair, type RepairLedger } from '../runtime/engine-self-repair.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { logger } from '../utils/logging.js';

export const productionsRouter = Router();
// Match the local-first CodeGen boundary: a caller cannot select another
// account's saved production merely by supplying its tenant id.
productionsRouter.use((req, res, next) => {
  try {
    res.locals.productionTenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody: true, includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT,
    });
    next();
  } catch (error) { if (!sendTenantAccessDenied(res, error)) next(error); }
});

// Accepted intent and stage results survive restart; HTTP only waits for acceptance.

function historyPage(req: Request, res: Response): { after: number; limit: number } | undefined {
  const after = req.query.after === undefined ? 0 : Number(req.query.after);
  const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    res.status(400).json({ ok: false, error: 'invalid_page' }); return;
  }
  return { after, limit };
}

/** Local durable inbox. Reading does not acknowledge or start work. */
productionsRouter.get('/notifications', (req, res) => {
  const page = historyPage(req, res); if (!page) return;
  const notices = listProductionNotifications(res.locals.productionTenantId, page.after, page.limit);
  return res.json({ ok: true, data: { notices, nextAfter: notices.at(-1)?.sequence ?? page.after } });
});
productionsRouter.post('/notifications/:noticeId/ack', (req, res) => {
  const found = acknowledgeProductionNotification(res.locals.productionTenantId, String(req.params.noticeId));
  return res.status(found ? 200 : 404).json({ ok: found, ...(found ? {} : { error: 'notification_not_found' }) });
});
productionsRouter.get('/confirmations', (req, res) => {
  const page = historyPage(req, res); if (!page) return;
  const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId.trim() : '';
  if (!conversationId || conversationId.length > 200) return res.status(400).json({ ok: false, error: 'valid_conversation_required' });
  const events = getProductionConfirmationHistory(res.locals.productionTenantId, conversationId, page.after, page.limit);
  return res.json({ ok: true, data: { events, nextAfter: events.at(-1)?.sequence ?? page.after, reusableAuthority: false } });
});
productionsRouter.get('/:jobId/history', (req, res) => {
  const page = historyPage(req, res); if (!page) return;
  const events = getSavedProductionHistory(res.locals.productionTenantId, String(req.params.jobId), page.after, page.limit);
  if (!events) return res.status(404).json({ ok: false, error: 'job_not_found' });
  return res.json({ ok: true, data: { events, nextAfter: events.at(-1)?.sequence ?? page.after } });
});

/**
 * Wrap every engine in the self-repair loop. This changes what Solomon TRIES,
 * never what it CLAIMS: a stage that never succeeds still settles FAILED, so a
 * production with a broken stage can never read as ready.
 */
export function selfRepairingExecutors(
  ledger: RepairLedger,
  // Injectable so this exact function can be exercised in a test without
  // invoking the real engines (CodeGen loads a model; that must never happen
  // inside a test on this machine).
  base: typeof productionExecutors = productionExecutors,
): typeof productionExecutors {
  const wrapped = {} as typeof productionExecutors;
  for (const [engine, executor] of Object.entries(base) as Array<[keyof typeof productionExecutors, typeof productionExecutors[keyof typeof productionExecutors]]>) {
    wrapped[engine] = withSelfRepair(executor, ledger) as typeof executor;
  }
  return wrapped;
}

/** Submit a production. Returns immediately with the queued job. */
productionsRouter.post('/', (req: Request, res: Response) => {
  const request = String(req.body?.request ?? '').trim();
  if (!request) return res.status(400).json({ ok: false, error: 'request_required' });
  const tenantId: string = res.locals.productionTenantId;
  const job = createProductionJob({ id: `prod_${randomUUID()}`, request, tenantId, createdAt: new Date().toISOString() });
  saveQueuedProductionJob(job, { source: 'http-production' });

  // Detached on purpose: the engines own the wall clock, not the HTTP client.
  void runSavedProductionJob(tenantId, job.id, productionExecutors, undefined, undefined, { repairPolicy: {}, yieldToInteractive: true })
    .then((settled) => {
      const note = buildNotification(settled);
      const repair = getSavedProductionRepair(tenantId, job.id);
      // The completion inbox entry was committed with the terminal checkpoint.
      // Logging is supplementary; it is not a delivery acknowledgement.
      logger.info('productions', note.headline, { jobId: settled.id, status: settled.status, produced: note.produced });
      // Escalations are logged at WARN so they stand out from routine completions
      // for an operator scanning the day's output.
      if (repair && !repair.clean) {
        logger.warn('productions', repair.headline, { jobId: settled.id, escalations: repair.escalations, detail: repair.detail });
      } else if (repair && repair.repaired.length > 0) {
        logger.info('productions', repair.headline, { jobId: settled.id, repaired: repair.repaired });
      }
    })
    .catch((error) => {
      logger.error('productions', 'Production run threw', { jobId: job.id, reason: error instanceof Error ? error.message : 'unknown' });
    });

  return res.status(202).json({
    ok: true,
    data: {
      job,
      accepted: true,
      pollPath: `/api/productions/${job.id}?tenantId=${encodeURIComponent(tenantId)}`,
      note: 'Accepted. This production runs in the background for as long as it needs; poll for completion.',
    },
  });
});

/** Poll one production. Carries the honest notification once it has settled. */
productionsRouter.get('/:jobId/recovery', async (req: Request, res: Response, next) => {
  try {
    const tenantId: string = res.locals.productionTenantId;
    const recovery = await reconcileSavedProductionJob(tenantId, String(req.params.jobId));
    if (!recovery) return res.status(404).json({ ok: false, error: 'job_not_found' });
    return res.json({ ok: true, data: recovery });
  } catch (error) { next(error); }
});

/**
 * Continue an interrupted production's UNSTARTED stages. Reconciles from receipts
 * first: verified stages are kept and never re-run, a stage whose effect is
 * unconfirmed blocks resume (409) for manual reconciliation, and only never-started
 * stages run. Runs in the background like submit; it does not steal a live owner.
 */
productionsRouter.post('/:jobId/resume', async (req: Request, res: Response, next) => {
  try {
    const tenantId: string = res.locals.productionTenantId;
    const jobId = String(req.params.jobId);
    const recovery = await reconcileSavedProductionJob(tenantId, jobId);
    if (!recovery) return res.status(404).json({ ok: false, error: 'job_not_found' });
    if (recovery.uncertainStageIds.length) {
      return res.status(409).json({ ok: false, error: 'resume_blocked_uncertain_effect',
        reason: 'A stage started without a confirmed result; reconcile it by hand before resuming. No engine was restarted.',
        data: { uncertainStageIds: recovery.uncertainStageIds, recovery } });
    }
    if (!recovery.resumableStageIds.length) {
      return res.json({ ok: true, data: { resumedStages: [], recovery, note: 'No unstarted stages remain to resume.' } });
    }
    // Detached on purpose: the engines own the wall clock, not the HTTP client.
    void resumeSavedProductionJob(tenantId, jobId, productionExecutors, undefined, undefined, { repairPolicy: {}, yieldToInteractive: true })
      .then((result) => {
        if (!result || result.blocked) { if (result?.blocked) logger.warn('productions', 'Resume blocked', { jobId, reason: result.blocked.reason }); return; }
        const note = buildNotification(result.job);
        logger.info('productions', `Resumed — ${note.headline}`, { jobId, status: result.job.status, resumed: result.resumedStages });
      })
      .catch((error) => logger.error('productions', 'Production resume threw', { jobId, reason: error instanceof Error ? error.message : 'unknown' }));
    return res.status(202).json({ ok: true, data: {
      accepted: true, resumableStages: recovery.resumableStageIds,
      pollPath: `/api/productions/${jobId}?tenantId=${encodeURIComponent(tenantId)}`,
      note: 'Resuming unstarted stages in the background; poll for completion.' } });
  } catch (error) { next(error); }
});

/**
 * Cancel a production. Durable + idempotent: records operator intent, aborts an
 * in-process run (a BOUNDED stop — the signal reaches each executor, which stops its
 * child), and settles a not-yet-started job CANCELLED at once. A stage that already
 * completed keeps its artifact; nothing reads as done. A production owned by another
 * runtime honours the durable request when it reconciles, never by a stolen claim.
 */
productionsRouter.post('/:jobId/cancel', (req: Request, res: Response) => {
  const tenantId: string = res.locals.productionTenantId;
  const jobId = String(req.params.jobId);
  const outcome = cancelSavedProductionJob(tenantId, jobId);
  if (!outcome.found) return res.status(404).json({ ok: false, error: 'job_not_found' });
  return res.json({ ok: true, data: {
    accepted: true, status: outcome.status, job: outcome.job,
    note: outcome.status === 'CANCELLED'
      ? 'Cancelled. Completed stages are retained; nothing further will run.'
      : 'Cancellation requested. A running stage stops at its next boundary; poll for the settled status.',
    pollPath: `/api/productions/${jobId}?tenantId=${encodeURIComponent(tenantId)}`,
  } });
});

/** Reopen saved output in the existing console; this cannot execute an engine. */
productionsRouter.post('/:jobId/restore', async (req: Request, res: Response, next) => {
  try {
    const tenantId: string = res.locals.productionTenantId;
    if (tenantId !== LOCAL_PRIMARY_TENANT) return res.status(409).json({ ok: false, error: 'console_restore_requires_local_primary', reason: 'The existing evidence wall does not yet isolate multiple tenant accounts.' });
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!sessionId || sessionId.length > 200) return res.status(400).json({ ok: false, error: 'valid_session_required' });
    const recovery = await reconcileSavedProductionJob(tenantId, String(req.params.jobId));
    if (!recovery) return res.status(404).json({ ok: false, error: 'job_not_found' });
    return res.json({ ok: true, data: { ...restoreProductionToConsole(recovery, sessionId), recovery } });
  } catch (error) { next(error); }
});

productionsRouter.get('/:jobId', (req: Request, res: Response) => {
  const tenantId: string = res.locals.productionTenantId;
  const job = getSavedProductionJob(tenantId, String(req.params.jobId));
  if (!job) return res.status(404).json({ ok: false, error: 'job_not_found' });
  const settled = job.status === 'COMPLETE' || job.status === 'PARTIAL' || job.status === 'FAILED' || job.status === 'RECOVERY_REQUIRED' || job.status === 'CANCELLED';
  return res.json({
    ok: true,
    data: {
      job,
      notification: settled ? buildNotification(job) : null,
      // What Solomon fixed by itself, and what still needs the operator.
      repair: getSavedProductionRepair(tenantId, job.id),
    },
  });
});

/** All productions for a tenant, newest first. */
productionsRouter.get('/', (req: Request, res: Response) => {
  const tenantId: string = res.locals.productionTenantId;
  const list = listSavedProductionJobs(tenantId);
  return res.json({ ok: true, data: { productions: list } });
});
