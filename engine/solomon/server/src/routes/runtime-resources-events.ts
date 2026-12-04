import { Router } from 'express';
import { authSessionMiddleware } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied, TenantAccessDeniedError } from '../runtime/tenant-context.js';
import { acquireRuntimeResources } from '../runtime/runtime-resources-source.js';
import { streamAuthorizedSnapshots } from '../runtime/authorized-snapshot-stream.js';

export const runtimeResourcesEventsRouter = Router();
runtimeResourcesEventsRouter.get('/events', authSessionMiddleware, async (req, res) => {
  let release = () => {};
  res.on('close', () => release()); res.on('finish', () => release()); res.on('error', () => release());
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    if (req.get('x-tenant-id') && req.get('x-tenant-id') !== tenantId) throw new TenantAccessDeniedError('Header tenant does not match the session.');
    const acquired = acquireRuntimeResources(tenantId);
    release = acquired.release;
    await acquired.source.ready;
    if (res.destroyed || res.writableEnded) { release(); return; }
    streamAuthorizedSnapshots(res, tenantId, { event: 'resources.snapshot',
      snapshot: () => acquired.source.snapshot().snapshot,
      subscribe: (changed) => acquired.source.subscribe(changed, () => res.end()),
    });
  } catch (error) {
    release();
    if (res.headersSent) { res.end(); return; }
    if (!sendTenantAccessDenied(res, error)) res.status(503).json({ ok: false, error: 'RESOURCE_SNAPSHOT_UNAVAILABLE' });
  }
});
