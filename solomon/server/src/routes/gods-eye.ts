// GOD'S EYE SETUP ROUTE — the "Set up God's Eye" button on the God's Eye pane.
//
//   GET  /api/gods-eye/setup  → the offer (download size, data-terms note, whether it can run now)
//                               and the current setup status (idle / running + phase / succeeded /
//                               failed + the honest reason).
//   POST /api/gods-eye/setup  → start scripts/gods-eye-setup.mjs as a child (one at a time).
//
// ROOT/owner only, exactly like the other owner-only POST routes (routes/onboarding.ts): a ROOT
// session (or the sovereign loopback owner) is required, and requireRoles(['ROOT']) is always applied
// — it is not injectable. Refused with a plain reason in OFFLINE / SAFE_LOCAL network policy, because
// setup downloads from GitHub and npm.

import { Router, type Request, type RequestHandler, type Response } from 'express';
import { authSessionMiddleware, getAuthenticatedSession, requireRoles } from '../runtime/account-auth.js';
import { streamAuthorizedSnapshots } from '../runtime/authorized-snapshot-stream.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import {
  getGodsEyeSetupStatus,
  onGodsEyeSetupChanged,
  godsEyeSetupOffer,
  startGodsEyeSetup,
  type GodsEyeSetupSpawn,
} from '../runtime/gods-eye-setup.js';
import type { NetworkPolicyMode } from '../runtime/network-policy.js';

export interface GodsEyeRouterDeps {
  /** Session resolution (default: authSessionMiddleware). The ROOT role check is always applied after it. */
  authenticate?: RequestHandler;
  spawnImpl?: GodsEyeSetupSpawn;
  policyMode?: () => NetworkPolicyMode;
  scriptPath?: () => string | null;
  execPath?: string;
}

export function createGodsEyeRouter(deps: GodsEyeRouterDeps = {}): Router {
  const router = Router();
  router.use(deps.authenticate ?? authSessionMiddleware, requireRoles(['ROOT']));

  // Setup is a machine-wide owner operation. Every observer still holds its own ROOT session lease.
  router.get('/setup/events', (_req: Request, res: Response) => {
    const tenantId = getAuthenticatedSession(res).account.defaultTenantId;
    streamAuthorizedSnapshots(res, tenantId, { event: 'gods-eye.setup', requiredRole: 'ROOT',
      snapshot: () => ({ tenantId, offer: godsEyeSetupOffer({ policyMode: deps.policyMode?.(), scriptPath: deps.scriptPath?.() }),
        status: getGodsEyeSetupStatus() }), subscribe: onGodsEyeSetupChanged });
  });

  router.get('/setup', (_req: Request, res: Response) => {
    try {
      const offer = godsEyeSetupOffer({ policyMode: deps.policyMode?.(), scriptPath: deps.scriptPath?.() });
      return res.json({ ok: true, data: { offer, status: getGodsEyeSetupStatus() } });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  });

  router.post('/setup', (_req: Request, res: Response) => {
    try {
      const result = startGodsEyeSetup({
        spawnImpl: deps.spawnImpl,
        policyMode: deps.policyMode?.(),
        scriptPath: deps.scriptPath ? deps.scriptPath() : undefined,
        execPath: deps.execPath,
      });
      if (!result.accepted && result.refusal) {
        const status = result.refusal.code === 'NETWORK_POLICY' ? 403 : 409;
        return res.status(status).json({
          ok: false,
          error: result.refusal.code === 'NETWORK_POLICY' ? 'GODS_EYE_SETUP_REFUSED_BY_NETWORK_POLICY' : 'GODS_EYE_SETUP_SCRIPT_MISSING',
          message: result.refusal.message,
          data: { status: result.status },
        });
      }
      return res.status(202).json({ ok: true, data: { status: result.status } });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  });

  return router;
}

export const godsEyeRouter = createGodsEyeRouter();
