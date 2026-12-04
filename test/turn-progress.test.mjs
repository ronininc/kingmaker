// test/turn-progress.test.mjs — the ask card's LIVE STAGE (2026-10-28): between "Running" and the
// answer, a v2 ask card said nothing, so a two-minute turn read as a dead one. The stage now
// advances from the engine's OWN turn feed (its phases, published as the governed turn passes
// each transition) wired into the ask record's state — the feed seam is injected here, the
// mapping and monotonicity are the production ones in light-runtime/ask.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAskRouter, stageForFeedPhase } from '../light-runtime/ask.mjs';
import { GUARDRAIL_HELD_LINE } from '../light-runtime/proposals.mjs';

/** A native-seat double whose job state the test drives by hand. */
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

/** A stage-feed double: records watches, lets the test push turn-feed events per conversation. */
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

const actRoute = async () => ({ lane: 'act', by: 'rule', ms: 1 });

test('stage mapping: turn-feed phases map to ask stages', () => {
  assert.equal(stageForFeedPhase('heard'), 'researching');
  assert.equal(stageForFeedPhase('routed'), 'researching');
  assert.equal(stageForFeedPhase('engine_planned'), 'researching');
  assert.equal(stageForFeedPhase('executing'), 'thinking');
  assert.equal(stageForFeedPhase('executed'), 'thinking');
  assert.equal(stageForFeedPhase('proposed'), 'waiting');
  assert.equal(stageForFeedPhase('asked'), 'waiting');
  assert.equal(stageForFeedPhase('answered'), 'answered');
  assert.equal(stageForFeedPhase('failed'), 'failed');
  assert.equal(stageForFeedPhase('something-else'), null);
});

test('native ask: stage advances researching → thinking from the engine feed, then answered at settle', async () => {
  const native = stubNative();
  const feed = stubFeed();
  const router = createAskRouter({ route: actRoute, native, feed, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });

  const submitted = await router.submitAsk('what happened in the news today');
  assert.equal(submitted.state, 'running');
  assert.equal(submitted.stage, 'routed', 'routing is the first stage the card can honestly show');
  assert.match(submitted.conversation, /^light-ask_/, 'a native ask runs under its own conversation');

  const jobId = [...native.jobs.keys()][0];
  const feedId = `job-${submitted.conversation}`;
  let v = await router.getAsk(submitted.id);
  assert.ok(feed.watches.has(feedId), `the router watches the turn feed for ${feedId}`);
  assert.equal(v.stage, 'routed', 'no feed event yet — the stage stays router-observed');

  feed.push(feedId, { phase: 'heard' });
  v = await router.getAsk(submitted.id);
  assert.equal(v.stage, 'researching');

  feed.push(feedId, { phase: 'executing' });
  v = await router.getAsk(submitted.id);
  assert.equal(v.stage, 'thinking');

  feed.push(feedId, { phase: 'routed' });   // a late, earlier-stage event must not walk the card back
  v = await router.getAsk(submitted.id);
  assert.equal(v.stage, 'thinking', 'stage is monotonic');

  const job = native.jobs.get(jobId);
  job.state = 'done'; job.startedMs = Date.now() - 10; job.endedMs = Date.now();
  job.answer = ['The news, summarized.'];
  v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'done');
  assert.equal(v.stage, 'answered', 'the terminal stage comes from the settled ask, not the feed');
  assert.equal(feed.watches.get(feedId).closed, true, 'the feed watch closes when the ask settles');
});

test('native ask: a guardrail-held answer renders stage held', async () => {
  const native = stubNative();
  const router = createAskRouter({ route: actRoute, native, feed: stubFeed(), meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });
  const submitted = await router.submitAsk('do the thing');
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 5; job.endedMs = Date.now();
  job.answer = [`That request was ${GUARDRAIL_HELD_LINE} and was not acted on.`];
  const v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'held');
  assert.equal(v.stage, 'held');
});

// The 2026-10-28 second occurrence, pane side: the bar session's client-side wait gave up at
// 90 s and the job settled 'done' carrying "That didn't work: The operation was aborted due to
// timeout" — while the governed turn itself completed server-side at 123 s and its turn feed
// had already published 'answered' with the answer text. The card must tell the feed's truth.
const TIMEOUT_LINE = "Kingmaker: That didn't work: The operation was aborted due to timeout";

test('native ask: a client-timeout failure line reconciles to answered when the feed reported the turn answered', async () => {
  const native = stubNative();
  const feed = stubFeed();
  const router = createAskRouter({ route: actRoute, native, feed, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });
  const submitted = await router.submitAsk('what happened in the news this week');
  const feedId = `job-${submitted.conversation}`;
  await router.getAsk(submitted.id);
  assert.ok(feed.watches.has(feedId), 'the router watches the turn feed while the ask runs');

  feed.push(feedId, { phase: 'answered', detail: 'The week in news, summarized.' });
  assert.equal(feed.watches.get(feedId).closed, true, 'the watch closes once the terminal outcome is captured');

  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 90_000; job.endedMs = Date.now();
  job.answer = [TIMEOUT_LINE];
  const v = await router.getAsk(submitted.id);
  assert.equal(v.ok, true);
  assert.equal(v.state, 'done', 'the turn completed server-side — the card does not present it as failed');
  assert.equal(v.stage, 'answered');
  assert.deepEqual(v.answer, ['The week in news, summarized.'], 'the answer is the feed’s, not the timeout line');
  assert.equal(v.error, null);
  assert.match(v.diagnostics.settledBy, /turn feed/, 'the diagnostics say which record settled the ask');
});

test('native ask: an answered event arriving after the failed settle still reconciles the card', async () => {
  const native = stubNative();
  const feed = stubFeed();
  const router = createAskRouter({ route: actRoute, native, feed, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });
  const submitted = await router.submitAsk('what happened in the news this week');
  const feedId = `job-${submitted.conversation}`;
  const job = [...native.jobs.values()][0];
  job.state = 'done'; job.startedMs = Date.now() - 90_000; job.endedMs = Date.now();
  job.answer = [TIMEOUT_LINE];

  let v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'failed', 'with no feed outcome yet, the timeout line is all the card has — it shows failed');
  v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'failed');
  assert.equal(feed.watches.get(feedId).closed, false, 'the watch reopens for a failed settle — the feed may still correct it');

  feed.push(feedId, { phase: 'answered', detail: 'The week in news, summarized.' });
  v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'done', 'the late answered event flips the card to the turn’s real outcome');
  assert.equal(v.stage, 'answered');
  assert.deepEqual(v.answer, ['The week in news, summarized.']);
});

// ── The screen-recording defect (2026-10-28 21:47): a RUNNING card printed
// "Running — Failed / STAGE Failed" mid-flight and flipped to Answered only at the end.
// The feed publishes 'failed' MID-TURN for a sub-lane that could not do what it said
// (turn-feed.ts: 'failed' = "a lane could not do what it said") — that event is not the
// turn's outcome, and it must never become the card's live stage.
test('running ask: a mid-turn feed failed event (a sub-lane) never makes the running card read Failed', async () => {
  const native = stubNative();
  const feed = stubFeed();
  const router = createAskRouter({ route: actRoute, native, feed, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });
  const submitted = await router.submitAsk('what happened in the news today');
  const feedId = `job-${submitted.conversation}`;
  const job = [...native.jobs.values()][0];
  job.state = 'running'; job.startedMs = Date.now() - 1000;
  await router.getAsk(submitted.id);
  feed.push(feedId, { phase: 'executing' });
  let v = await router.getAsk(submitted.id);
  assert.equal(v.stage, 'thinking');

  feed.push(feedId, { phase: 'failed', detail: 'a source lane could not do what it said' });
  v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'running', 'the turn is still in flight');
  assert.notEqual(v.stage, 'failed', 'mid-flight render ≠ Failed');
  assert.equal(v.stage, 'thinking', 'the live stage stays the last honest live stage');

  feed.push(feedId, { phase: 'answered', detail: 'The news, summarized.' });
  v = await router.getAsk(submitted.id);
  assert.equal(v.state, 'running', 'even a terminal feed word does not settle a running card early');
  assert.notEqual(v.stage, 'answered', 'mid-flight render ≠ Answered either — terminal words land with the settle');
  assert.equal(v.stage, 'thinking');
});

test('settled ask: a completed render is Answered; a genuinely failed render is Failed', async () => {
  const native = stubNative();
  const feed = stubFeed();
  const router = createAskRouter({ route: actRoute, native, feed, meterWindowFor: () => ({ calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null }) });

  const a1 = await router.submitAsk('first question');
  const j1 = [...native.jobs.values()][0];
  j1.state = 'done'; j1.startedMs = Date.now() - 5; j1.endedMs = Date.now();
  j1.answer = ['Kingmaker: The news, summarized.'];
  const done = await router.getAsk(a1.id);
  assert.equal(done.state, 'done');
  assert.equal(done.stage, 'answered', 'completed render = Answered');

  const a2 = await router.submitAsk('second question');
  const j2 = [...native.jobs.values()][1];
  j2.state = 'done'; j2.startedMs = Date.now() - 90_000; j2.endedMs = Date.now();
  j2.answer = [TIMEOUT_LINE];
  const failed = await router.getAsk(a2.id);
  assert.equal(failed.state, 'failed', 'no feed outcome and a failure line at settle: genuinely failed');
  assert.equal(failed.stage, 'failed', 'genuinely failed render = Failed');
});

test('page wiring: the running card renders its stage through the live-stage guard', () => {
  const html = readFileSync(new URL('../light-runtime/index.html', import.meta.url), 'utf8');
  assert.match(html, /liveStageOf/, 'the page carries the live-stage guard');
  assert.match(html, /Running — \$\{STAGE_TEXT\[liveStageOf\(v\)\]/, 'the Running line renders the guarded stage, never the raw one');
  assert.match(html, /stage: liveStageOf\(v\)/, 'the diagnostics Stage row renders the guarded stage too');
});

test('browser-seat ask: stage goes routed → thinking when the seat takes it → answered at its result', async () => {
  const router = createAskRouter({ route: async () => ({ lane: 'write', by: 'rule', ms: 1 }), native: stubNative(), feed: stubFeed() });
  const { seatId, token } = router.registerSeat({ label: 'tab' });
  const submitted = await router.submitAsk('write one sentence about a taco truck in Phoenix');
  assert.equal(submitted.seat, 'browser');
  assert.equal(submitted.stage, 'routed');
  const poll = router.seatPoll(seatId, token);
  assert.equal(poll.ask.id, submitted.id);
  let v = await router.getAsk(submitted.id);
  assert.equal(v.stage, 'thinking', 'the seat holding the ask is the thinking stage');
  const done = router.seatResult(seatId, token, submitted.id, { answer: 'A sentence.' });
  assert.equal(done.view.stage, 'answered');
});
