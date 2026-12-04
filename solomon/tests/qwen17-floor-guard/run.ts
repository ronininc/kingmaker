// QWEN17-FLOOR-GUARD — qwen3:1.7b is the 8 GB default, but only when loading it will not throttle the Mac.
//
// On a floor-tier host (under 12 GB, the same tier setup uses) every qwen3:1.7b load goes through
// server/src/runtime/floor-model-load-guard.ts. Proven here with FAKE memory probes, a fake heavy-job budget
// and a fake Ollama HTTP server (nothing is pulled or loaded, no real host memory is read):
//   • the pure decision: low headroom / pressure warning or critical / the guardrail's deferral window /
//     growing swap / a heavy job holding the budget each REFUSE with one honest diagnostic line and the
//     qwen3:0.6b fallback; ample headroom ADMITS with the short keep_alive;
//   • 16 GB+ hosts and every other model pass straight through, with no probe read at all;
//   • SOLOMON_QWEN17_ALWAYS=1 skips the guard, =0 never loads it on the floor;
//   • the real wiring: runOllamaLocalReasoning, runOllamaStructuredGeneration, the decision reasoner, the
//     message drafter and the Goose adapter send qwen3:0.6b (refused) or qwen3:1.7b + keep_alive '3m'
//     (admitted) to Ollama, and 16 GB still sends qwen3:1.7b + the chat tier's '30m';
//   • the real heavy-job budget: an admitted render lease blocks the load; releasing it unblocks it.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideFloorModelLoad,
  isFloorTierHost,
  isFloorGuardedModel,
  guardFloorModelLoad,
  recentFloorModelGuardDecisions,
  __setFloorModelGuardDepsForTests,
  __resetFloorModelGuard,
  FLOOR_FALLBACK_MODEL,
  FLOOR_MODEL_KEEP_ALIVE,
  FLOOR_MODEL_MARGIN_BYTES,
  FLOOR_MODEL_MAX_PAGING_BYTES_PER_SECOND,
  QWEN17_ALWAYS_ENV,
  type FloorModelGuardInputs,
} from '../../server/src/runtime/floor-model-load-guard.ts';
import { DEFAULT_THRESHOLDS, parseDarwinAvailableBytes, type MemorySample } from '../../server/src/runtime/memory-pressure-guardrail.ts';
import {
  admitHeavyJob,
  planHeavyJobAgainstCurrentBudget,
  planHeavyJobBudget,
  modelFootprintMb,
  EIGHT_GB_M3_PROFILE,
  __setHeavyJobAdmissionDepsForTests,
  __resetHeavyJobAdmission,
  type BudgetJob,
  type BudgetPlan,
} from '../../server/src/runtime/heavy-job-admission.ts';
import { __resetHeavySlotManager } from '../../server/src/runtime/heavy-slot-manager.ts';
import { __resetMeasuredResidentSizes, DEFAULT_PINNED_FAST_MODEL, listResidentOllamaModels, measuredResidentModelBytes, preloadReasoningModel, runOllamaLocalReasoning, runOllamaStructuredGeneration } from '../../server/src/runtime/ollama-local-provider.ts';
import { reasonDecisionSummary } from '../../server/src/runtime/decision-reasoner.ts';
import { draftShortMessage } from '../../server/src/runtime/message-draft.ts';
import { executeGooseCodegen, GOOSE_DEFAULT_MODEL } from '../../server/src/runtime/goose-codegen-adapter.ts';
import { modelFootprintGb } from '../../server/src/runtime/host-capacity.ts';
import { modelsForRam } from '../../scripts/lib/solomon-ram-tiers.mjs';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
}

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const EIGHT = 8 * GiB;
const SIXTEEN = 16 * GiB;

// Decimal-GB need for qwen3:1.7b when Ollama has not reported its size: the host-capacity estimate + margin.
const NEED_BYTES = modelFootprintGb('qwen3:1.7b') * 1e9 + FLOOR_MODEL_MARGIN_BYTES;

const sampleOf = (availableBytes: number, extra: Partial<MemorySample> = {}): MemorySample => ({
  freeBytes: 200 * MiB, totalBytes: EIGHT, swapUsedBytes: 0, swapTotalBytes: 2 * GiB,
  availableBytes, pressureLevel: 'normal', swapActivityBytesPerSecond: 0, ...extra,
});
const admitPlan = (req: BudgetJob): BudgetPlan => planHeavyJobBudget({ profile: EIGHT_GB_M3_PROFILE, pinnedModelMb: modelFootprintMb('qwen3:0.6b'), evictableModelMb: 0, admitted: [], request: req });

/** Inputs for the pure decision, with probe counters so "no probe was read" is provable. */
function inputs(over: Partial<FloorModelGuardInputs> = {}) {
  const calls = { sample: 0, budget: 0, resident: 0 };
  const input: FloorModelGuardInputs = {
    requested: 'qwen3:1.7b',
    totalBytes: EIGHT,
    env: {},
    sample: async () => { calls.sample += 1; return sampleOf(5 * GiB); },
    pressureDeferred: () => false,
    budget: (req) => { calls.budget += 1; return { plan: admitPlan(req), running: [] }; },
    slotOccupant: () => ({ occupant: null, owner: null }),
    residentModels: async () => { calls.resident += 1; return []; },
    modelSizeBytes: () => undefined,
    ...over,
  };
  return { input, calls };
}

// ── A fake Ollama: records every /api/generate body; /api/ps answers from `resident`. ──
const generated: Array<Record<string, any>> = [];
let resident: string[] = [];
/** Optional /api/ps size + context window per resident model (what a real Ollama reports). */
const residentSizes: Record<string, { size: number; context_length: number }> = {};
let replyText = 'I would keep the plan, subject to the stated conditions. The evidence supports it only in part. Two facts remain open.';
const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const json = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.url === '/api/ps') return json({ models: resident.map((name) => ({ name, ...(residentSizes[name] ?? {}) })) });
    if (req.url === '/api/tags') return json({ models: [{ name: 'qwen3:0.6b' }, { name: 'qwen3:1.7b' }] });
    if (req.url === '/api/generate') {
      const parsed = JSON.parse(body || '{}');
      generated.push(parsed);
      const response = parsed.format ? JSON.stringify({ route: 'ok' }) : replyText;
      return json({ model: parsed.model, response, done: true, done_reason: 'stop', eval_count: 10 });
    }
    res.writeHead(404); res.end();
  });
});

async function main(): Promise<void> {
  // ── 1) tiers and constants ────────────────────────────────────────────────────────────────────────
  check('QG-01 the floor tier is setup\'s floor tier (modelsForRam) for every whole-GB size 2..96',
    Array.from({ length: 95 }, (_, i) => i + 2).every((gbSize) => isFloorTierHost(gbSize * GiB) === (modelsForRam(gbSize).id === 'floor')));
  check('QG-02 a real 8 GiB Mac and an 11 GB box are floor; 12 GB and 16 GB are not',
    isFloorTierHost(EIGHT) && isFloorTierHost(11 * GiB) && !isFloorTierHost(12 * GiB) && !isFloorTierHost(SIXTEEN));
  check('QG-03 the fallback is the pinned reflex model qwen3:0.6b', FLOOR_FALLBACK_MODEL === DEFAULT_PINNED_FAST_MODEL && FLOOR_FALLBACK_MODEL === 'qwen3:0.6b');
  check('QG-04 the safety margin is the guardrail\'s own low-memory floor (640 MiB)', FLOOR_MODEL_MARGIN_BYTES === DEFAULT_THRESHOLDS.minFreeBytes && FLOOR_MODEL_MARGIN_BYTES === 640 * MiB);
  check('QG-04b "swap is growing" is the guardrail\'s own paging threshold (8 MiB/s)', FLOOR_MODEL_MAX_PAGING_BYTES_PER_SECOND === DEFAULT_THRESHOLDS.maxSwapActivityBytesPerSecond);
  check('QG-05 the floor keep_alive is short (3m), not the chat tier\'s 30m', FLOOR_MODEL_KEEP_ALIVE === '3m');
  check('QG-06 quant variants of qwen3:1.7b are guarded; other models are not',
    isFloorGuardedModel('qwen3:1.7b') && isFloorGuardedModel('qwen3:1.7b-q4_K_M') && !isFloorGuardedModel('qwen3:0.6b') && !isFloorGuardedModel('qwen3.5:2b') && !isFloorGuardedModel('qwen3:1.7'));
  check('QG-07 Goose\'s default model is qwen3:1.7b (the guarded one)', GOOSE_DEFAULT_MODEL === 'qwen3:1.7b');

  // The macOS headroom source: vm_stat free + inactive (the same output the guardrail already reads).
  const vmStat = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10000.\nPages active:                             90000.\nPages inactive:                           80000.\nPages speculative:                         3000.\nSwapins:                                      0.\nSwapouts:                                     0.\n';
  check('QG-08 macOS available memory = (Pages free + Pages inactive) × page size from vm_stat', parseDarwinAvailableBytes(vmStat) === (10000 + 80000) * 16384);
  check('QG-09 an unreadable vm_stat yields null (not zero, not a guess)', parseDarwinAvailableBytes('') === null && parseDarwinAvailableBytes('Pages free: 5.') === null);

  // ── 2) the pure decision on 8 GB ─────────────────────────────────────────────────────────────────
  {
    const { input } = inputs();
    const d = await decideFloorModelLoad(input);
    check('QG-10 ample headroom on 8 GB: ADMITTED, qwen3:1.7b, short keep_alive, no diagnostic',
      d.admitted && d.model === 'qwen3:1.7b' && d.reason === 'ADMITTED' && d.keepAlive === '3m' && d.diagnostic === null && d.floorTier, JSON.stringify(d));
    check('QG-11 the need is the model footprint + the margin', Math.abs((d.needBytes ?? 0) - NEED_BYTES) < 1, `${d.needBytes} vs ${NEED_BYTES}`);
  }
  {
    const { input } = inputs({ sample: async () => sampleOf(1.5e9) });
    const d = await decideFloorModelLoad(input);
    const expected = `qwen3:1.7b skipped: only 1.5 GB free, needs ${(NEED_BYTES / 1e9).toFixed(1)} GB — used qwen3:0.6b`;
    check('QG-12 low headroom: refused, falls back to qwen3:0.6b, with the exact one-line diagnostic',
      !d.admitted && d.model === 'qwen3:0.6b' && d.reason === 'LOW_HEADROOM' && d.diagnostic === expected && d.keepAlive === null, `${d.diagnostic}`);
  }
  {
    const { input } = inputs({ sample: async () => sampleOf(NEED_BYTES - 1) });
    const just = await decideFloorModelLoad(input);
    const { input: input2 } = inputs({ sample: async () => sampleOf(NEED_BYTES + 1) });
    const over = await decideFloorModelLoad(input2);
    check('QG-13 the boundary is exact: 1 byte short refuses, 1 byte over admits', !just.admitted && over.admitted);
  }
  {
    const { input } = inputs({ sample: async () => ({ ...sampleOf(5 * GiB), availableBytes: undefined, freeBytes: 1 * GiB }) });
    const d = await decideFloorModelLoad(input);
    check('QG-14 with no page-cache-aware figure the guard falls back to os.freemem and still refuses when short', !d.admitted && d.reason === 'LOW_HEADROOM' && /only 1\.1 GB free/.test(d.diagnostic ?? ''), d.diagnostic ?? '');
  }
  {
    // Measured on an M3 8 GB Mac: qwen3:1.7b resident at 4096 ctx is 1.658 GB; the blob + 1 GB estimate says 2.36 GB.
    const measured = 1.658e9;
    const blob = 1.36e9; // Ollama's on-disk size for qwen3:1.7b → estimate 2.36 GB, need 3.0 GB
    const { input } = inputs({ modelSizeBytes: () => blob, measuredResidentBytes: () => measured, sample: async () => sampleOf(2.4e9) });
    const d = await decideFloorModelLoad(input);
    const { input: estimated } = inputs({ modelSizeBytes: () => blob, sample: async () => sampleOf(2.4e9) });
    const e = await decideFloorModelLoad(estimated);
    check('QG-14b a measured resident size (/api/ps) replaces the estimate: 2.4 GB free admits the 1.66 GB model the estimate refuses',
      d.admitted && d.reason === 'ADMITTED' && Math.abs((d.needBytes ?? 0) - (measured + FLOOR_MODEL_MARGIN_BYTES)) < 1 && !e.admitted && e.reason === 'LOW_HEADROOM',
      JSON.stringify({ need: d.needBytes, estimated: e.diagnostic }));
  }
  for (const level of ['warning', 'critical'] as const) {
    const { input } = inputs({ sample: async () => sampleOf(6 * GiB, { pressureLevel: level }) });
    const d = await decideFloorModelLoad(input);
    check(`QG-15 macOS pressure ${level} refuses even with 6 GB available`, !d.admitted && d.model === 'qwen3:0.6b' && d.reason === 'PRESSURE'
      && d.diagnostic === `qwen3:1.7b skipped: macOS memory pressure is ${level} — used qwen3:0.6b`, d.diagnostic ?? '');
  }
  {
    const { input } = inputs({ pressureDeferred: () => true });
    const d = await decideFloorModelLoad(input);
    check('QG-16 an active guardrail deferral window refuses', !d.admitted && d.reason === 'PRESSURE' && /deferring heavy work/.test(d.diagnostic ?? ''));
  }
  {
    const { input } = inputs({ sample: async () => sampleOf(6 * GiB, { swapActivityBytesPerSecond: 16 * MiB }) });
    const d = await decideFloorModelLoad(input);
    check('QG-17 growing swap (16 MiB/s paging > the guardrail\'s 8 MiB/s) refuses', !d.admitted && d.reason === 'SWAP_GROWING' && /swap is growing \(16\.0 MB\/s paging\)/.test(d.diagnostic ?? ''), d.diagnostic ?? '');
    const { input: calm } = inputs({ sample: async () => sampleOf(6 * GiB, { swapActivityBytesPerSecond: 1 * MiB, swapUsedBytes: 3 * GiB }) });
    check('QG-18 retained swap with calm paging does not refuse (occupancy is not pressure)', (await decideFloorModelLoad(calm)).admitted);
  }
  {
    const running: BudgetJob[] = [{ kind: 'render', estimatedMb: 2500, owner: 'blender-glb' }];
    const { input } = inputs({ budget: (req) => ({ plan: planHeavyJobBudget({ profile: EIGHT_GB_M3_PROFILE, pinnedModelMb: modelFootprintMb('qwen3:0.6b'), evictableModelMb: 0, admitted: running, request: req }), running }) });
    const d = await decideFloorModelLoad(input);
    check('QG-19 a concurrent heavy job (a render) blocks it, naming the job', !d.admitted && d.reason === 'HEAVY_JOB'
      && d.diagnostic === 'qwen3:1.7b skipped: render (blender-glb) holds the memory budget — used qwen3:0.6b', d.diagnostic ?? '');
  }
  {
    const { input } = inputs({ slotOccupant: () => ({ occupant: 'coder-model', owner: 'codegen' }) });
    const d = await decideFloorModelLoad(input);
    check('QG-20 a coder model holding the heavy slot blocks it', !d.admitted && d.reason === 'HEAVY_JOB' && /coder-model \(codegen\) holds the heavy slot/.test(d.diagnostic ?? ''));
    const { input: inflight } = inputs({ slotOccupant: () => ({ occupant: 'ollama-model', owner: 'runOllamaLocalReasoning' }) });
    check('QG-21 a plain Ollama inference in the slot does not block (the slot serializes it; the cap displaces its model)', (await decideFloorModelLoad(inflight)).admitted);
  }
  {
    const running: BudgetJob[] = [{ kind: 'browser', estimatedMb: 3000, owner: 'chromium' }];
    const { input } = inputs({ budget: (req) => ({ plan: planHeavyJobBudget({ profile: EIGHT_GB_M3_PROFILE, pinnedModelMb: modelFootprintMb('qwen3:0.6b'), evictableModelMb: 0, admitted: running, request: req }), running }) });
    const d = await decideFloorModelLoad(input);
    check('QG-22 co-run work that leaves no room in the 8 GB budget refuses (plan SERIALIZE)', !d.admitted && d.reason === 'BUDGET' && /8 GB budget has no room/.test(d.diagnostic ?? ''), d.diagnostic ?? '');
  }
  {
    resident = [];
    const { input } = inputs({ sample: async () => sampleOf(0.5e9), residentModels: async () => ['qwen3:1.7b'] });
    const d = await decideFloorModelLoad(input);
    check('QG-23 already resident in Ollama: no new memory, admitted despite low free memory', d.admitted && d.reason === 'ALREADY_RESIDENT' && d.keepAlive === '3m');
    const { input: pressed } = inputs({ sample: async () => sampleOf(0.5e9, { pressureLevel: 'warning' }), residentModels: async () => ['qwen3:1.7b'] });
    check('QG-24 already resident but macOS pressure is warning: still refused', !(await decideFloorModelLoad(pressed)).admitted);
  }
  {
    const { input } = inputs({ sample: async () => { throw new Error('vm_stat unavailable'); } });
    const d = await decideFloorModelLoad(input);
    check('QG-25 an unreadable memory probe refuses toward the small model (never toward thrash), without throwing',
      !d.admitted && d.model === 'qwen3:0.6b' && /memory could not be measured \(vm_stat unavailable\)/.test(d.diagnostic ?? ''), d.diagnostic ?? '');
  }

  // ── 3) unchanged: bigger hosts and other models ──────────────────────────────────────────────────
  for (const total of [12 * GiB, SIXTEEN, 32 * GiB, 64 * GiB]) {
    const { input, calls } = inputs({ totalBytes: total, sample: async () => { calls.sample += 1; return sampleOf(0.1e9, { pressureLevel: 'critical' }); } });
    const d = await decideFloorModelLoad(input);
    check(`QG-26 ${Math.round(total / GiB)} GB: qwen3:1.7b passes through unchanged (no keep_alive override, no probe read), even under pressure`,
      d.admitted && d.model === 'qwen3:1.7b' && d.reason === 'ABOVE_FLOOR' && d.keepAlive === null && !d.floorTier && calls.sample === 0 && calls.budget === 0 && calls.resident === 0);
  }
  for (const model of ['qwen3:0.6b', 'granite-code:3b', 'qwen3.5:2b']) {
    const { input, calls } = inputs({ requested: model, sample: async () => { calls.sample += 1; return sampleOf(0.1e9); } });
    const d = await decideFloorModelLoad(input);
    check(`QG-27 8 GB, ${model}: not guarded, passes through with no probe read`, d.admitted && d.model === model && d.reason === 'NOT_GUARDED' && d.keepAlive === null && calls.sample === 0 && calls.resident === 0);
  }

  // ── 4) overrides ─────────────────────────────────────────────────────────────────────────────────
  {
    const { input, calls } = inputs({ env: { [QWEN17_ALWAYS_ENV]: '1' }, sample: async () => { calls.sample += 1; return sampleOf(0.1e9, { pressureLevel: 'critical' }); } });
    const d = await decideFloorModelLoad(input);
    check('QG-28 SOLOMON_QWEN17_ALWAYS=1 skips the guard: admitted under critical pressure and no headroom, still with the short keep_alive',
      d.admitted && d.model === 'qwen3:1.7b' && d.reason === 'OVERRIDE_ALWAYS' && d.keepAlive === '3m' && calls.sample === 0);
    const { input: never } = inputs({ env: { [QWEN17_ALWAYS_ENV]: '0' } });
    const n = await decideFloorModelLoad(never);
    check('QG-29 SOLOMON_QWEN17_ALWAYS=0 never loads it on the floor, even with ample memory, and says so',
      !n.admitted && n.model === 'qwen3:0.6b' && n.reason === 'OVERRIDE_NEVER' && n.diagnostic === 'qwen3:1.7b skipped: SOLOMON_QWEN17_ALWAYS=0 keeps it off on this 8 GB machine — used qwen3:0.6b', n.diagnostic ?? '');
    const { input: never16 } = inputs({ totalBytes: SIXTEEN, env: { [QWEN17_ALWAYS_ENV]: '0' } });
    check('QG-30 SOLOMON_QWEN17_ALWAYS=0 does not touch a 16 GB host', (await decideFloorModelLoad(never16)).model === 'qwen3:1.7b');
    const { input: other } = inputs({ env: { [QWEN17_ALWAYS_ENV]: 'yes' }, sample: async () => sampleOf(1e9) });
    check('QG-31 any other value is ignored (the guard still decides)', (await decideFloorModelLoad(other)).reason === 'LOW_HEADROOM');
  }

  // ── 5) the real heavy-job budget (admission ledger), not a stub ──────────────────────────────────
  __resetHeavyJobAdmission();
  __resetHeavySlotManager();
  __setHeavyJobAdmissionDepsForTests({
    pressureDeferred: () => false,
    readAvailableMb: () => null,
    budget: () => EIGHT_GB_M3_PROFILE,
    residentModels: () => ({ pinnedMb: modelFootprintMb('qwen3:0.6b'), evictableMb: 0 }),
    evictIdleModel: async () => true,
  });
  {
    const liveBudget = (req: BudgetJob) => planHeavyJobAgainstCurrentBudget(req);
    const lease = await admitHeavyJob({ kind: 'render', estimatedMb: 2400, owner: 'godot-export', lane: 'background' });
    check('QG-32 (setup) a real render lease is admitted on the 8 GB profile', lease.admitted);
    const { input } = inputs({ budget: liveBudget });
    const blocked = await decideFloorModelLoad(input);
    check('QG-33 while the render lease is held the live budget blocks qwen3:1.7b', !blocked.admitted && blocked.reason === 'HEAVY_JOB' && /render \(godot-export\)/.test(blocked.diagnostic ?? ''), blocked.diagnostic ?? '');
    if (lease.admitted) lease.release();
    const { input: after } = inputs({ budget: liveBudget });
    const freed = await decideFloorModelLoad(after);
    check('QG-34 once the render is released the same live budget admits it', freed.admitted && freed.reason === 'ADMITTED', JSON.stringify(freed.reason));
  }

  // ── 6) the real wiring against a fake Ollama ─────────────────────────────────────────────────────
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
  process.env.SOLOMON_OLLAMA_ENDPOINT = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  delete process.env[QWEN17_ALWAYS_ENV];
  delete process.env.SOLOMON_OLLAMA_DECISION_MODEL;
  delete process.env.SOLOMON_DRAFT_MODEL;
  let memory = sampleOf(1.2e9);
  __resetFloorModelGuard();
  // Only the host facts are faked; the budget, slot and /api/ps readers are the live ones.
  // No measured size: these checks pin the estimate (a dev box may have recorded real sizes under its data root).
  const setHost = (totalBytes: number): void => __setFloorModelGuardDepsForTests({ totalBytes, sample: async () => memory, pressureDeferred: () => false, measuredResidentBytes: () => undefined });
  const last = () => generated[generated.length - 1];
  try {
    setHost(EIGHT);
    memory = sampleOf(1.2e9);
    const low = await runOllamaLocalReasoning('Explain the decision.', { model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-35 8 GB, low headroom: runOllamaLocalReasoning sends qwen3:0.6b to Ollama (with the chat tier\'s keep_alive)',
      last()?.model === 'qwen3:0.6b' && last()?.keep_alive === '30m', JSON.stringify({ model: last()?.model, keep_alive: last()?.keep_alive }));
    check('QG-36 the fallback is transparent: ok, no error, the model is reported, and the diagnostic rides along as a note',
      low.ok && !low.error && low.model === 'qwen3:0.6b' && low.modelNote === `qwen3:1.7b skipped: only 1.2 GB free, needs ${(NEED_BYTES / 1e9).toFixed(1)} GB — used qwen3:0.6b`, JSON.stringify({ ok: low.ok, error: low.error, note: low.modelNote }));
    const recorded = recentFloorModelGuardDecisions();
    check('QG-37 the decision is recorded for diagnostics', recorded.length === 1 && recorded[0].reason === 'LOW_HEADROOM');

    memory = sampleOf(5e9);
    const ample = await runOllamaLocalReasoning('Explain the decision.', { model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-38 8 GB, ample headroom: sends qwen3:1.7b with keep_alive 3m (unloads soon after use)',
      last()?.model === 'qwen3:1.7b' && last()?.keep_alive === '3m' && ample.ok && ample.model === 'qwen3:1.7b' && ample.modelNote === undefined, JSON.stringify({ model: last()?.model, keep_alive: last()?.keep_alive }));

    memory = sampleOf(5e9, { pressureLevel: 'warning' });
    await runOllamaStructuredGeneration({ prompt: 'route', schema: { type: 'object' }, model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-39 structured generation under pressure warning also falls back to qwen3:0.6b', last()?.model === 'qwen3:0.6b' && last()?.keep_alive === '30m', String(last()?.model));
    memory = sampleOf(5e9);
    await runOllamaStructuredGeneration({ prompt: 'route', schema: { type: 'object' }, model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-40 structured generation with ample headroom sends qwen3:1.7b + keep_alive 3m', last()?.model === 'qwen3:1.7b' && last()?.keep_alive === '3m');

    // The recorder: every /api/ps read keeps each model's real size with its context window, persisted under the
    // data root; a smaller-window measurement never stands in for a larger window (the KV cache grows with it).
    const savedDataDir = process.env.SOLOMON_DATA_DIR;
    process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'qwen17-measured-'));
    __resetMeasuredResidentSizes();
    try {
      residentSizes['qwen3:1.7b'] = { size: 1_658_000_000, context_length: 4096 };
      resident = ['qwen3:1.7b'];
      await listResidentOllamaModels();
      const at4k = measuredResidentModelBytes('qwen3:1.7b', 4096);
      const at8k = measuredResidentModelBytes('qwen3:1.7b', 8192);
      __resetMeasuredResidentSizes(); // forget the in-memory copy: the next read must come from disk
      const reread = measuredResidentModelBytes('QWEN3:1.7B', 2048);
      check('QG-40b /api/ps sizes are recorded with their context window and survive a restart; a larger window falls back to the estimate',
        at4k === 1_658_000_000 && at8k === undefined && reread === 1_658_000_000, JSON.stringify({ at4k, at8k, reread }));
    } finally {
      resident = [];
      delete residentSizes['qwen3:1.7b'];
      rmSync(process.env.SOLOMON_DATA_DIR!, { recursive: true, force: true });
      if (savedDataDir === undefined) delete process.env.SOLOMON_DATA_DIR; else process.env.SOLOMON_DATA_DIR = savedDataDir;
      __resetMeasuredResidentSizes();
    }

    memory = sampleOf(5e9);
    await runOllamaLocalReasoning('hello', { model: 'qwen3:0.6b', timeoutMs: 5000 });
    check('QG-41 the reflex model on 8 GB is untouched (qwen3:0.6b, keep_alive 30m, no note)', last()?.model === 'qwen3:0.6b' && last()?.keep_alive === '30m');

    // Decision summaries: the decision reasoner asks for qwen3:1.7b; under low headroom it runs on 0.6b.
    memory = sampleOf(1.0e9);
    const before = generated.length;
    const summary = await reasonDecisionSummary({ query: 'Expand the bakery to a second location this spring', verdict: 'CONDITIONS', confidence: 0.6, evidence: { summary: 'Foot traffic grew 12% last year.' } });
    const decisionCall = generated.slice(before).find((b) => !b.format);
    check('QG-42 decision reasoner on 8 GB with low headroom: its qwen3:1.7b request runs on qwen3:0.6b and still returns a summary (no error)',
      decisionCall?.model === 'qwen3:0.6b' && typeof summary === 'string' && summary.length > 20, JSON.stringify({ model: decisionCall?.model, summary }));
    memory = sampleOf(5e9);
    const before2 = generated.length;
    await reasonDecisionSummary({ query: 'Expand the bakery to a second location this spring', verdict: 'CONDITIONS', confidence: 0.6, evidence: { summary: 'Foot traffic grew 12% last year.' } });
    const decisionCall2 = generated.slice(before2).find((b) => !b.format);
    check('QG-43 decision reasoner with ample headroom runs on qwen3:1.7b with keep_alive 3m', decisionCall2?.model === 'qwen3:1.7b' && decisionCall2?.keep_alive === '3m', JSON.stringify(decisionCall2?.model));

    // Message drafts pick qwen3:1.7b when installed; low headroom → 0.6b, still a local draft.
    memory = sampleOf(1.0e9);
    replyText = 'Hi Jared, just letting you know the site update is ready for you to review.';
    const draft = await draftShortMessage({ channel: 'text', recipient: 'Jared Cook', intent: 'letting him know the site update is ready' }, { installed: () => ['qwen3:0.6b', 'qwen3:1.7b'] }, {});
    check('QG-44 message draft on 8 GB with low headroom: written locally by qwen3:0.6b, not an error', last()?.model === 'qwen3:0.6b' && draft.source === 'local-model' && draft.model === 'qwen3:0.6b', JSON.stringify({ model: last()?.model, source: draft.source }));

    // 16 GB: unchanged — qwen3:1.7b with the chat tier's keep_alive even when the (fake) memory is low.
    setHost(SIXTEEN);
    memory = sampleOf(0.2e9, { pressureLevel: 'critical' });
    const recordsBefore = recentFloorModelGuardDecisions().length;
    const big = await runOllamaLocalReasoning('Explain the decision.', { model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-45 16 GB: behaviour unchanged — qwen3:1.7b, keep_alive 30m, no note, no guard record',
      last()?.model === 'qwen3:1.7b' && last()?.keep_alive === '30m' && big.modelNote === undefined && recentFloorModelGuardDecisions().length === recordsBefore,
      JSON.stringify({ model: last()?.model, keep_alive: last()?.keep_alive }));

    // Runtime override through the real env.
    setHost(EIGHT);
    memory = sampleOf(0.5e9);
    process.env[QWEN17_ALWAYS_ENV] = '1';
    await runOllamaLocalReasoning('Explain the decision.', { model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-46 SOLOMON_QWEN17_ALWAYS=1 (process env) loads qwen3:1.7b on 8 GB with 0.5 GB free, keep_alive 3m', last()?.model === 'qwen3:1.7b' && last()?.keep_alive === '3m');
    process.env[QWEN17_ALWAYS_ENV] = '0';
    memory = sampleOf(6e9);
    await runOllamaLocalReasoning('Explain the decision.', { model: 'qwen3:1.7b', timeoutMs: 5000 });
    check('QG-47 SOLOMON_QWEN17_ALWAYS=0 (process env) keeps 8 GB on qwen3:0.6b', last()?.model === 'qwen3:0.6b');
    delete process.env[QWEN17_ALWAYS_ENV];

    // Startup warm-up: an operator-pinned qwen3:1.7b general model is still a guarded load on 8 GB.
    process.env.SOLOMON_OLLAMA_MODEL = 'qwen3:1.7b';
    process.env.SOLOMON_OLLAMA_CLASSIFIER_MODEL = 'qwen3:0.6b';
    delete process.env.OLLAMA_MAX_LOADED_MODELS;
    try {
      memory = sampleOf(1.0e9);
      let mark = generated.length;
      await preloadReasoningModel();
      const warmedLow = generated.slice(mark).map((b) => `${b.model}@${b.keep_alive}`);
      check('QG-47b startup warm-up on 8 GB with low headroom does not load a pinned qwen3:1.7b (only qwen3:0.6b is warmed)',
        warmedLow.length >= 1 && warmedLow.every((w) => w.startsWith('qwen3:0.6b@')), warmedLow.join(', '));
      memory = sampleOf(5e9);
      mark = generated.length;
      await preloadReasoningModel();
      const warmedOk = generated.slice(mark).map((b) => `${b.model}@${b.keep_alive}`);
      check('QG-47c startup warm-up with ample headroom warms qwen3:1.7b with keep_alive 3m (and the classifier as before)',
        warmedOk.includes('qwen3:1.7b@3m') && warmedOk.includes('qwen3:0.6b@30m'), warmedOk.join(', '));
    } finally {
      delete process.env.SOLOMON_OLLAMA_MODEL;
      delete process.env.SOLOMON_OLLAMA_CLASSIFIER_MODEL;
    }

    // The live /api/ps reader: a resident qwen3:1.7b needs no new memory.
    resident = ['qwen3:1.7b'];
    memory = sampleOf(0.4e9);
    const warm = await guardFloorModelLoad('qwen3:1.7b');
    check('QG-48 the live /api/ps reader sees qwen3:1.7b resident → admitted without new memory', warm.admitted && warm.reason === 'ALREADY_RESIDENT');
    resident = [];

    // Goose: its default model load is guarded too (a fake goose CLI records the --model it was given).
    const dir = mkdtempSync(join(tmpdir(), 'qwen17-goose-'));
    try {
      const fakeGoose = join(dir, 'goose');
      writeFileSync(fakeGoose, '#!/bin/sh\nprev=""\nfor a in "$@"; do if [ "$prev" = "--model" ]; then echo "{\\"model\\":\\"$a\\",\\"env\\":\\"$GOOSE_MODEL\\"}"; fi; prev="$a"; done\nexit 0\n');
      chmodSync(fakeGoose, 0o755);
      process.env.SOLOMON_GOOSE_CLI = fakeGoose;
      const run = () => executeGooseCodegen({ runId: 'g1', workspaceRoot: dir, instruction: 'add a README', authorized: true, sandboxReceiptId: 'k:s', timeoutMs: 10_000 });
      memory = sampleOf(1.0e9);
      const refused = await run();
      check('QG-49 Goose on 8 GB with low headroom runs on qwen3:0.6b (argv and GOOSE_MODEL) and reports the note',
        refused.ok && /"model":"qwen3:0\.6b","env":"qwen3:0\.6b"/.test(refused.output) && refused.model === 'qwen3:0.6b' && /^qwen3:1\.7b skipped: only 1\.0 GB free/.test(refused.modelNote ?? ''), `${refused.output} | ${refused.modelNote}`);
      memory = sampleOf(5e9);
      const admitted = await run();
      check('QG-50 Goose on 8 GB with ample headroom runs its default qwen3:1.7b, no note', admitted.ok && /"model":"qwen3:1\.7b"/.test(admitted.output) && admitted.modelNote === undefined, admitted.output);
      setHost(SIXTEEN);
      memory = sampleOf(0.2e9, { pressureLevel: 'critical' });
      const big16 = await run();
      check('QG-51 Goose on 16 GB is unchanged (qwen3:1.7b)', /"model":"qwen3:1\.7b"/.test(big16.output) && big16.modelNote === undefined, big16.output);
    } finally {
      delete process.env.SOLOMON_GOOSE_CLI;
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    __resetFloorModelGuard();
    __resetHeavyJobAdmission();
    __resetHeavySlotManager();
    await new Promise<void>((r) => ollama.close(() => r()));
  }

  console.log(`qwen17 floor guard: ${passed} passed, ${failed} failed`);
  assert.equal(failed, 0, `${failed} check(s) failed`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
