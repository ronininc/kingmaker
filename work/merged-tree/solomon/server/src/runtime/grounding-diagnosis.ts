// GROUNDING DIAGNOSIS — when an answer lands with ZERO proven sources, Solomon says WHY and the specific
// fix, instead of a vague "could not ground this" at a fake 20% (operator direction 2026-09-27: "not
// having sources should be zero and prompt a diagnostic and targeted fix"). Bounded: a slow probe never
// holds the turn; the answer ships with whatever was diagnosed inside the budget.
import { runSelfRepair } from './self-repair-engine.js';

export interface GroundingDiagnosis {
  cause: string;
  fix: string;
  checks: Array<{ check: string; ok: boolean; detail: string }>;
}

async function searxngHealthy(port: string, timeoutMs: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch { return false; }
}

export async function diagnoseGroundingFailure(opts: { query: string; groundingReason?: string; budgetMs?: number } ): Promise<GroundingDiagnosis> {
  const budget = opts.budgetMs ?? 2500;
  const checks: GroundingDiagnosis['checks'] = [];
  const searchOn = String(process.env.SOLOMON_WEB_SEARCH_ENABLED ?? '').toLowerCase() === 'true';
  const port = String(process.env.SOLOMON_SEARXNG_PORT ?? '').trim();
  checks.push({ check: 'web search enabled', ok: searchOn, detail: searchOn ? 'SOLOMON_WEB_SEARCH_ENABLED=true' : 'SOLOMON_WEB_SEARCH_ENABLED is not true' });
  const searxOk = port ? await searxngHealthy(port, Math.min(1500, budget)) : false;
  checks.push({ check: 'local search (SearXNG)', ok: searxOk, detail: port ? `:${port} ${searxOk ? 'healthy' : 'not answering'}` : 'SOLOMON_SEARXNG_PORT is not set' });
  if (opts.groundingReason) checks.push({ check: 'grounder', ok: false, detail: opts.groundingReason.slice(0, 200) });

  // Named, specific causes first — each with the one fix that clears it.
  if (!searchOn) return { cause: 'web search is switched off', fix: 'Turn on web search (SOLOMON_WEB_SEARCH_ENABLED=true) so questions can reach live sources.', checks };
  if (!searxOk) return { cause: `local search on port ${port || '(unset)'} is not answering`, fix: 'Restart local search (SearXNG) — Solomon starts it at launch; relaunching Solomon or starting SearXNG on that port restores live sources.', checks };

  // Otherwise ask the self-repair engine for grounding-layer weaknesses, inside the budget.
  try {
    const report = await Promise.race([
      runSelfRepair({}),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), budget)),
    ]);
    const grounding = report ? [...report.proposals, ...report.autoResolved, ...report.informational].filter((r) => r.layer === 'grounding') : [];
    for (const r of grounding.slice(0, 3)) checks.push({ check: r.label, ok: r.applied, detail: r.action.slice(0, 200) });
    const top = grounding.find((r) => !r.applied) ?? grounding[0];
    if (top) return { cause: top.label, fix: top.action, checks };
  } catch { /* diagnosis is best effort */ }

  return {
    cause: opts.groundingReason ? `the sources found did not support the question (${opts.groundingReason.slice(0, 120)})` : 'the sources found did not support the question',
    fix: 'Ask it with the specific subject (a name, place or date) so the search can find pages that actually answer it.',
    checks,
  };
}
