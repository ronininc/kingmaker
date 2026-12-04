import { Router } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { inspectCliAnything, runCliAnything } from '../runtime/cli-anything-runtime.js';
import { appendAuditEvent } from '../storage/db.js';

export const cliAnythingRouter = Router();

cliAnythingRouter.get('/status', (_req, res) => res.json({ ok: true, data: inspectCliAnything() }));

cliAnythingRouter.post('/run', async (req, res) => {
  const session = getAuthenticatedSession(res);
  const args = Array.isArray(req.body?.args) ? req.body.args.map(String) : [];
  const result = await runCliAnything(args);
  appendAuditEvent({
    tenantId: session.account.defaultTenantId,
    userId: session.account.id,
    mutationType: 'cli_anything.run',
    entityType: 'cli_anything_harness',
    entityId: args[1] ?? args[0] ?? 'list',
    payload: { args, ok: result.ok, exitCode: result.exitCode, durationMs: result.durationMs },
  });
  res.status(result.ok ? 200 : 502).json({ ok: result.ok, data: result });
});
