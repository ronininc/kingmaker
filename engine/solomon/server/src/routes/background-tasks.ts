// ANSWER FAST, DELIVER LATER — the read side of the background task registry.
//
//   GET /api/tasks                 → this tenant's tasks, newest first (?conversationId=&limit=)
//   GET /api/tasks/updates?since=  → tasks changed after `since` + how many are still active + a cursor.
//   GET /api/tasks/events          → a snapshot on every connection, then registry changes (SSE).
//   GET /api/tasks/:taskId         → one task (404 for another tenant's id — never disclosed)
//
// Read-only. Tenant bound exactly like the turn feed (requireBoundTenantIdFromRequest, guest → primary):
// a client-supplied tenant that does not match the session is refused, so no tenant reads another's tasks.
import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { activeBackgroundTasks, getBackgroundTask, listBackgroundTasks, onBackgroundTaskChange, type BackgroundTask } from '../runtime/background-task-registry.js';
import { authSessionMiddleware } from '../runtime/account-auth.js';
import { bindStreamAuthority } from '../runtime/authorized-snapshot-stream.js';

export const backgroundTasksRouter = Router();

function boundTenant(req: Request, res: Response): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return null;
    throw error;
  }
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

backgroundTasksRouter.get('/', (req: Request, res: Response) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const limit = Number(req.query.limit);
  const tasks = listBackgroundTasks(tenantId, {
    conversationId: str(req.query.conversationId),
    limit: Number.isFinite(limit) && limit > 0 ? limit : 30,
  });
  return res.json({ ok: true, data: { tasks, activeCount: activeBackgroundTasks(tenantId).length, now: new Date().toISOString() } });
});

backgroundTasksRouter.get('/updates', (req: Request, res: Response) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const since = str(req.query.since);
  const tasks = listBackgroundTasks(tenantId, { since, limit: 50 });
  return res.json({ ok: true, data: { tasks, activeCount: activeBackgroundTasks(tenantId).length, now: new Date().toISOString() } });
});

backgroundTasksRouter.get('/events', authSessionMiddleware, (req: Request, res: Response) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const authority = bindStreamAuthority(res, tenantId);
  if (!authority) return undefined;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  let closed = false;
  let blocked = false;
  const pending = new Map<string, BackgroundTask>();
  let unsubscribe = () => {};
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    pending.clear();
    authority.stop();
    unsubscribe();
    if (keepAlive) clearInterval(keepAlive);
  };
  const send = (event: string, data: unknown) => {
    if (closed) return;
    if (!authority.authorized()) { cleanup(); res.end(); return; }
    if (res.writableEnded || res.destroyed) { cleanup(); return; }
    blocked = !res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  res.on('drain', () => {
    blocked = false;
    for (const [id, task] of pending) {
      if (closed || blocked) break;
      pending.delete(id);
      send('task.changed', { tenantId, task });
    }
  });
  // No await between subscribing and taking the snapshot: a registry change
  // cannot fall into a snapshot/subscription gap.
  unsubscribe = onBackgroundTaskChange((task) => {
    if (closed || task.tenantId !== tenantId) return;
    if (!authority.authorized()) { cleanup(); res.end(); return; }
    if (blocked) {
      // Coalesce progress while a slow socket drains; keep the final state.
      // Beyond the registry's normal bound, reconnect for a fresh snapshot.
      pending.set(task.id, task);
      if (pending.size > 200) { cleanup(); res.end(); }
    } else send('task.changed', { tenantId, task });
  });
  send('tasks.snapshot', { tenantId, tasks: listBackgroundTasks(tenantId, { limit: 200 }) });
  if (!closed) {
    keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      if (!blocked) blocked = !res.write(': keep-alive\n\n');
    }, 15_000);
    keepAlive.unref?.();
  }
  return undefined;
});

backgroundTasksRouter.get('/:taskId', (req: Request, res: Response) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const task = getBackgroundTask(String(req.params.taskId || ''));
  if (!task || task.tenantId !== tenantId) return res.status(404).json({ ok: false, error: 'TASK_NOT_FOUND' });
  return res.json({ ok: true, data: { task } });
});
