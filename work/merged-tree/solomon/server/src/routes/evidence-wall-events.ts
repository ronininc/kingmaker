import { Router } from 'express';
import { authSessionMiddleware } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied, TenantAccessDeniedError } from '../runtime/tenant-context.js';
import { observeEvidenceWall } from '../runtime/evidence-wall-source.js';
import { streamAuthorizedSnapshots } from '../runtime/authorized-snapshot-stream.js';

export const evidenceWallEventsRouter = Router();
evidenceWallEventsRouter.get('/events', authSessionMiddleware, async (req, res) => {
  let close = () => {};
  res.on('close', () => close()); res.on('finish', () => close()); res.on('error', () => close());
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    // Reject conflicting claims even when the higher-priority query already matched the session.
    if (req.get('x-tenant-id') && req.get('x-tenant-id') !== tenantId) throw new TenantAccessDeniedError('Header tenant does not match the session.');
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() || undefined : undefined;
    const source = observeEvidenceWall(tenantId, sessionId);
    close = () => source.close();
    await source.ready;
    if (res.destroyed || res.writableEnded) { close(); return; }
    streamAuthorizedSnapshots(res, tenantId, { event: 'wall.snapshot',
      snapshot: () => source.snapshot().snapshot,
      subscribe: (changed) => source.subscribe(changed, () => res.end()),
    });
  } catch (error) {
    close();
    if (res.headersSent) { res.end(); return; }
    if (!sendTenantAccessDenied(res, error)) res.status(503).json({ ok: false, error: 'WALL_SNAPSHOT_UNAVAILABLE' });
  }
});
