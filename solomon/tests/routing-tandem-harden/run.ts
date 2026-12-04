#!/usr/bin/env tsx
/**
 * ROUTING-TANDEM-HARDEN — hardening the shared heavy slot + reactive memory-pressure
 * reclaim for SUSTAINED multi-engine tandem under the 8GB ceiling.
 *
 * Proves the CODE headroom this item adds, deterministically and in-process (NO real
 * Ollama, no thrashing host — the scheduler/decision logic only):
 *
 *   1. PINNED FAST TIER EXEMPTION. The reactive memory-pressure reclaim must free the
 *      big resident models but keep the pinned fast/reflex tier (qwen3:0.6b) warm —
 *      evicting it there is the exact voice-thrash the launcher pins it to avoid.
 *        • pinnedFastTierModels() names that tier (default + operator override).
 *        • partitionResidentsForReclaim() never puts a pinned model in the evict set.
 *        • the guardrail's default reclaim keep-list IS that pinned tier.
 *      Fails-before: partitionResidentsForReclaim / pinnedFastTierModels did not exist,
 *      and the guardrail reclaimed EVERY resident model including the pinned one.
 *
 *   2. FIFO FAIRNESS ACROSS ENGINE CLASSES. Mixed ollama-model / render /
 *      diffusion-preview waiters are granted in strict enqueue order — no class is
 *      jumped or starved — and the per-class grant tally + oldest-wait telemetry
 *      reflect it (so a soak can PROVE no class starved). Fails-before: no fairness
 *      telemetry existed to assert it.
 *
 *   3. DETERMINISTIC RSS-CEILING BACKPRESSURE. heavySlotBackpressureDecision() sheds a
 *      new heavy job when live RSS nears the ceiling (headroom <= reserve) OR the queue
 *      is saturated, and a bounded acquire (maxQueueDepth) sheds an over-cap enqueue
 *      with HeavySlotBackpressureError instead of growing the FIFO without bound — while
 *      the already-queued waiters keep their place. Fails-before: neither the decision
 *      function nor the queue bound existed; the queue was unconditionally unbounded.
 *
 * Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/routing-tandem-harden/run.ts
 */
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  acquireHeavySlot,
  heavySlotState,
  heavySlotFairnessStats,
  heavySlotBackpressureDecision,
  HeavySlotBackpressureError,
  DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH,
  DEFAULT_HEAVY_SLOT_RESERVE_MB,
  __resetHeavySlotManager,
  type HeavySlotRelease,
  type OllamaEvictionOutcome,
} from '../../server/src/runtime/heavy-slot-manager.ts';
import {
  pinnedFastTierModels,
  partitionResidentsForReclaim,
  DEFAULT_PINNED_FAST_MODEL,
  SOLOMON_PINNED_FAST_MODEL_ENV,
} from '../../server/src/runtime/ollama-local-provider.ts';
import {
  memoryPressureReclaimKeepModels,
  reactToMemorySample,
  DEFAULT_THRESHOLDS,
  __resetMemoryPressureGuardrail,
  type MemorySample,
  type PressureHandlers,
} from '../../server/src/runtime/memory-pressure-guardrail.ts';

const h = createResultsHarness('ROUTING-TANDEM-HARDEN — heavy-slot + pinned-tier reclaim');
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

async function main(): Promise<void> {
  h.start();

  // ── 1. Pinned fast tier exemption ───────────────────────────────────────────────
  const pinned = pinnedFastTierModels({} as NodeJS.ProcessEnv);
  h.check('pinned tier names the reflex model', pinned.includes(DEFAULT_PINNED_FAST_MODEL), `pinnedFastTierModels() = [${pinned.join(', ')}]`);

  const resident = ['qwen3:0.6b', 'llama3.2:3b', 'mistral:7b'];
  const split = partitionResidentsForReclaim(resident, pinnedFastTierModels({} as NodeJS.ProcessEnv));
  h.check(
    'reclaim never evicts the pinned reflex model',
    !split.evict.includes('qwen3:0.6b') && split.kept.includes('qwen3:0.6b'),
    `evict=[${split.evict.join(', ')}] kept=[${split.kept.join(', ')}]`,
  );
  h.check(
    'reclaim DOES target the big resident models',
    split.evict.includes('llama3.2:3b') && split.evict.includes('mistral:7b'),
    `evict=[${split.evict.join(', ')}]`,
  );

  // Empty keep-list = full reclaim (the deliberate heavy-slot render path) is unchanged.
  const fullSplit = partitionResidentsForReclaim(resident, []);
  h.check('empty keep-list is a full reclaim', fullSplit.evict.length === 3 && fullSplit.kept.length === 0, `evict count=${fullSplit.evict.length}`);

  // Operator override REPLACES the default set.
  const overridden = pinnedFastTierModels({ [SOLOMON_PINNED_FAST_MODEL_ENV]: 'gemma:2b, qwen3:1.7b' } as unknown as NodeJS.ProcessEnv);
  h.check(
    'operator override replaces the pinned set',
    overridden.includes('gemma:2b') && overridden.includes('qwen3:1.7b') && !overridden.includes(DEFAULT_PINNED_FAST_MODEL),
    `override = [${overridden.join(', ')}]`,
  );

  // The guardrail's default reclaim keep-list IS the pinned tier.
  const keep = memoryPressureReclaimKeepModels({} as NodeJS.ProcessEnv);
  h.check('guardrail reclaim spares the pinned tier', keep.includes(DEFAULT_PINNED_FAST_MODEL), `keepModels = [${keep.join(', ')}]`);

  // Regression: reactToMemorySample still fires reclaim + defer under REAL pressure, and
  // no-ops when healthy (my change only altered WHICH models the DEFAULT reclaim spares).
  __resetMemoryPressureGuardrail();
  let reclaimed = 0;
  let deferred = 0;
  const spy: PressureHandlers = {
    releaseResidency: async () => { reclaimed += 1; },
    deferHeavyJobs: () => { deferred += 1; },
  };
  const lowRam: MemorySample = { freeBytes: 200 * MiB, totalBytes: 8 * GiB, swapUsedBytes: 0, swapTotalBytes: 2 * GiB };
  const healthy: MemorySample = { freeBytes: 3 * GiB, totalBytes: 8 * GiB, swapUsedBytes: 0, swapTotalBytes: 2 * GiB };
  const underPressure = await reactToMemorySample(lowRam, spy, DEFAULT_THRESHOLDS);
  const noPressure = await reactToMemorySample(healthy, spy, DEFAULT_THRESHOLDS);
  h.check('pressure still fires reclaim + defer', underPressure.pressure && reclaimed === 1 && deferred === 1, `reclaimed=${reclaimed} deferred=${deferred}`);
  h.check('healthy sample is a strict no-op', !noPressure.pressure && reclaimed === 1 && deferred === 1, 'no extra reclaim/defer');
  __resetMemoryPressureGuardrail();

  // ── 2. FIFO fairness across engine classes ──────────────────────────────────────
  __resetHeavySlotManager();
  const seen: string[] = [];
  // Hold the slot with a render (release of a render never marks an idle model, so this
  // isolates the ORDERING invariant from the idle-eviction detour).
  const rel0 = await acquireHeavySlot('render', { owner: 'r0' });
  // Enqueue a mix behind it — order: ollama, render, diffusion.
  const g1 = acquireHeavySlot('ollama-model', { owner: 'a1' });
  const g2 = acquireHeavySlot('render', { owner: 'r2' });
  const g3 = acquireHeavySlot('diffusion-preview', { owner: 'd3' });

  const queued = heavySlotState();
  const fair0 = heavySlotFairnessStats();
  h.check('all three mixed-class waiters are queued', queued.queueLength === 3, `queueLength=${queued.queueLength}`);
  h.check('oldest waiter is the FIFO head (ollama-model)', fair0.oldestWaitKind === 'ollama-model' && fair0.waitingByKind.render === 1, `oldest=${fair0.oldestWaitKind}`);

  // Drain in order. Release the ollama occupant WITHOUT confirming residency so no idle
  // model lingers to trigger an eviction detour — the point here is pure FIFO order.
  rel0();
  const r1: HeavySlotRelease = await g1; seen.push('a1'); r1({ residencyConfirmed: false });
  const r2: HeavySlotRelease = await g2; seen.push('r2'); r2();
  const r3: HeavySlotRelease = await g3; seen.push('d3'); r3();

  h.check('waiters granted in strict enqueue order (no class starved)', seen.join(',') === 'a1,r2,d3', `grant order = [${seen.join(', ')}]`);
  const fair1 = heavySlotFairnessStats();
  h.check(
    'per-class grant tally reflects every class served',
    fair1.grantsByKind.render === 2 && fair1.grantsByKind['ollama-model'] === 1 && fair1.grantsByKind['diffusion-preview'] === 1,
    `grants = ${JSON.stringify(fair1.grantsByKind)}`,
  );
  h.check('queue fully drained after tandem burst', fair1.queueDepth === 0 && heavySlotState().occupant === null, 'queueDepth=0, slot free');

  // ── 3. Deterministic RSS-ceiling backpressure ───────────────────────────────────
  const okDecision = heavySlotBackpressureDecision({ rssMb: 4000, ceilingMb: 8192, queueDepth: 1, reserveMb: DEFAULT_HEAVY_SLOT_RESERVE_MB });
  h.check('healthy RSS + short queue admits', !okDecision.shed && okDecision.reason === 'ok', `decision=${JSON.stringify(okDecision)}`);

  const nearCeiling = heavySlotBackpressureDecision({ rssMb: 7200, ceilingMb: 8192, queueDepth: 0, reserveMb: DEFAULT_HEAVY_SLOT_RESERVE_MB });
  h.check('RSS near the ceiling sheds even with an empty queue', nearCeiling.shed && nearCeiling.reason === 'rss-near-ceiling', `headroom=${nearCeiling.headroomMb} reason=${nearCeiling.reason}`);

  const saturated = heavySlotBackpressureDecision({ rssMb: 3000, ceilingMb: 8192, queueDepth: DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH, reserveMb: DEFAULT_HEAVY_SLOT_RESERVE_MB });
  h.check('a saturated queue sheds even with RSS headroom', saturated.shed && saturated.reason === 'queue-saturated', `queueDepth=${DEFAULT_HEAVY_SLOT_MAX_QUEUE_DEPTH} reason=${saturated.reason}`);

  // Bounded acquire: shed an over-cap enqueue WITHOUT dropping the already-queued waiters.
  __resetHeavySlotManager();
  const relHold = await acquireHeavySlot('render', { owner: 'hold' });
  const w1 = acquireHeavySlot('render', { owner: 'w1', maxQueueDepth: 2 });
  const w2 = acquireHeavySlot('render', { owner: 'w2', maxQueueDepth: 2 });
  h.check('queue filled to the configured cap', heavySlotState().queueLength === 2, `queueLength=${heavySlotState().queueLength}`);

  let shed: unknown = null;
  try {
    await acquireHeavySlot('render', { owner: 'w3', maxQueueDepth: 2 });
  } catch (err) {
    shed = err;
  }
  h.check(
    'over-cap enqueue is shed as backpressure',
    shed instanceof HeavySlotBackpressureError && (shed as HeavySlotBackpressureError).maxQueueDepth === 2,
    shed instanceof Error ? shed.message : String(shed),
  );
  h.check('shedding a new job never disturbs the queued waiters', heavySlotState().queueLength === 2, `queueLength=${heavySlotState().queueLength}`);

  // The bound is opt-in: with no maxQueueDepth the queue still grows (unchanged behaviour).
  const w4 = acquireHeavySlot('render', { owner: 'w4' });
  h.check('no maxQueueDepth keeps the queue unbounded', heavySlotState().queueLength === 3, `queueLength=${heavySlotState().queueLength}`);

  // Drain everything so the harness leaves no dangling waiter.
  relHold();
  (await w1)();
  (await w2)();
  (await w4)();
  await flush();
  __resetHeavySlotManager();

  h.finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
