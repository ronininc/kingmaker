// HEAVY PREEMPTION HINT + EXTERNAL BUDGET JOBS — proof for the two 8 GB leftovers in
// server/src/runtime/heavy-job-admission.ts:
//   • the OPT-IN preemption hint: a background job that declared itself `preemptible` gets an AbortSignal
//     that fires when a LIVE job has waited behind it longer than N ms. Proven on both live paths — the
//     real voice shape (acquireHeavySlot lane 'live', how ollama-local-provider takes the slot, seen by the
//     watchdog) and a live admitHeavyJob request (its own per-request timer). It is a HINT: nothing is
//     killed, a job that ignores it keeps the slot, a non-preemptible job is never signalled, and a
//     negative threshold disables it.
//   • external jobs: another process on this device (the sovereign worker) reports its admitted jobs into
//     this process's budget; they count in every plan and expire on their TTL.
// Hermetic: injected budget/pressure/residency readers, a stub eviction, no Ollama, no Blender.
//
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/heavy-preemption-hint/run.ts
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  admitHeavyJob,
  armPreemptTimer,
  heavyJobAdmissionState,
  heavyJobPreemptions,
  reportExternalHeavyJobs,
  subscribeHeavyJobLedger,
  HeavyJobPreemptedError,
  EIGHT_GB_M3_PROFILE,
  __resetHeavyJobAdmission,
  __setHeavyJobAdmissionDepsForTests,
  type HeavyAdmission,
} from '../../server/src/runtime/heavy-job-admission.js';
import { acquireHeavySlot, heavySlotState, __resetHeavySlotManager, __setHeavySlotRssReaderForTests } from '../../server/src/runtime/heavy-slot-manager.js';
import { __resetMemoryPressureGuardrail } from '../../server/src/runtime/memory-pressure-guardrail.js';

const h = createResultsHarness('HEAVY PREEMPTION HINT + EXTERNAL BUDGET JOBS');
h.start();

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const noEvict = async () => ({ verified: true, found: [] as string[], released: [] as string[], failed: [] as string[] });

function reset(): void {
  __resetHeavySlotManager();
  __resetHeavyJobAdmission();
  __resetMemoryPressureGuardrail();
  __setHeavySlotRssReaderForTests(() => 100);
  __setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => false,
    readAvailableMb: () => 6000,
    budget: () => EIGHT_GB_M3_PROFILE,
    residentModels: () => ({ pinnedMb: 881, evictableMb: 0 }),
    acquireSlot: (kind, opts) => acquireHeavySlot(kind, { ...opts, evictIdleOllamaModel: noEvict, rssCeilingMb: 0 }),
  });
}

/** A background render that holds the slot until `stopAfterMs`, or until its preemptSignal fires when it honours it. */
async function holdRender(owner: string, opts: { preemptible: boolean; honour: boolean; stopAfterMs: number }): Promise<{ admission: HeavyAdmission; done: Promise<{ preempted: boolean; heldMs: number }> }> {
  const admission = await admitHeavyJob({ kind: 'render', owner, preemptible: opts.preemptible, maxHoldMs: 30_000 });
  if (!admission.admitted) throw new Error(`render not admitted: ${admission.reason}`);
  const started = Date.now();
  const done = new Promise<{ preempted: boolean; heldMs: number }>((resolve) => {
    let finished = false;
    const finish = (preempted: boolean): void => {
      if (finished) return;
      finished = true;
      admission.release();
      resolve({ preempted, heldMs: Date.now() - started });
    };
    setTimeout(() => finish(false), opts.stopAfterMs);
    if (opts.honour && admission.preemptSignal) admission.preemptSignal.addEventListener('abort', () => finish(true), { once: true });
  });
  return { admission, done };
}

/** The live voice turn's real shape: the heavy slot taken directly on the live lane. */
async function liveVoiceTurn(): Promise<number> {
  const queuedAt = Date.now();
  const release = await acquireHeavySlot('ollama-model', { owner: 'voice-turn', lane: 'live', deadlineMs: 8_000, evictIdleOllamaModel: noEvict, rssCeilingMb: 0 });
  const waited = Date.now() - queuedAt;
  release();
  return waited;
}

async function main(): Promise<void> {
  // PRE-01 the voice path (acquireHeavySlot lane 'live') preempts an opted-in background render via the watchdog.
  reset();
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '120';
  const r1 = await holdRender('render:preemptible', { preemptible: true, honour: true, stopAfterMs: 3_000 });
  const signal1 = r1.admission.admitted ? r1.admission.preemptSignal : null;
  const waited1 = await liveVoiceTurn();
  const out1 = await r1.done;
  const ev1 = heavyJobPreemptions()[0];
  h.check('PRE-01 a live voice turn (acquireHeavySlot lane live) waiting past 120ms signals the preemptible render; the render yields and the turn is served well before the render would have finished',
    signal1 !== null && signal1.aborted && signal1.reason instanceof HeavyJobPreemptedError && out1.preempted && waited1 >= 120 && waited1 < 1_500 && ev1?.preemptedOwner === 'render:preemptible' && ev1.liveOwner === 'live-slot-waiter' && ev1.liveWaitedMs >= 120 && heavyJobAdmissionState().stats.preempted === 1,
    `live waited ${waited1}ms; render held ${out1.heldMs}ms of its 3000ms; event=${JSON.stringify(ev1)}`);

  // PRE-02a the per-request timer never fires before its threshold on the clock it reports: a timer that fires
  // early (setTimeout can run ~1 ms ahead of Date.now) re-arms for the remainder instead of signalling.
  {
    let clock = 1_000;
    const queue: Array<{ fn: () => void; delay: number }> = [];
    const fired: number[] = [];
    armPreemptTimer(60, () => clock, (w) => fired.push(w), (fn, delay) => queue.push({ fn, delay }));
    const first = queue.shift()!;
    clock += 59; first.fn(); // the timer ran 1 ms early
    const rearm = queue.shift();
    clock += 1; rearm?.fn();
    h.check('PRE-02a an early timer re-arms for the remainder instead of preempting before the threshold',
      first.delay === 60 && rearm?.delay === 1 && fired.length === 1 && fired[0] === 60 && queue.length === 0,
      `first delay ${first.delay}, re-arm ${rearm?.delay}, fired ${JSON.stringify(fired)}`);
  }

  // PRE-02 a live admitHeavyJob request uses its own per-request threshold (preemptAfterMs).
  reset();
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '-1'; // watchdog off: only the request's own timer can fire
  const r2 = await holdRender('render:preemptible-2', { preemptible: true, honour: true, stopAfterMs: 3_000 });
  const t2 = Date.now();
  const live2 = await admitHeavyJob({ kind: 'ollama-model', owner: 'live-admission', lane: 'live', preemptAfterMs: 60, waitDeadlineMs: 5_000 });
  const waited2 = Date.now() - t2;
  if (live2.admitted) live2.release();
  const out2 = await r2.done;
  const ev2 = heavyJobPreemptions()[0];
  h.check('PRE-02 a live admitHeavyJob request with preemptAfterMs:60 signals the preemptible holder (named as the live owner)',
    live2.admitted && out2.preempted && ev2?.liveOwner === 'live-admission' && ev2.liveWaitedMs >= 60 && waited2 < 1_500,
    `live admitted after ${waited2}ms; event=${JSON.stringify(ev2)}`);

  // PRE-03 a render that did NOT opt in is never signalled — the live turn waits for it to finish.
  reset();
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '80';
  const r3 = await holdRender('render:not-preemptible', { preemptible: false, honour: true, stopAfterMs: 450 });
  const waited3 = await liveVoiceTurn();
  const out3 = await r3.done;
  h.check('PRE-03 opt-in only: a non-preemptible render gets no signal (preemptSignal null) and the live turn waits for it to finish',
    r3.admission.admitted && r3.admission.preemptSignal === null && !out3.preempted && waited3 >= 400 && heavyJobAdmissionState().stats.preempted === 0 && heavyJobPreemptions().length === 0,
    `live waited ${waited3}ms; render held ${out3.heldMs}ms; preempted=${heavyJobAdmissionState().stats.preempted}`);

  // PRE-04 a negative threshold disables the hint entirely.
  reset();
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '-1';
  const r4 = await holdRender('render:disabled', { preemptible: true, honour: true, stopAfterMs: 400 });
  const waited4 = await liveVoiceTurn();
  const out4 = await r4.done;
  h.check('PRE-04 SOLOMON_HEAVY_PREEMPT_AFTER_MS=-1 disables the hint: the opted-in render finishes normally',
    !out4.preempted && waited4 >= 350 && heavyJobAdmissionState().stats.preempted === 0,
    `live waited ${waited4}ms; render preempted=${out4.preempted}`);

  // PRE-05 a hint, never a kill: a preemptible render that ignores the signal keeps the slot until it releases.
  reset();
  process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS = '60';
  const r5 = await holdRender('render:stubborn', { preemptible: true, honour: false, stopAfterMs: 500 });
  const livePromise = liveVoiceTurn();
  await sleep(250);
  const stillHeld = heavySlotState().occupant === 'render' && heavySlotState().occupantOwner === 'render:stubborn';
  const signalled = r5.admission.admitted && r5.admission.preemptSignal?.aborted === true;
  const waited5 = await livePromise;
  await r5.done;
  h.check('PRE-05 the hint never kills: a render that ignores its (fired) signal still holds the slot; the live turn is served only after it releases',
    signalled && stillHeld && waited5 >= 450,
    `signalled=${signalled} stillHeldAt250ms=${stillHeld} live waited ${waited5}ms`);

  // PRE-06 a LIVE job can never be made preemptible (the hint is for background work only).
  reset();
  const live6 = await admitHeavyJob({ kind: 'ollama-model', owner: 'live-preemptible?', lane: 'live', preemptible: true });
  h.check('PRE-06 preemptible is ignored on the live lane (no preemptSignal on a live lease)',
    live6.admitted && live6.preemptSignal === null, live6.admitted ? 'preemptSignal=null' : live6.reason);
  if (live6.admitted) live6.release();
  delete process.env.SOLOMON_HEAVY_PREEMPT_AFTER_MS;

  // EXT-01 an external (worker-reported) job counts in the plan: a job that fits alone now cannot fit beside it.
  reset();
  let ledgerChanges = 0;
  const unsubscribe = subscribeHeavyJobLedger(() => { ledgerChanges += 1; });
  reportExternalHeavyJobs('worker:test-node', [{ kind: 'render', estimatedMb: 3_000, owner: 'blender-job' }], 60_000);
  const ext = heavyJobAdmissionState().external;
  const blocked = await admitHeavyJob({ kind: 'diffusion-preview', estimatedMb: 3_500, owner: 'ltx-preview', waitDeadlineMs: 150 });
  h.check('EXT-01 a worker-reported 3000MB render is in the budget: a 3500MB preview that fits alone (3851MB free) is refused TIMEOUT beside it',
    ext.length === 1 && ext[0].owner === 'external:worker:test-node:blender-job' && ext[0].estimatedMb === 3_000 && !blocked.admitted && blocked.state === 'TIMEOUT' && ledgerChanges >= 1,
    !blocked.admitted ? `${blocked.state}: ${blocked.reason.slice(0, 140)}` : 'admitted?!');

  // EXT-02 clearing the report frees the budget; the same job is admitted.
  reportExternalHeavyJobs('worker:test-node', []);
  const admittedAfterClear = await admitHeavyJob({ kind: 'diffusion-preview', estimatedMb: 3_500, owner: 'ltx-preview', waitDeadlineMs: 150 });
  h.check('EXT-02 an empty report clears the worker: the same 3500MB preview is admitted',
    admittedAfterClear.admitted && heavyJobAdmissionState().external.length === 0, admittedAfterClear.admitted ? 'admitted' : admittedAfterClear.reason);
  if (admittedAfterClear.admitted) admittedAfterClear.release();

  // EXT-03 a crashed reporter can never inflate the budget forever: reports expire on their TTL.
  reportExternalHeavyJobs('worker:crashed', [{ kind: 'render', estimatedMb: 3_000 }], 60);
  const liveBefore = heavyJobAdmissionState().external.length;
  await sleep(90);
  const liveAfter = heavyJobAdmissionState().external.length;
  const afterTtl = await admitHeavyJob({ kind: 'diffusion-preview', estimatedMb: 3_500, owner: 'ltx-preview', waitDeadlineMs: 150 });
  h.check('EXT-03 an external report expires on its TTL (a crashed worker cannot hold budget forever)',
    liveBefore === 1 && liveAfter === 0 && afterTtl.admitted, `before=${liveBefore} after=${liveAfter}`);
  if (afterTtl.admitted) afterTtl.release();
  unsubscribe();

  __resetHeavyJobAdmission();
  __resetHeavySlotManager();
  __setHeavySlotRssReaderForTests(null);
  h.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
