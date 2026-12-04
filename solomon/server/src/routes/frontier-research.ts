import { Router } from 'express';
import { resolveClaudeCodeAuth } from '../providers/claude-code-runtime.js';
import { defaultFrontierResearchDeps, runFrontierResearch } from '../providers/frontier-research-runtime.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { logger } from '../utils/logging.js';

// POST /api/frontier-research  { question }
// The LIVE governed alley-oop: Solomon runs the searches, the attached brain synthesizes + proposes
// follow-ups, the controller filters sources by credibility and re-drives until confident. Returns
// the outcome with the accepted/rejected source trail so the operator SEES what Solomon took from
// the brain. Fails closed without online mode + external_llm consent + an attached brain.
export const frontierResearchRouter = Router();

frontierResearchRouter.post('/', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question) {
    return res.status(400).json({ ok: false, error: 'QUESTION_REQUIRED' });
  }
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody: true,
      includeQuery: true,
      guestTenantId: LOCAL_PRIMARY_TENANT,
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    throw error;
  }

  // NO paid API key required: a Claude subscription OAuth token (from `claude setup-token`, a browser
  // login — Google SSO to your Claude account is fine) routes synthesis through the agent; an API
  // key uses the Messages API. Either one attaches the brain; only "none" fails closed.
  const auth = resolveClaudeCodeAuth();
  if (auth.source === 'none' || !auth.token) {
    return res.status(400).json({
      ok: false,
      error: 'FRONTIER_BRAIN_NOT_ATTACHED',
      detail: 'Attach a Claude subscription: run `claude setup-token` (a browser login, no paid key) then seal the token into Solomon via POST /api/frontier-brain/attach (or `node scripts/solomon-attach-brain.mjs`). An Anthropic API key in the environment also works.',
      attach: { endpoint: 'POST /api/frontier-brain/attach', helper: 'node scripts/solomon-attach-brain.mjs', status: 'GET /api/frontier-brain' },
    });
  }

  try {
    const outcome = await runFrontierResearch(
      { question, tenantId, connectorId: 'anthropic', confidenceThreshold: 0.75, maxRounds: 4, minAcceptedSources: 2 },
      defaultFrontierResearchDeps(auth),
    );
    return res.json({ ok: true, outcome });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('frontier-research', 'research call failed', { message });
    const governanceRefusal = /CONSENT_REQUIRED|INTERNET_DISABLED|FAIL_CLOSED/.test(message);
    return res.status(governanceRefusal ? 403 : 500).json({ ok: false, error: message });
  }
});
