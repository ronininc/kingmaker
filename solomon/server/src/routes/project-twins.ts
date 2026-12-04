import { Router, type Request, type Response } from 'express';
import { listProjectTwins, readProjectTwin, readProjectTwinForSource } from '../runtime/project-twin-runtime.js';
import { createDigitalTwinProjectExportSummary, markDigitalTwinProjectReviewPacketPresented, persistDigitalTwinProjectBackBurnerReview, readDigitalTwinProjectRecord, updateDigitalTwinProjectBackBurnerTask } from '../runtime/digital-twin-engine.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const projectTwinsRouter = Router();

projectTwinsRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim()
      ? req.query.userId.trim()
      : undefined;
    return res.json({
      ok: true,
      data: {
        projectTwins: listProjectTwins(tenantId, userId),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.get('/source/:domain/:sourceId', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const domain = req.params.domain === 'fabrication' ? 'fabrication' : req.params.domain === 'codegen' ? 'codegen' : req.params.domain === 'evaluation' ? 'evaluation' : null;
    if (!domain) {
      return res.status(400).json({ ok: false, error: 'INVALID_PROJECT_TWIN_DOMAIN', message: 'domain must be codegen, fabrication, or evaluation' });
    }
    const projectTwin = readProjectTwinForSource(tenantId, domain, req.params.sourceId);
    if (!projectTwin) {
      return res.status(404).json({ ok: false, error: 'PROJECT_TWIN_NOT_FOUND', message: 'No Project Twin exists for that source.' });
    }
    return res.json({ ok: true, data: { projectTwin } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});



function requestUserId(req: Request): string {
  return typeof req.body?.userId === 'string' && req.body.userId.trim()
    ? req.body.userId.trim()
    : typeof req.query.userId === 'string' && req.query.userId.trim()
      ? req.query.userId.trim()
      : 'local-user';
}

projectTwinsRouter.get('/:twinId/back-burner', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = requestUserId(req);
    const record = readDigitalTwinProjectRecord({ tenantId, userId, twinId: req.params.twinId });
    if (!record) return res.status(404).json({ ok: false, error: 'PROJECT_TWIN_NOT_FOUND', message: 'No Project Twin exists for that id.' });
    return res.json({ ok: true, data: { backBurner: record.backBurner, activityTimeline: record.activityTimeline, restoreMetadata: record.backBurner?.restoreMetadata } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.post('/:twinId/back-burner/process', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = requestUserId(req);
    const body = req.body ?? {};
    const record = persistDigitalTwinProjectBackBurnerReview({
      tenantId,
      userId,
      twinId: req.params.twinId,
      trigger: typeof body.trigger === 'string' ? body.trigger : 'manual',
      tasks: Array.isArray(body.tasks) ? body.tasks : [],
      decisionGates: Array.isArray(body.decisionGates) ? body.decisionGates : [],
      reviewPacket: {
        status: typeof body.reviewPacket?.status === 'string' ? body.reviewPacket.status : 'STAGED_FOR_REVIEW',
        preparedWhileAway: Array.isArray(body.reviewPacket?.preparedWhileAway) ? body.reviewPacket.preparedWhileAway : [],
        stagedDrafts: Array.isArray(body.reviewPacket?.stagedDrafts) ? body.reviewPacket.stagedDrafts : [],
        buildTreeUpdates: Array.isArray(body.reviewPacket?.buildTreeUpdates) ? body.reviewPacket.buildTreeUpdates : [],
        evidenceOrganized: Array.isArray(body.reviewPacket?.evidenceOrganized) ? body.reviewPacket.evidenceOrganized : [],
        decisionsNeeded: Array.isArray(body.reviewPacket?.decisionsNeeded) ? body.reviewPacket.decisionsNeeded : [],
        blockers: Array.isArray(body.reviewPacket?.blockers) ? body.reviewPacket.blockers : [],
        recommendedNextAction: typeof body.reviewPacket?.recommendedNextAction === 'string' ? body.reviewPacket.recommendedNextAction : 'Review persisted Back Burner packet.',
      },
    });
    if (!record) return res.status(404).json({ ok: false, error: 'PROJECT_TWIN_NOT_FOUND', message: 'No Project Twin exists for that id.' });
    return res.json({ ok: true, data: { backBurner: record.backBurner, activityTimeline: record.activityTimeline, noExternalSideEffect: true } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.patch('/:twinId/back-burner/tasks/:taskId', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = requestUserId(req);
    const action = ['approve', 'edit', 'reject', 'defer', 'continue'].includes(req.body?.action) ? req.body.action : null;
    if (!action) return res.status(400).json({ ok: false, error: 'INVALID_BACK_BURNER_TASK_ACTION', message: 'Action must be approve, edit, reject, defer, or continue.' });
    const record = updateDigitalTwinProjectBackBurnerTask({ tenantId, userId, twinId: req.params.twinId, taskId: req.params.taskId, action, draftText: req.body?.draftText });
    if (!record) return res.status(404).json({ ok: false, error: 'BACK_BURNER_TASK_NOT_FOUND', message: 'No persisted Back Burner task exists for that id.' });
    return res.json({ ok: true, data: { backBurner: record.backBurner, activityTimeline: record.activityTimeline, noExternalSideEffect: true } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.post('/:twinId/back-burner/review-packets/:reviewPacketId/presented', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = requestUserId(req);
    const record = markDigitalTwinProjectReviewPacketPresented({ tenantId, userId, twinId: req.params.twinId, reviewPacketId: req.params.reviewPacketId });
    if (!record) return res.status(404).json({ ok: false, error: 'BACK_BURNER_REVIEW_PACKET_NOT_FOUND', message: 'No persisted review packet exists for that id.' });
    return res.json({ ok: true, data: { backBurner: record.backBurner, activityTimeline: record.activityTimeline, noExternalSideEffect: true } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.post('/:twinId/export-summary', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const userId = requestUserId(req);
    const exportSummary = createDigitalTwinProjectExportSummary({ tenantId, userId, twinId: req.params.twinId });
    if (!exportSummary) return res.status(404).json({ ok: false, error: 'PROJECT_TWIN_NOT_FOUND', message: 'No Project Twin exists for that id.' });
    return res.json({ ok: true, data: { exportSummary, noExternalSideEffect: true } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

projectTwinsRouter.get('/:twinId', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const projectTwin = readProjectTwin(tenantId, req.params.twinId);
    if (!projectTwin) {
      return res.status(404).json({ ok: false, error: 'PROJECT_TWIN_NOT_FOUND', message: 'No Project Twin exists for that id.' });
    }
    return res.json({ ok: true, data: { projectTwin } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});
