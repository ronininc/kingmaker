import { Router, type Request, type Response } from 'express';
import { computeProgressiveModelLoadPlan, SUPPORTED_DEVICE_PROFILES, buildProgressiveModelLoadPlan } from '../runtime/progressive-model-load-plan.js';

// CAPACITY / MODEL-LOAD introspection. Read-only: exposes the hardware-elastic capacity plan (execution
// mode, residency ceiling, llama threads, selected model) AND the progressive per-ROLE load + throttle
// plan for THIS host — which model role stays RESIDENT (warm), which loads ON_DEMAND into the heavy
// slot, and which HANDS OFF to cloud/mesh because it cannot fit locally. `?device=all` also returns the
// planned profiles for every supported device (8GB M3, 24GB M5, …) so the growth is inspectable without
// the hardware in hand. Nothing here mutates or moves anything — it is the governable view of the plan
// the runtime lanes consult.
export const capacityPlanRouter = Router();

capacityPlanRouter.get('/', async (req: Request, res: Response, next) => {
  try {
    const modelLoad = await computeProgressiveModelLoadPlan();
    const body: Record<string, unknown> = { ok: true, data: { host: modelLoad } };
    // Capacity summary is best-effort (Ollama may be down); never let it fail the introspection call.
    try {
      const { getRuntimeCapacityPlan, summarizeCapacityPlan } = await import('../runtime/runtime-capacity-plan.js');
      const capacity = getRuntimeCapacityPlan();
      if (capacity) (body.data as Record<string, unknown>).capacity = summarizeCapacityPlan(capacity);
    } catch { /* capacity summary optional */ }
    if (req.query.device === 'all') {
      (body.data as Record<string, unknown>).supportedDevices = SUPPORTED_DEVICE_PROFILES.map((d) => buildProgressiveModelLoadPlan(d));
    }
    return res.json(body);
  } catch (error) { next(error); }
});

// LAN MODEL HOSTS — the operator's read of the edge/big split (inference/lan-model-router.ts): which hosts
// are configured, which answered their last probe (models offered, latency, when), which config entries were
// refused and why, and the most recent placements. `?verify=1` probes every configured host now (each probe
// is bounded and goes only to an address the operator configured); without it the last known status is
// returned and nothing leaves the machine. Never carries a host token: only `tokenSealed: boolean`.
capacityPlanRouter.get('/lan-hosts', async (req: Request, res: Response, next) => {
  try {
    const { readLanRouterStatus } = await import('../runtime/inference/lan-model-router.js');
    const verify = req.query.verify === '1' || req.query.verify === 'true';
    return res.json({ ok: true, data: await readLanRouterStatus({ verify }) });
  } catch (error) { next(error); }
});
