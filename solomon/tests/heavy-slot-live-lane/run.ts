// HEAVY SLOT LIVE LANE — live-lane priority in the shared heavy slot, with aging so background work is
// never starved, and the inference-scheduler ↔ heavy-slot coordination: a LIVE voice inference is
// admitted ahead of queued BACKGROUND renders instead of waiting behind the render queue. Hermetic.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createResultsHarness } from '../meta-governance/setup.js';
import { runOllamaLocalReasoning } from '../../server/src/runtime/ollama-local-provider.js';
import {
  acquireHeavySlot,
  heavySlotState,
  heavySlotFairnessStats,
  setHeavySlotAging,
  HEAVY_SLOT_OCCUPANTS,
  HEAVY_OCCUPANT_DEFAULT_MB,
  HEAVY_JOB_RAM_ESTIMATES_MB,
  HeavySlotPressureDeferredError,
  markOllamaModelIdleResident,
  __resetHeavySlotManager,
  __setHeavySlotRssReaderForTests,
  type HeavySlotRelease,
  type HeavySlotOccupant,
  type HeavySlotLane,
} from '../../server/src/runtime/heavy-slot-manager.js';
import { runScheduledInference, heavySlotLaneForInference, __resetInferenceScheduler } from '../../server/src/runtime/inference-scheduler.js';

const h = createResultsHarness('HEAVY SLOT LIVE LANE + INFERENCE COORDINATION');
h.start();
const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));
const noEvict = async () => ({ verified: true, found: [], released: [], failed: [] });

function reset(): void {
  __resetHeavySlotManager();
  __resetInferenceScheduler();
  __setHeavySlotRssReaderForTests(() => 100);
}

function enqueue(kind: HeavySlotOccupant, lane: HeavySlotLane, owner: string, order: string[], holdMs = 5): Promise<void> {
  return acquireHeavySlot(kind, { lane, owner, evictIdleOllamaModel: noEvict, rssCeilingMb: 0 }).then(async (release) => {
    order.push(owner);
    await tick(holdMs);
    release();
  });
}

async function main(): Promise<void> {
  // LANE-01 new kinds exist with estimates; telemetry covers every kind.
  reset();
  const kinds = ['ffmpeg-encode', 'browser', 'coder-model', 'sd-raster'] as const;
  h.check('LANE-01 new occupant kinds ffmpeg-encode/browser/coder-model/sd-raster exist with RAM estimates',
    kinds.every((k) => HEAVY_SLOT_OCCUPANTS.includes(k) && HEAVY_OCCUPANT_DEFAULT_MB[k] > 0)
      && HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode === 450 && HEAVY_JOB_RAM_ESTIMATES_MB.browser === 250 && HEAVY_JOB_RAM_ESTIMATES_MB.coderModel === 2400 && HEAVY_JOB_RAM_ESTIMATES_MB.sdRaster === 1700,
    JSON.stringify(HEAVY_OCCUPANT_DEFAULT_MB));
  const fair0 = heavySlotFairnessStats();
  h.check('LANE-02 fairness telemetry has a counter for every kind and both lanes', HEAVY_SLOT_OCCUPANTS.every((k) => k in fair0.grantsByKind && k in fair0.waitingByKind) && 'live' in fair0.waitingByLane, Object.keys(fair0.grantsByKind).join(','));

  // LANE-03 default lane = background = strict FIFO (historical behavior preserved).
  reset();
  let order: string[] = [];
  const holder = await acquireHeavySlot('render', { owner: 'holder', rssCeilingMb: 0 });
  const p1 = [enqueue('render', 'background', 'b1', order), enqueue('sd-raster', 'background', 'b2', order), enqueue('ffmpeg-encode', 'background', 'b3', order)];
  await tick();
  holder();
  await Promise.all(p1);
  h.check('LANE-03 with no live waiters the slot stays strict FIFO', order.join(',') === 'b1,b2,b3', order.join(','));

  // LANE-04 a live waiter jumps queued background waiters (but never preempts the running occupant).
  reset();
  order = [];
  const running = await acquireHeavySlot('render', { owner: 'running-render', rssCeilingMb: 0 });
  const p2 = [enqueue('render', 'background', 'bg-render-1', order), enqueue('render', 'background', 'bg-render-2', order)];
  await tick();
  const live = enqueue('ollama-model', 'live', 'LIVE-voice', order);
  await tick();
  const stillRunning = heavySlotState().occupantOwner === 'running-render';
  running();
  await Promise.all([...p2, live]);
  h.check('LANE-04 a live job is granted ahead of queued background jobs; the running render is not preempted',
    stillRunning && order[0] === 'LIVE-voice' && order.slice(1).join(',') === 'bg-render-1,bg-render-2',
    `order=${order.join(',')}`);
  const f4 = heavySlotFairnessStats();
  h.check('LANE-05 lane telemetry records the jump', f4.liveJumps === 1 && f4.grantsByLane.live === 1 && f4.grantsByLane.background === 3, JSON.stringify({ jumps: f4.liveJumps, lanes: f4.grantsByLane }));

  // LANE-06 aging by bypass count: background is never starved by a live stream.
  reset();
  setHeavySlotAging({ maxBypass: 2, agingMs: 60_000 });
  order = [];
  const occ = await acquireHeavySlot('render', { owner: 'occ', rssCeilingMb: 0 });
  const bg = enqueue('render', 'background', 'BG', order);
  const lives = ['L1', 'L2', 'L3', 'L4'].map((o) => enqueue('ollama-model', 'live', o, order));
  await tick();
  occ();
  await Promise.all([bg, ...lives]);
  h.check('LANE-06 after being jumped maxBypass=2 times, the background job is promoted ahead of remaining live jobs',
    order.join(',') === 'L1,L2,BG,L3,L4', `order=${order.join(',')}`);
  h.check('LANE-07 the anti-starvation promotion is recorded', heavySlotFairnessStats().agingPromotions === 1, `agingPromotions=${heavySlotFairnessStats().agingPromotions}`);

  // LANE-08 aging by wait time.
  reset();
  setHeavySlotAging({ maxBypass: 100, agingMs: 30 });
  order = [];
  const occ2 = await acquireHeavySlot('render', { owner: 'occ2', rssCeilingMb: 0 });
  const oldBg = enqueue('sd-raster', 'background', 'OLD-BG', order);
  await tick(50); // OLD-BG has now waited past agingMs
  const lateLive = enqueue('ollama-model', 'live', 'LATE-LIVE', order);
  await tick();
  occ2();
  await Promise.all([oldBg, lateLive]);
  h.check('LANE-08 a background job that has waited past agingMs goes before a newly arrived live job', order.join(',') === 'OLD-BG,LATE-LIVE', order.join(','));

  // LANE-09 injected pressure check defers at enqueue and at grant.
  reset();
  let pressured = true;
  const e1 = await acquireHeavySlot('render', { owner: 'p', pressureCheck: () => pressured, rssCeilingMb: 0 }).then(() => null, (e) => e);
  pressured = false;
  const blocker = await acquireHeavySlot('render', { owner: 'blocker', rssCeilingMb: 0 });
  const waiting = acquireHeavySlot('sd-raster', { owner: 'w', pressureCheck: () => pressured, rssCeilingMb: 0 }).then(() => null, (e) => e);
  await tick();
  pressured = true;
  blocker();
  const e2 = await waiting;
  h.check('LANE-09 an injected pressure check rejects at enqueue AND at grant with MEMORY_PRESSURE_DEFERRED',
    e1 instanceof HeavySlotPressureDeferredError && e1.at === 'enqueue' && e2 instanceof HeavySlotPressureDeferredError && e2.at === 'grant' && e2.code === 'MEMORY_PRESSURE_DEFERRED' && heavySlotState().occupant === null,
    `${e1?.at}/${e2?.at}`);

  // LANE-10 inference-scheduler coordination: the lane of a scheduled inference is exposed to the slot, so
  // a LIVE voice inference (slot 'ollama-model' + scheduler 'live') is admitted ahead of queued background
  // renders — exactly the arbitration ollama-local-provider.ts now performs (lane: priority ?? 'live').
  reset();
  order = [];
  const render = await acquireHeavySlot('render', { owner: 'blender-render', rssCeilingMb: 0, lane: 'background' });
  const bgQueue = [enqueue('render', 'background', 'queued-render-A', order, 10), enqueue('diffusion-preview', 'background', 'queued-ltx-B', order, 10)];
  await tick();
  const voice = (async () => {
    const lane = heavySlotLaneForInference('live');
    const release: HeavySlotRelease = await acquireHeavySlot('ollama-model', { owner: 'voice-turn', lane, rssCeilingMb: 0, evictIdleOllamaModel: noEvict });
    try { await runScheduledInference('live', async () => { order.push('voice-turn'); }); }
    finally { release({ residencyConfirmed: true }); }
  })();
  await tick();
  const queuedBehind = heavySlotFairnessStats().waitingByLane;
  render();
  await Promise.all([...bgQueue, voice]);
  h.check('LANE-10 a live voice inference waiting for the slot is admitted ahead of queued background renders',
    order[0] === 'voice-turn' && order.includes('queued-render-A') && order.includes('queued-ltx-B') && queuedBehind.live === 1 && queuedBehind.background === 2,
    `order=${order.join(',')} queued=${JSON.stringify(queuedBehind)}`);
  h.check('LANE-11 heavySlotLaneForInference maps both scheduler lanes onto slot lanes', heavySlotLaneForInference('live') === 'live' && heavySlotLaneForInference('background') === 'background', 'live→live, background→background');

  // LANE-12 the REAL provider path: runOllamaLocalReasoning (default priority 'live') against a stub Ollama
  // HTTP server, while a background render holds the slot and two more background renders are queued.
  reset();
  order = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/generate') { order.push('voice-turn(provider)'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ response: 'ok', done: true, done_reason: 'stop' })); return; }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ models: [] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  process.env.SOLOMON_OLLAMA_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SOLOMON_HEAVY_SLOT_ACQUIRE_DEADLINE_MS = '5000';
  const renderHold = await acquireHeavySlot('render', { owner: 'blender-render', rssCeilingMb: 0 });
  const queuedRenders = [enqueue('render', 'background', 'queued-render-A', order, 10), enqueue('sd-raster', 'background', 'queued-sd-B', order, 10)];
  await tick();
  const providerTurn = runOllamaLocalReasoning('hello', { model: 'qwen3:0.6b', timeoutMs: 3000 });
  await tick(20);
  const waitingLanes = heavySlotFairnessStats().waitingByLane;
  renderHold();
  const turn = await providerTurn;
  await Promise.all(queuedRenders);
  server.close();
  h.check('LANE-12 ollama-local-provider passes its lane to the slot: a real live turn is served before queued background renders',
    turn.ok && order[0] === 'voice-turn(provider)' && waitingLanes.live === 1 && waitingLanes.background === 2,
    `ok=${turn.ok} order=${order.join(',')} waiting=${JSON.stringify(waitingLanes)}`);

  // LANE-13..17 the idle warm model is evicted only for a job that needs its RAM. A small job that merely
  // serializes through the slot (needsIdleModelEviction → false) is granted with the model left warm; a
  // GB-class render (no check) still evicts it; the check is asked at GRANT time, never at enqueue.
  reset();
  let evictions = 0;
  const countingEvict = async () => { evictions += 1; return { verified: true, found: ['chat'], released: ['chat'], failed: [] }; };
  markOllamaModelIdleResident();
  const small = await acquireHeavySlot('ffmpeg-encode', { owner: 'small-encode', evictIdleOllamaModel: countingEvict, needsIdleModelEviction: () => false, rssCeilingMb: 0 });
  const smallHeld = heavySlotState().occupant === 'ffmpeg-encode';
  small();
  h.check('LANE-13 a small job that fits beside the idle model gets the slot WITHOUT evicting it (the model stays warm)',
    smallHeld && evictions === 0 && heavySlotState().idleOllamaResident, `evictions=${evictions} idleResident=${heavySlotState().idleOllamaResident}`);

  const gbRender = await acquireHeavySlot('render', { owner: 'blender-2200', evictIdleOllamaModel: countingEvict, rssCeilingMb: 0 });
  h.check('LANE-14 a GB-class render still evicts the idle model before it is granted', evictions === 1 && !heavySlotState().idleOllamaResident,
    `evictions=${evictions} idleResident=${heavySlotState().idleOllamaResident}`);
  gbRender();

  reset();
  evictions = 0;
  let asked = 0;
  let needsRam = true; // what the budget would say while a render runs; a voice turn changes it before the grant
  const voiceHold = await acquireHeavySlot('ollama-model', { owner: 'voice-turn', lane: 'live', evictIdleOllamaModel: countingEvict, rssCeilingMb: 0 });
  const queuedSmall = acquireHeavySlot('ffmpeg-encode', { owner: 'queued-encode', evictIdleOllamaModel: countingEvict, rssCeilingMb: 0, needsIdleModelEviction: () => { asked += 1; return needsRam; } });
  await tick();
  const askedWhileQueued = asked;
  needsRam = false;
  voiceHold({ residencyConfirmed: true }); // the chat model is now warm and idle, and the queued encode is granted next
  (await queuedSmall)();
  h.check('LANE-15 the eviction check runs at grant time (after the voice turn left the model warm), not at enqueue',
    askedWhileQueued === 0 && asked === 1 && evictions === 0 && heavySlotState().idleOllamaResident, `askedWhileQueued=${askedWhileQueued} asked=${asked} evictions=${evictions}`);

  const needy = await acquireHeavySlot('browser', { owner: 'needs-ram', evictIdleOllamaModel: countingEvict, needsIdleModelEviction: () => true, rssCeilingMb: 0 });
  h.check('LANE-16 a small job whose check says it needs the RAM still evicts', evictions === 1 && !heavySlotState().idleOllamaResident, `evictions=${evictions}`);
  needy();

  markOllamaModelIdleResident();
  const broken = await acquireHeavySlot('ffmpeg-encode', { owner: 'broken-check', evictIdleOllamaModel: countingEvict, needsIdleModelEviction: () => { throw new Error('budget unreadable'); }, rssCeilingMb: 0 });
  h.check('LANE-17 a check that throws falls back to evicting (the historical behavior), never to co-residency', evictions === 2 && !heavySlotState().idleOllamaResident, `evictions=${evictions}`);
  broken();
  // LANE-18/19 the provider claims its slot position BEFORE model-load admission probes, so a REFUSED load
  // must give that position back: return without waiting for the slot, leave no live waiter queued behind
  // a render, and on a free slot release the hold it was granted at once without claiming residency.
  // gemma4:e2b is on the default load denylist and the stub reports nothing resident to fall back to.
  reset();
  order = [];
  let generateCalls = 0;
  const refuseServer = createServer((req, res) => {
    if (req.url === '/api/generate') generateCalls += 1;
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ models: [] }));
  });
  await new Promise<void>((r) => refuseServer.listen(0, '127.0.0.1', () => r()));
  process.env.SOLOMON_OLLAMA_ENDPOINT = `http://127.0.0.1:${(refuseServer.address() as AddressInfo).port}`;
  const refuseHold = await acquireHeavySlot('render', { owner: 'blender-render', rssCeilingMb: 0 });
  const queuedBehindRender = enqueue('render', 'background', 'queued-render-C', order, 5);
  const refusedWhileHeld = await Promise.race([runOllamaLocalReasoning('hello', { model: 'gemma4:e2b', timeoutMs: 3000 }), tick(2000).then(() => null)]);
  const waitingAfterRefusal = heavySlotFairnessStats().waitingByLane;
  refuseHold();
  // Bounded: a claim that was never withdrawn would take the slot here and hold it forever.
  await Promise.race([queuedBehindRender, tick(2000)]);
  h.check('LANE-18 a refused load withdraws its claimed slot position: it returns while a render still holds the slot and leaves no live waiter queued',
    refusedWhileHeld !== null && !refusedWhileHeld.ok && /gemma4:e2b/.test(refusedWhileHeld.error ?? '') && waitingAfterRefusal.live === 0 && waitingAfterRefusal.background === 1 && order.join(',') === 'queued-render-C' && generateCalls === 0,
    `ok=${refusedWhileHeld?.ok} error=${refusedWhileHeld?.error} waiting=${JSON.stringify(waitingAfterRefusal)} order=${order.join(',')} generate=${generateCalls}`);

  reset();
  const refusedOnFreeSlot = await runOllamaLocalReasoning('hello', { model: 'gemma4:e2b', timeoutMs: 3000 });
  await tick();
  const slotAfterRefusal = heavySlotState();
  refuseServer.close();
  h.check('LANE-19 a refused load on a free slot releases the hold it was granted, without claiming the model is resident',
    !refusedOnFreeSlot.ok && slotAfterRefusal.fairness.grantsByLane.live === 1 && slotAfterRefusal.occupant === null && !slotAfterRefusal.idleOllamaResident && generateCalls === 0,
    `ok=${refusedOnFreeSlot.ok} liveGrants=${slotAfterRefusal.fairness.grantsByLane.live} occupant=${slotAfterRefusal.occupant} idleResident=${slotAfterRefusal.idleOllamaResident} generate=${generateCalls}`);

  __setHeavySlotRssReaderForTests(null);
  __resetHeavySlotManager();
  h.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
