// AMBIENT ROUTE — the caller the observation loop never had.
//
// The desktop hits this when the ambient layer retains a fragment. Everything
// governed happens in the loop; this is the seam, plus the operator's off switch.

import { Router, type Request, type Response } from 'express';
import { runAmbientObservation } from '../runtime/ambient-observation-loop.js';
import { loadSurfacingState, saveSurfacingState } from '../runtime/surfacing-state-store.js';
import { setMuted } from '../intelligence/proactive-surfacing.js';

export const ambientRouter = Router();

ambientRouter.post('/observe', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fragment = typeof body.fragment === 'string' ? body.fragment.trim() : '';
    if (!fragment) return res.json({ ok: true, data: { spoke: false, stage: 'NO_CLAIM', reason: 'Nothing was said.' } });

    const state = loadSurfacingState();
    const outcome = await runAmbientObservation({
      fragment,
      tenantId: typeof body.tenantId === 'string' ? body.tenantId : 'primary',
      userId: typeof body.userId === 'string' ? body.userId : 'operator',
      state,
    });
    // Persisted only when something was actually said — the loop already refuses
    // to spend the budget on a refusal, and writing on every fragment would put a
    // disk write behind every word spoken near the machine.
    if (outcome.spoke) saveSurfacingState(state);
    return res.json({ ok: true, data: outcome });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error instanceof Error ? error.message : 'observe failed' });
  }
});

/**
 * The off switch. Immediate, total, and remembered — an assistant that starts
 * talking again after a restart was never really muted.
 */
ambientRouter.post('/mute', (req: Request, res: Response) => {
  const muted = (req.body ?? {}).muted !== false;
  const state = loadSurfacingState();
  setMuted(state, muted);
  saveSurfacingState(state);
  return res.json({
    ok: true,
    data: { muted, message: muted ? 'I will keep quiet unless you ask.' : 'I will speak up if I notice something.' },
  });
});

ambientRouter.get('/status', (_req: Request, res: Response) => {
  const state = loadSurfacingState();
  return res.json({ ok: true, data: { muted: state.muted, subjectsRaised: state.said.size, recentRemarks: state.recent.length } });
});
