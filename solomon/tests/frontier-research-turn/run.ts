import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import { maybeRunFrontierResearchTurn, type FrontierTurnOverrides } from '../../server/src/providers/frontier-research-turn.js';
import type { GroundedFrontierOutcome } from '../../server/src/providers/grounded-frontier-controller.js';

// Turn-fold proof: a research question through /turn drives the governed frontier alley-oop ONLY
// when a brain is attached + consented + it's a typed turn — and any miss/error is fail-soft (null),
// so an ordinary turn is never disturbed.

const OUTCOME: GroundedFrontierOutcome = {
  status: 'CONFIDENT', answer: 'grounded answer', confidence: 0.9, converged: true, rounds: 2,
  acceptedSources: [{ url: 'https://www.justice.gov/x', title: 'DOJ', snippet: '', sourceClass: 'OFFICIAL', rank: 5, domain: 'law' }],
  rejectedSources: [{ url: 'https://www.reddit.com/x', title: 'forum', snippet: '', sourceClass: 'USER_FORUM', rank: 1, domain: null, reason: 'below governance bar' }],
  trace: ['round 2: CONVERGED'],
};

function okOverrides(over: Partial<FrontierTurnOverrides> = {}): FrontierTurnOverrides {
  return {
    resolveAuth: () => ({ source: 'api_key', token: 'sk-ant-x' }),
    consentStatus: () => ({ enforced: true, granted: true }),
    makeDeps: () => ({}) as never,
    run: async () => OUTCOME,
    ...over,
  };
}

async function main(): Promise<void> {
  // ── Gating: the alley-oop does NOT fire on ordinary turns ──────────────────────────────────────
  assert.equal(await maybeRunFrontierResearchTurn({ question: 'q', isResearch: false, mode: 'typed' }, okOverrides()), null, 'a non-research turn → null');
  assert.equal(await maybeRunFrontierResearchTurn({ question: 'q', isResearch: true, mode: 'voice' }, okOverrides()), null, 'a voice turn → null (latency)');
  assert.equal(await maybeRunFrontierResearchTurn({ question: 'q', isResearch: true, mode: 'typed' }, okOverrides({ resolveAuth: () => ({ source: 'none' }) })), null, 'no attached brain → null');
  assert.equal(await maybeRunFrontierResearchTurn({ question: 'q', isResearch: true, mode: 'typed' }, okOverrides({ consentStatus: () => ({ enforced: true, granted: false }) })), null, 'no consent → null');
  console.log('  GATED     non-research / voice / no-brain / no-consent all → null (ordinary turns undisturbed)');

  // ── Consent disabled (explicit escape hatch) still passes the gate ─────────────────────────────
  const disabled = await maybeRunFrontierResearchTurn({ question: 'q', isResearch: true, mode: 'typed' }, okOverrides({ consentStatus: () => ({ enforced: false, granted: false }) }));
  assert.ok(disabled && disabled.status === 'CONFIDENT', 'enforcement disabled → the gate passes');
  console.log('  ESCAPE    consent enforcement disabled → passes');

  // ── Gated-in: returns the frontier outcome (the accept/reject trail rides the turn result) ─────
  const ok = await maybeRunFrontierResearchTurn({ question: 'what inaccuracies does this show have?', tenantId: 'primary', isResearch: true, mode: 'typed' }, okOverrides());
  assert.ok(ok, 'a consented research typed-turn runs the alley-oop');
  assert.equal(ok?.status, 'CONFIDENT', 'the outcome rides the turn');
  assert.equal(ok?.acceptedSources.length, 1, 'accepted sources carried');
  assert.equal(ok?.rejectedSources.length, 1, 'rejected sources carried (the trail is visible)');
  console.log('  FOLDED    a consented research typed-turn returns the frontier outcome (accept + reject trail)');

  // ── OAuth (subscription) attaches the brain too — NO paid API key required ─────────────────────
  const oauth = await maybeRunFrontierResearchTurn(
    { question: 'q', isResearch: true, mode: 'typed' },
    okOverrides({ resolveAuth: () => ({ source: 'oauth', token: 'oauth-tok' }) }),
  );
  assert.ok(oauth && oauth.status === 'CONFIDENT', 'a subscription OAuth token attaches the brain (no API key needed)');
  console.log('  OAUTH     a subscription OAuth token attaches the brain — no paid API key required');

  // ── Live feed: a conversationId wires an emitter into the run; none → no emitter ───────────────
  let withConv: unknown = 'MISSING';
  await maybeRunFrontierResearchTurn(
    { question: 'q', isResearch: true, mode: 'typed', conversationId: 'conv-1' },
    okOverrides({ run: async (args) => { withConv = (args as { onEvent?: unknown }).onEvent; return OUTCOME; } }),
  );
  assert.equal(typeof withConv, 'function', 'a conversationId wires a live-feed emitter into the run');
  let noConv: unknown = 'MISSING';
  await maybeRunFrontierResearchTurn(
    { question: 'q', isResearch: true, mode: 'typed' },
    okOverrides({ run: async (args) => { noConv = (args as { onEvent?: unknown }).onEvent; return OUTCOME; } }),
  );
  assert.equal(noConv, undefined, 'no conversationId → no emitter (nothing to stream to)');
  console.log('  LIVE-FEED conversationId wires the round-event emitter into the run');

  // ── Fail-soft: an error in the run never breaks the turn ───────────────────────────────────────
  const failSoft = await maybeRunFrontierResearchTurn({ question: 'q', isResearch: true, mode: 'typed' }, okOverrides({ run: async () => { throw new Error('brain unreachable'); } }));
  assert.equal(failSoft, null, 'a thrown error → null (the turn\'s own answer stands)');
  console.log('  FAIL-SOFT a frontier error → null; the turn is never disturbed');

  console.log('frontier research turn-fold proof passed: gated to research + typed + attached + consented; returns the accept/reject outcome on the turn result; fail-soft everywhere.');
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
