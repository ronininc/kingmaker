import { Router } from 'express';
import { getCapabilityScoutState, startLaunchCapabilityScout } from '../runtime/capability-scout.js';
import { templateCapabilityNarration, templateRankedCapabilityNarration } from '../intelligence/capability-narration.js';
import { rankCapabilitiesForNeed } from '../intelligence/capability-ranking.js';
import { getSelectorCapabilityNeeds } from '../runtime/selector-capability-monitor.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';

export const capabilityScoutRouter = Router();

// Operator diagnostics for the task-driven background check. No separate UI.
capabilityScoutRouter.get('/api/capabilities/scout/needs', (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res);
    res.json({ ok: true, needs: getSelectorCapabilityNeeds(tenantId) });
  } catch (error) { if (!sendTenantAccessDenied(res, error)) throw error; }
});

capabilityScoutRouter.get('/api/capabilities/scout', (_req, res) => {
  const state = getCapabilityScoutState();
  // Person-like spoken summary of the whole picture (staged + heavy + discovered + set-aside), built
  // from the real observations. The deterministic floor is faithful by construction; the client speaks
  // this instead of joining the robotic per-item vocalDisclosures. See intelligence/capability-narration.
  const spokenSummary = templateCapabilityNarration([...state.observations, ...state.discoveries]);
  res.json({ ...state, spokenSummary });
});

// Top-N capabilities ranked by FIT to a stated need — the "best open-source upgrades for what I'm
// building" story. `fit` is heuristic topical relevance (NOT evidence confidence); `matchedTerms` shows
// why. The spokenSummary leads with the best-fit picks it stands behind and says why they fit.
capabilityScoutRouter.get('/api/capabilities/scout/for', (req, res) => {
  const need = String(req.query.need ?? '').slice(0, 240);
  const topN = Math.min(12, Math.max(1, Number(req.query.top) || 7));
  const state = getCapabilityScoutState();
  const ranked = rankCapabilitiesForNeed(need, [...state.observations, ...state.discoveries], topN);
  res.json({
    need,
    ranked: ranked.map((r) => ({
      name: r.name, fit: r.fit, suggested: r.suggested, matchedTerms: r.matchedTerms,
      status: r.observation.status, license: r.observation.license ?? null, engine: r.observation.engine, repository: r.observation.repository,
    })),
    spokenSummary: templateRankedCapabilityNarration(need, ranked),
  });
});

capabilityScoutRouter.post('/api/capabilities/scout/scan', (_req, res) => {
  void startLaunchCapabilityScout();
  res.status(202).json({ accepted: true, state: getCapabilityScoutState() });
});
