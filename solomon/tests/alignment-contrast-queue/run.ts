// THE CONTRAST RUNS WHEN THE BOX CAN ACTUALLY DO IT.
//
// Inline, this could almost never finish: ollama-local-provider clamps every request to 9s while
// memory pressure is on, and on an 8 GB box with the primary model resident that is the normal
// state during a turn — so a cold contrast model needing 22-27s was guaranteed to come back
// empty. Measured in-server: 13.2s spent, "local-error:Ollama request timed out", no marker.
//
// The work is not urgent — a contrast marker is for REVIEW — so the turn enqueues and returns,
// and the queue drains when the interactive lane goes quiet, yielding the same way background
// production builds already do. These checks pin the four properties that stop a background
// queue becoming its own problem on this hardware.

import {
  enqueueContrast, drainContrastQueue, contrastQueueDepth, __resetContrastQueue, CONTRAST_QUEUE_MAX,
  CONTRAST_RETRY_MS,
} from '../../server/src/runtime/alignment-contrast-queue.js';

process.env.SOLOMON_CONTRAST_MODEL = 'test-contrast-model';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

const job = (n: number) => ({ conversationId: `c-${n}`, question: `question ${n}`, primaryAnswer: `answer ${n}` });
const comparedRun = (async () => ({
  status: 'COMPARED', model: 'test-contrast-model', advisory: true, reason: 'ok',
  reading: { marker: 'MODEL_SHAPED', advisory: true, summary: 's', deltas: [{ kind: 'CLAIM', detail: 'd', evidence: { aligned: ['1'], contrast: ['2'] } }] },
})) as any;

async function main(): Promise<void> {
  console.log('\n=== ALIGNMENT CONTRAST QUEUE ===\n');

  // ── Enqueue is free and never runs anything ─────────────────────────────────
  __resetContrastQueue();
  let ranDuringEnqueue = false;
  enqueueContrast(job(1), { run: (async () => { ranDuringEnqueue = true; }) as any });
  check('ACQ-01', contrastQueueDepth() === 1 && ranDuringEnqueue === false,
    'enqueue stores the job and spawns nothing — the turn pays nothing');
  check('ACQ-02', enqueueContrast({ conversationId: 'x', question: '', primaryAnswer: 'a' }) === false
    && enqueueContrast({ conversationId: 'x', question: 'q', primaryAnswer: '  ' }) === false,
    'an empty question or answer is not queued');

  // ── Disarmed: nothing accumulates for a lane that can never run ─────────────
  const armed = process.env.SOLOMON_CONTRAST_MODEL;
  delete process.env.SOLOMON_CONTRAST_MODEL;
  __resetContrastQueue();
  check('ACQ-03', enqueueContrast(job(1)) === false && contrastQueueDepth() === 0,
    'with the lane disarmed nothing is queued — no pile of jobs that can never run');
  check('ACQ-04', (await drainContrastQueue()).stoppedBecause === 'disarmed',
    'and a drain says so rather than silently doing nothing');
  process.env.SOLOMON_CONTRAST_MODEL = armed;

  // ── IT YIELDS ───────────────────────────────────────────────────────────────
  __resetContrastQueue();
  for (let n = 1; n <= 3; n++) enqueueContrast(job(n));
  let ranWhileBusy = 0;
  const busyDrain = await drainContrastQueue({
    busy: () => true, underPressure: () => false,
    run: (async () => { ranWhileBusy++; return { status: 'COMPARED' }; }) as any,
  });
  check('ACQ-05', ranWhileBusy === 0 && busyDrain.stoppedBecause === 'interactive-busy' && contrastQueueDepth() === 3,
    'a busy interactive lane means nothing runs and nothing is lost — the operator always wins');

  // The check is BEFORE EVERY JOB, not once: a drain that began quiet must stop mid-queue.
  __resetContrastQueue();
  for (let n = 1; n <= 4; n++) enqueueContrast(job(n));
  let calls = 0;
  let busyNow = false;
  const interrupted = await drainContrastQueue({
    busy: () => busyNow, underPressure: () => false,
    run: (async () => { calls++; if (calls === 2) busyNow = true; return { status: 'CONTRAST_FAILED' }; }) as any,
  });
  check('ACQ-06', calls === 2 && interrupted.stoppedBecause === 'interactive-busy' && contrastQueueDepth() === 2,
    `the drain stops mid-queue the moment a turn starts (${calls} ran, ${contrastQueueDepth()} left)`);

  // ── Memory pressure stops it too ────────────────────────────────────────────
  __resetContrastQueue();
  enqueueContrast(job(1));
  const pressured = await drainContrastQueue({
    busy: () => false, underPressure: () => true,
    run: (async () => { throw new Error('must not run under pressure'); }) as any,
  });
  check('ACQ-07', pressured.stoppedBecause === 'memory-pressure' && contrastQueueDepth() === 1,
    'pressure defers the work and keeps it queued for later');

  // ── IT IS BOUNDED, dropping the OLDEST ──────────────────────────────────────
  __resetContrastQueue();
  for (let n = 1; n <= CONTRAST_QUEUE_MAX + 5; n++) enqueueContrast(job(n));
  check('ACQ-08', contrastQueueDepth() === CONTRAST_QUEUE_MAX,
    `the queue is capped at ${CONTRAST_QUEUE_MAX} rather than growing without limit`);
  const seen: string[] = [];
  await drainContrastQueue({
    busy: () => false, underPressure: () => false,
    run: (async (i: any) => { seen.push(i.question); return { status: 'CONTRAST_FAILED' }; }) as any,
  });
  check('ACQ-09', seen[0] === `question 6` && !seen.includes('question 1'),
    `the OLDEST were dropped, not the newest (first surviving: ${seen[0]})`);

  // ── IT NEVER OVERLAPS ───────────────────────────────────────────────────────
  __resetContrastQueue();
  for (let n = 1; n <= 3; n++) enqueueContrast(job(n));
  let concurrent = 0;
  let peak = 0;
  const slow = drainContrastQueue({
    busy: () => false, underPressure: () => false,
    run: (async () => {
      concurrent++; peak = Math.max(peak, concurrent);
      await new Promise((r) => setTimeout(r, 10));
      concurrent--; return { status: 'CONTRAST_FAILED' };
    }) as any,
  });
  const second = await drainContrastQueue({ busy: () => false, underPressure: () => false, run: comparedRun });
  await slow;
  check('ACQ-10', peak === 1, `only one contrast runs at a time (peak ${peak})`);
  check('ACQ-11', second.stoppedBecause === 'already-draining' && second.ran === 0,
    'a second drain refuses rather than racing the first');

  // ── A COMPARED result is recorded ───────────────────────────────────────────
  __resetContrastQueue();
  enqueueContrast(job(7));
  const written: any[] = [];
  const done = await drainContrastQueue({
    busy: () => false, underPressure: () => false, run: comparedRun,
    record: ((rec: any) => { written.push(rec); return true; }) as any,
  });
  check('ACQ-12', done.ran === 1 && done.compared === 1 && done.recorded === 1,
    `a comparison is run and recorded (${done.ran}/${done.compared}/${done.recorded})`);
  check('ACQ-13', written[0]?.marker === 'MODEL_SHAPED' && written[0]?.advisory === true
    && written[0]?.question === 'question 7',
    'the recorded marker carries the reading and stays advisory');

  // ── IT FORGETS FAILURES ─────────────────────────────────────────────────────
  __resetContrastQueue();
  enqueueContrast(job(8));
  const failed = await drainContrastQueue({
    busy: () => false, underPressure: () => false,
    run: (async () => { throw new Error('model crashed'); }) as any,
  });
  check('ACQ-14', failed.ran === 1 && contrastQueueDepth() === 0,
    'a job that throws is dropped, not retried against the pressure that broke it');
  check('ACQ-15', failed.compared === 0 && failed.recorded === 0,
    'and nothing is recorded for it — a failure is never a marker');

  // ── DEFERRED WORK COMES BACK ────────────────────────────────────────────────
  // The idle event fires once per busy->idle transition. Without a retry, a job deferred at that
  // instant waits for a next turn that may never come — the queue just goes quiet holding work.
  // Observed live before this: turn returned in 796ms, queue armed, 75 seconds of silence, no
  // marker, because the one idle event landed while pressure was still on.
  __resetContrastQueue();
  enqueueContrast(job(9));
  let pressureOn = true;
  let attempts = 0;
  const first = await drainContrastQueue({
    busy: () => false, underPressure: () => pressureOn, retryMs: 20,
    run: (async () => { attempts++; return { status: 'COMPARED', model: 'm', advisory: true, reason: 'ok', reading: { marker: 'ALIGNED', advisory: true, summary: 's', deltas: [] } }; }) as any,
    record: (() => true) as any,
  });
  check('ACQ-16', first.stoppedBecause === 'memory-pressure' && attempts === 0 && contrastQueueDepth() === 1,
    'deferred under pressure: nothing ran and the job is still queued');

  pressureOn = false;
  await new Promise((r) => setTimeout(r, 120));
  check('ACQ-17', attempts === 1 && contrastQueueDepth() === 0,
    `the retry fired on its own once pressure cleared — no further turn required (${attempts} run, ${contrastQueueDepth()} left)`);

  check('ACQ-18', CONTRAST_RETRY_MS >= 10_000 && CONTRAST_RETRY_MS <= 120_000,
    `the retry interval is neither a busy-loop nor a never (${CONTRAST_RETRY_MS / 1000}s)`);

  // A FAILED job is still dropped — the retry is for deferral, not for failure.
  __resetContrastQueue();
  enqueueContrast(job(10));
  let failCalls = 0;
  await drainContrastQueue({
    busy: () => false, underPressure: () => false, retryMs: 20,
    run: (async () => { failCalls++; throw new Error('model crashed'); }) as any,
  });
  await new Promise((r) => setTimeout(r, 120));
  check('ACQ-19', failCalls === 1 && contrastQueueDepth() === 0,
    'a failure is still dropped and never retried — the retry exists for deferral only');

  __resetContrastQueue();
  console.log(`\n=== ALIGNMENT CONTRAST QUEUE: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
