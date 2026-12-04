// test/light-failures.test.mjs — THE TURN REGISTRY (Robbie's ruling 2026-10-28): a failed turn
// registers in the browser, with its reason on the card, from ANY surface. The registry reads
// the engine's own transcript (bar.log) enriched by its timing records (server.log) — both
// sources are doubled here; the parsers, the join, the outcome rules and the card views are
// the production ones in light-runtime/failures.mjs. The wall-ask half drives the real ask
// router (light-runtime/ask.mjs) over a doubled job inbox, the turn-progress pattern.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFailureRegistry, parseBarTurns, parseTurnTiming, phaseGloss } from '../light-runtime/failures.mjs';
import { createAskRouter } from '../light-runtime/ask.mjs';
import { GUARDRAIL_HELD_LINE } from '../light-runtime/proposals.mjs';
import { createLightRuntimeServer, listenLightRuntime } from '../light-runtime/server.mjs';

const LIGHT_DIR = fileURLToPath(new URL('../light-runtime/', import.meta.url));

// The transcript of one evening: an answered typed turn, THE incident (a question typed in
// the app window whose client aborted at 90 s — "You (said):" is the shell's marker for its
// conversation surface, typed or spoken), a guardrail-held turn, a question the engine never
// answered at all, an answered turn, and a final question still in flight.
const BAR = [
  '2026-10-28T23:40:00Z You: what version are you running',
  '2026-10-28T23:40:05Z Kingmaker: Kingmaker 4.4.0, running locally.',
  '2026-10-28T23:43:17Z You (said): what happened in the news today',
  '2026-10-28T23:44:47Z Kingmaker: That didn\'t work: The operation was aborted due to timeout',
  `2026-10-28T23:50:10Z You: act on this bench note now`,
  `2026-10-28T23:50:11Z Kingmaker: This request was ${GUARDRAIL_HELD_LINE} and was not acted on.`,
  '2026-10-28T23:55:00Z You: a question nobody answered',
  '2026-10-28T23:56:00Z You: write one sentence about rain',
  '2026-10-28T23:56:04Z Kingmaker: Rain stitches the desert back together.',
  '2026-10-28T23:59:00Z You: a question still being worked on',
].join('\n');

// The engine's timing record for the incident turn (start = end − total ≈ the question's
// second), plus decoys the parser must not claim: a POST /turn line and a non-JSON line.
const LOG = [
  '{"ts":"2026-10-28T23:43:17.011Z","level":"INFO","context":"server","message":"POST /api/conversation/turn"}',
  'not json at all',
  '{"ts":"2026-10-28T23:45:22.431Z","level":"INFO","context":"turn-timing","message":"POST /turn 125368ms (slowest: governed-turn=124250ms)","meta":{"totalMs":125368,"phases":[{"phase":"governed-turn","ms":124250}],"route":"research"}}',
  '{"ts":"2026-10-28T23:45:22.161Z","level":"INFO","context":"turn-timing","message":"governed-turn 124219ms (slowest: pre-frontier=120093ms pre-comms=3855ms enrichment=215ms)","meta":{"totalMs":124219,"phases":[{"phase":"pre-frontier","ms":120093},{"phase":"pre-comms","ms":3855},{"phase":"enrichment","ms":215}],"route":"research"}}',
].join('\n');

const registry = () => createFailureRegistry({ readBarLog: () => BAR, readServerLog: () => LOG });

test('registry: a failed turn that never went through the wall appears as a FAILED card with its reason', () => {
  const list = registry().listFailures();
  const incident = list.find((f) => f.text === 'what happened in the news today');
  assert.ok(incident, 'the incident turn is registered');
  assert.equal(incident.state, 'failed');
  assert.equal(incident.surface, 'window', 'the shell’s conversation-surface marker — typed in the window or spoken, never overclaimed');
  assert.equal(incident.reason, 'That didn\'t work: The operation was aborted due to timeout', 'the engine’s reason, verbatim');
  assert.equal(incident.reasonRecorded, true);
  assert.equal(incident.turnMs, 90_000, 'the bar-side wait: question to failure line');
  assert.equal(incident.recordMs, 124_219, 'the engine’s own timing record joined by its start');
  assert.equal(incident.route, 'research');
  assert.match(incident.gloss, /memory-filing step/, 'the phase gloss names where the recorded time went');
  assert.match(incident.source, /bar\.log/);
});

test('registry: successful turns do not produce failure cards', () => {
  const list = registry().listFailures();
  assert.deepEqual(list.map((f) => f.text), [
    'a question nobody answered',
    'act on this bench note now',
    'what happened in the news today',
  ], 'only the failed, held and unanswered turns — newest first; both answered turns and the in-flight one are absent');
});

test('registry: a held turn renders HELD with its guardrail reason', () => {
  const held = registry().listFailures().find((f) => f.state === 'held');
  assert.ok(held, 'the held turn is registered');
  assert.equal(held.text, 'act on this bench note now');
  assert.match(held.reason, new RegExp(GUARDRAIL_HELD_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the engine’s held line, verbatim');
  assert.match(held.heldReason, /REQUIRE_REVIEW/, 'the card explains the hold class');
  assert.equal(held.recordMs, null, 'no timing record starts at this turn — none is claimed');
  assert.equal(held.gloss, null, 'no joined record, no gloss — nothing invented');
});

test('registry: an unanswered question registers FAILED with reason not recorded', () => {
  const lost = registry().listFailures().find((f) => f.text === 'a question nobody answered');
  assert.ok(lost, 'the unanswered turn is registered');
  assert.equal(lost.state, 'failed');
  assert.equal(lost.reason, null);
  assert.equal(lost.reasonRecorded, false, 'the card will say the reason was not recorded — never a fabricated cause');
  assert.equal(lost.turnMs, null, 'no outcome line, no duration claimed');
});

test('registry: the settle is recoverable from the engine record, and a live ask card suppresses its duplicate', () => {
  // The asking client is gone (it aborted at its own timeout; the wall restarted since) —
  // nothing excludes the turn, so the registry settles it from the transcript alone.
  assert.equal(registry().listFailures().filter((f) => f.text === 'what happened in the news today').length, 1);
  // The same turn while its ask card is alive on the wall: the ask card IS its card.
  const exclude = [{ text: 'what happened in the news today', submittedAtMs: Date.parse('2026-10-28T23:43:15Z'), endedAtMs: Date.parse('2026-10-28T23:44:50Z') }];
  assert.equal(registry().listFailures({ exclude }).filter((f) => f.text === 'what happened in the news today').length, 0);
});

test('parsers: outcomes and the timing join inputs are the production rules', () => {
  const turns = parseBarTurns(BAR);
  assert.deepEqual(turns.map((t) => t.outcome), ['answered', 'failed', 'held', 'unanswered', 'answered', 'open']);
  const records = parseTurnTiming(LOG);
  assert.equal(records.length, 1, 'only the governed-turn record — the POST /turn line is not a phase table');
  assert.equal(records[0].slowest.phase, 'pre-frontier');
  assert.equal(phaseGloss('pre-frontier'), 'the memory-filing step before the answering brain');
  assert.equal(phaseGloss('some-unheard-of-phase'), 'the some-unheard-of-phase step', 'an unknown phase keeps the record’s own name');
});

test('registry: a feed-answered ask suppresses its transcript turn — the bar line was the client timeout, not the outcome', () => {
  // Tonight's second occurrence: the ask's card reconciled to answered from the engine's
  // turn feed (ask.mjs feedOutcome); the registry must not still convict the turn from the
  // bar session's 90 s timeout speech. Unambiguous only: same words, inside the ask window.
  const answered = [{ text: 'what happened in the news today', submittedAtMs: Date.parse('2026-10-28T23:43:15Z'), endedAtMs: Date.parse('2026-10-28T23:44:50Z') }];
  const list = registry().listFailures({ answered });
  assert.equal(list.filter((f) => f.text === 'what happened in the news today').length, 0, 'the feed-answered turn is not registered as a failure');
  assert.deepEqual(list.map((f) => f.text), ['a question nobody answered', 'act on this bench note now'], 'every genuine failure still registers');
});

test('registry: answered suppression is conservative — different words, a stale window, held and unanswered turns never suppress', () => {
  const at = (text, iso) => [{ text, submittedAtMs: Date.parse(iso), endedAtMs: Date.parse(iso) + 95_000 }];
  assert.equal(registry().listFailures({ answered: at('what happened in the sports today', '2026-10-28T23:43:15Z') })
    .filter((f) => f.text === 'what happened in the news today').length, 1, 'different words: the failure stands');
  assert.equal(registry().listFailures({ answered: at('what happened in the news today', '2026-10-29T01:43:15Z') })
    .filter((f) => f.text === 'what happened in the news today').length, 1, 'same words, hours later — a different turn: the failure stands');
  const heldList = registry().listFailures({ answered: at('act on this bench note now', '2026-10-28T23:50:05Z') });
  assert.equal(heldList.filter((f) => f.state === 'held').length, 1, 'a held turn is never suppressed by an answered record');
  const unansweredList = registry().listFailures({ answered: at('a question nobody answered', '2026-10-28T23:54:55Z') });
  assert.equal(unansweredList.filter((f) => f.text === 'a question nobody answered').length, 1, 'an unanswered turn has no outcome line to contradict — it stands');
});

// ── The completion reconciliation (2026-10-28, the registry's second defect): bar/window
// turns that actually completed were still leading the wall as FAILED cards.
const BAR_COMPLETED = [
  '2026-10-29T03:23:00Z You (said): what happened in ai this week',
  '2026-10-29T03:24:30Z Kingmaker: That didn\'t work: The operation was aborted due to timeout',
  '2026-10-29T03:25:04Z Kingmaker: Three things moved in AI this week, and the sources are in the bar.',
  '2026-10-29T03:25:04Z Sources: PBS, CBS News, NBC News',
  '2026-10-29T03:30:00Z You: a truly timed out question',
  '2026-10-29T03:31:30Z Kingmaker: That didn\'t work: The operation was aborted due to timeout',
  '2026-10-29T03:35:00Z You: write one sentence about rain',
  '2026-10-29T03:35:04Z Kingmaker: Rain stitches the desert back together.',
].join('\n');
const completedRegistry = () => createFailureRegistry({ readBarLog: () => BAR_COMPLETED, readServerLog: () => '' });

test('registry: a bar/window turn whose answer landed in the transcript after the timeout line produces no FAILED card', () => {
  const turns = parseBarTurns(BAR_COMPLETED);
  const completed = turns.find((t) => t.text === 'what happened in ai this week');
  assert.equal(completed.outcome, 'answered', 'the later answer line is the turn’s completion record');
  assert.equal(completed.supersededLine, 'That didn\'t work: The operation was aborted due to timeout', 'the timeout line really was spoken — kept as superseded, not erased');
  const list = completedRegistry().listFailures();
  assert.equal(list.filter((f) => f.text === 'what happened in ai this week').length, 0, 'a completed bar-surface turn is not listed as failed');
});

test('registry: a truly timed-out turn (timeout line, no completion after it) still registers FAILED', () => {
  const list = completedRegistry().listFailures();
  const lost = list.find((f) => f.text === 'a truly timed out question');
  assert.ok(lost, 'the truly timed-out turn still registers');
  assert.equal(lost.state, 'failed');
  assert.equal(lost.reason, 'That didn\'t work: The operation was aborted due to timeout');
  assert.deepEqual(list.map((f) => f.text), ['a truly timed out question'], 'only the truly timed-out turn — the completed and answered turns are absent');
});

test('registry: a caller-supplied completion record suppresses its failed turn — same words and window only', () => {
  const completed = [{ text: 'a truly timed out question', submittedAtMs: Date.parse('2026-10-29T03:29:55Z'), endedAtMs: Date.parse('2026-10-29T03:31:35Z') }];
  assert.equal(completedRegistry().listFailures({ completed }).length, 0, 'the completed record suppresses the matching failed turn');
  const other = [{ text: 'some other question', submittedAtMs: Date.parse('2026-10-29T03:29:55Z'), endedAtMs: Date.parse('2026-10-29T03:31:35Z') }];
  assert.equal(completedRegistry().listFailures({ completed: other }).length, 1, 'different words: the failure stands');
});

// ── The wall's own ask path (the primary case: a browser-typed ask whose turn fails) ──────
const stubNative = () => {
  const jobs = new Map();
  let n = 0;
  return {
    jobs,
    available: () => true,
    submit: async (text, conversation) => { const id = `job_${++n}`; jobs.set(id, { ok: true, id, state: 'queued', startedMs: null, endedMs: null, answer: null, conversation }); return { ok: true, id, state: 'queued' }; },
    get: async (id) => jobs.get(id),
  };
};
const noMeter = () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null });
const actRoute = async () => ({ lane: 'act', by: 'rule', ms: 1 });

test('wall ask: a turn that dies at the engine settles FAILED with the engine’s reason, not as an answer', async () => {
  const native = stubNative();
  const router = createAskRouter({ route: actRoute, native, meterWindowFor: noMeter });
  const submitted = await router.submitAsk('what happened in the news today');
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 90_000; job.endedMs = Date.now();
  job.answer = ['Kingmaker: That didn\'t work: The operation was aborted due to timeout'];
  const v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'failed', 'the failure line is not rendered as a successful answer');
  assert.equal(v.stage, 'failed');
  assert.equal(v.ok, false);
  assert.equal(v.failedKind, 'engine');
  assert.equal(v.error, 'That didn\'t work: The operation was aborted due to timeout', 'the reason rides on the card, verbatim');
});

test('wall ask: a bare failure line (no speaker tag) also settles FAILED; a real answer still answers', async () => {
  const native = stubNative();
  const router = createAskRouter({ route: actRoute, native, meterWindowFor: noMeter });
  const a1 = await router.submitAsk('first question');
  const j1 = [...native.jobs.values()][0];
  j1.state = 'done'; j1.startedMs = Date.now() - 5; j1.endedMs = Date.now();
  j1.answer = ['That didn\'t work: engine exploded'];
  assert.equal((await router.getAsk(a1.id)).state, 'failed');
  const a2 = await router.submitAsk('second question');
  const j2 = [...native.jobs.values()][1];
  j2.state = 'done'; j2.startedMs = Date.now() - 5; j2.endedMs = Date.now();
  j2.answer = ['Kingmaker: The news, summarized.'];
  const v2 = await router.getAsk(a2.id);
  assert.equal(v2.state, 'done');
  assert.equal(v2.stage, 'answered');
});

test('HTTP: /failures serves the registry and excludes the wall’s own failed asks from it', async (t) => {
  const native = stubNative();
  const askRouter = createAskRouter({ route: actRoute, native, meterWindowFor: noMeter });
  const submitted = await askRouter.submitAsk('what happened in the news today');
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 90_000; job.endedMs = Date.now();
  job.answer = ['Kingmaker: That didn\'t work: The operation was aborted due to timeout'];
  await askRouter.getAsk(submitted.id);

  let seenExclude = null;
  const failuresRegistry = { listFailures: ({ exclude } = {}) => { seenExclude = exclude; return [{ id: 'fail_x', state: 'failed', text: 'a bar question' }]; } };
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: LIGHT_DIR, askRouter, failuresRegistry });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const j = await (await fetch(`http://127.0.0.1:${addr.port}/failures`)).json();
  assert.equal(j.ok, true);
  assert.equal(j.failures.length, 1);
  assert.equal(j.failures[0].text, 'a bar question');
  assert.equal(seenExclude.length, 1, 'the wall’s own failed ask is handed to the registry as an exclusion');
  assert.equal(seenExclude[0].text, 'what happened in the news today');
});

/** A stage-feed double (the turn-progress pattern): records watches, pushes events. */
const stubFeed = () => {
  const watches = new Map();
  return {
    watches,
    watch(conversationId, onEvent) {
      const w = { onEvent, closed: false };
      watches.set(conversationId, w);
      return () => { w.closed = true; };
    },
    push(conversationId, ev) { watches.get(conversationId)?.onEvent(ev); },
  };
};

test('HTTP: /failures hands a feed-reconciled ask to the registry as answered — not as an exclusion, not as a failure', async (t) => {
  const native = stubNative();
  const feed = stubFeed();
  const askRouter = createAskRouter({ route: actRoute, native, feed, meterWindowFor: noMeter });
  const submitted = await askRouter.submitAsk('what happened in the news this week');
  const feedId = `job-${submitted.conversation}`;
  await askRouter.getAsk(submitted.id);
  feed.push(feedId, { phase: 'answered', detail: 'The week in news, summarized.' });
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 90_000; job.endedMs = Date.now();
  job.answer = ['Kingmaker: That didn\'t work: The operation was aborted due to timeout'];
  const v = await askRouter.getAsk(submitted.id);
  assert.equal(v.state, 'done', 'precondition: the feed reconciled the card to answered');
  assert.match(v.diagnostics.settledBy, /turn feed/);

  let seen = null;
  const failuresRegistry = { listFailures: (args = {}) => { seen = args; return []; } };
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: LIGHT_DIR, askRouter, failuresRegistry });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const j = await (await fetch(`http://127.0.0.1:${addr.port}/failures`)).json();
  assert.equal(j.ok, true);
  assert.ok(seen, 'the registry was consulted');
  assert.equal((seen.exclude ?? []).length, 0, 'a reconciled ask is not a failed/held exclusion');
  assert.equal((seen.answered ?? []).length, 1, 'the reconciled ask is handed over as an answered record');
  assert.equal(seen.answered[0].text, 'what happened in the news this week');
  assert.equal(seen.answered[0].submittedAtMs, Date.parse(v.submittedAt));
});

test('HTTP: /failures hands an inbox-settled done ask to the registry as completed — not only feed-settled asks', async (t) => {
  const native = stubNative();
  const askRouter = createAskRouter({ route: actRoute, native, meterWindowFor: noMeter });
  const submitted = await askRouter.submitAsk('what happened in the news today');
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 5000; job.endedMs = Date.now();
  job.answer = ['Kingmaker: The news, summarized.'];
  const v = await askRouter.getAsk(submitted.id);
  assert.equal(v.state, 'done', 'precondition: the ask settled done through the inbox');
  assert.equal(v.diagnostics.settledBy, undefined, 'precondition: no feed settled this card — the old seam would have missed it');

  let seen = null;
  const failuresRegistry = { listFailures: (args = {}) => { seen = args; return []; } };
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: LIGHT_DIR, askRouter, failuresRegistry });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const j = await (await fetch(`http://127.0.0.1:${addr.port}/failures`)).json();
  assert.equal(j.ok, true);
  assert.ok(seen, 'the registry was consulted');
  assert.equal((seen.answered ?? []).length, 0, 'not a feed-settled ask — the answered list stays what it was');
  assert.equal((seen.completed ?? []).length, 1, 'the done ask is handed over as a completion record');
  assert.equal(seen.completed[0].text, 'what happened in the news today');
});
