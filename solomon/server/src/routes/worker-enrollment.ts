import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { heartbeatDistributedWorker, registerDistributedWorker } from '../runtime/distributed-worker-runtime.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';

export const workerEnrollmentRouter = Router();

function authorized(req: Request): boolean {
  const configured = String(process.env.SOLOMON_WORKER_ENROLLMENT_TOKEN ?? '');
  if (!configured) {
    // No shared enrollment token configured: trust only loopback callers, mirroring
    // sovereign-worker-service.ts. This lets a local worker on this same box enroll
    // (the previous unconditional `return false` 401'd ALL local enrollment). Remote callers
    // present a non-loopback socket.remoteAddress — the kernel TCP peer address, NOT a
    // spoofable X-Forwarded-For / req.ip — and are rejected here. registerDistributedWorker
    // downstream still verifies the Ed25519 attestation + loopback endpoint, but a
    // `local:true` attestation is SELF-signed (no pinned key), so this loopback gate is the
    // load-bearing boundary against a spoofed-local enroll, not a redundant check — keep it.
    return isDirectLocalPeer(req);
  }
  const supplied = String(req.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const left = Buffer.from(configured);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

workerEnrollmentRouter.post('/register', (req: Request, res: Response) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'WORKER_ENROLLMENT_TOKEN_REQUIRED' });
  try { return res.json({ ok: true, data: registerDistributedWorker(req.body) }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'WORKER_REGISTRATION_FAILED' }); }
});

workerEnrollmentRouter.post('/heartbeat', (req: Request, res: Response) => {
  try { return res.json({ ok: true, data: heartbeatDistributedWorker(req.body) }); }
  catch (error) { return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'WORKER_HEARTBEAT_FAILED' }); }
});
