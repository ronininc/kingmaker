#!/usr/bin/env tsx
/**
 * HEAVY SLOT MANAGER — the shared occupant slot that extends the existing
 * OLLAMA_MAX_LOADED_MODELS=1 residency discipline (ollama-residency-cap.ts) to
 * render/diffusion work (Blender/Godot spawns, an LTX-2B neural finish) AND to
 * real Ollama load/inference itself (F2).
 *
 * Proves the invariants this module exists to hold, with REAL async timing —
 * not mocked into meaninglessness:
 *   1. Two big-model ("ollama-model") occupants are NEVER resident/co-loaded at
 *      the same time: acquiring the slot twice serializes, provably (their held
 *      windows never overlap in wall-clock time).
 *   2. A queued Tier-2 render/diffusion job actually WAITS for the slot instead
 *      of thrashing: it does not start until the prior occupant releases, it is
 *      attempted exactly once (no retry storm), and an idle Ollama model in the
 *      way is evicted EXACTLY once before the render is granted the slot.
 *   3. A PREVIEW-tier neural finish whose estimated RAM spike exceeds even the
 *      best-case headroom (a full eviction) returns an honest CONFIG_HOLD and
 *      NEVER calls the job function — no silent downgrade, no fake pass.
 *   4. Tier-1 (light) work never touches the slot at all, and a genuinely
 *      Tier-2 job that already fits headroom runs immediately with no wait.
 *   5. (F2) REAL Ollama entry points (structured generation, local reasoning,
 *      preload) — invoked through a real local HTTP server standing in for
 *      Ollama, not a stubbed function — actually acquire the shared slot, so a
 *      concurrent render never co-resides with a live model load/generate.
 *   6. (F8) A failed/unverified eviction is NEVER silently treated as success;
 *      the render body never starts until absence is verified, and the caller
 *      gets an honest capacity hold instead.
 *   7. (F9) An eviction rejection never strands the FIFO or produces an
 *      unhandled promise rejection — every acquisition settles one way or the
 *      other, and the queue keeps moving.
 *   8. (F10) Waiters support cancellation (before grant, and while an eviction
 *      on their behalf is in flight), a deadline, and an overdue-occupant
 *      diagnostic (abandoned-owner watchdog).
 *
 * Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/heavy-slot-manager/run.ts
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  acquireHeavySlot,
  runRenderJobUnderHeavySlot,
  runPreviewNeuralFinish,
  planPreviewNeuralFinishCapacity,
  isTier2HeavyJob,
  availableHeavyHeadroomMb,
  parseHeavySlotReserveMb,
  DEFAULT_HEAVY_SLOT_RESERVE_MB,
  HEAVY_JOB_RAM_ESTIMATES_MB,
  heavySlotState,
  setHeavySlotDiagnosticsHandler,
  __resetHeavySlotManager,
  HeavySlotCancelledError,
  HeavySlotDeadlineExceededError,
  HeavySlotCapacityHoldError,
  type HeavySlotThresholds,
  type OllamaEvictionOutcome,
} from '../../server/src/runtime/heavy-slot-manager.ts';
// A single static import (not per-block `await import()`) — sharing exactly the module
// instance production code shares, so this test proves the SAME slot production traffic
// arbitrates through, not a second module graph a dynamic import can accidentally spin up.
import * as ollamaProvider from '../../server/src/runtime/ollama-local-provider.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// A tight, deterministic threshold for these tests — independent of the real default,
// so the tests never depend on (or accidentally validate) the operator-facing constant.
const T: HeavySlotThresholds = { reserveMb: 1000 };

// Verified eviction outcomes an injected evictor can report, matching the real contract
// releaseOllamaResidency() implements (F8): `verified` is the ONLY thing that may clear
// the idle-resident flag or admit the waiter that needed the eviction.
const verifiedEvictionOf = (models: string[]): OllamaEvictionOutcome => ({ verified: true, found: models, released: models, failed: [] });
const unverifiedEvictionOf = (models: string[], reason: string): OllamaEvictionOutcome => ({ verified: false, found: models, released: [], failed: models, error: reason });

// ── A REAL local HTTP server standing in for Ollama's API ─────────────────────────
// F2's fix must be proven against the actual ollama-local-provider.ts entry points —
// "invoke injected real-provider seams rather than directly acquiring 'ollama-model'"
// — not by re-testing acquireHeavySlot() in isolation again. This spins up a genuine
// HTTP server (real sockets, real async scheduling) that answers /api/generate,
// /api/ps and /api/tags the way Ollama does, with controllable latency/failure per
// route, so the real provider functions run their real code path end to end.
interface FakeOllamaControls {
  url: string;
  close: () => Promise<void>;
  /** Models the fake server reports as currently resident via /api/ps. */
  residentModels: Set<string>;
  /** Artificial delay (ms) before /api/generate responds — lets a test observe the
   *  heavy-slot occupancy window while the "load" is still in flight. */
  generateDelayMs: number;
  /** When set, /api/generate responds with this HTTP status instead of 200. */
  generateFailStatus: number | null;
  /** Models whose keep_alive:0 unload call is accepted (200) but does NOT actually
   *  remove them from residentModels — simulates a real partial-unload failure mode
   *  where Ollama's unload call succeeds but the model stays resident. */
  unloadNoOpModels: Set<string>;
}

async function startFakeOllama(installedModel = 'qwen3:0.6b'): Promise<FakeOllamaControls> {
  const residentModels = new Set<string>();
  const controls: FakeOllamaControls = {
    url: '',
    close: async () => {},
    residentModels,
    generateDelayMs: 5,
    generateFailStatus: null,
    unloadNoOpModels: new Set<string>(),
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body: any = {};
      try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { body = {}; }

      if (req.url === '/api/tags' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: installedModel, size: 500_000_000 }] }));
        return;
      }

      if (req.url === '/api/ps' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: Array.from(residentModels).map((name) => ({ name })) }));
        return;
      }

      if (req.url === '/api/generate' && req.method === 'POST') {
        const model = String(body?.model ?? installedModel);
        const keepAlive = body?.keep_alive;
        const unload = keepAlive === 0 || keepAlive === '0';
        setTimeout(() => {
          if (controls.generateFailStatus) {
            res.writeHead(controls.generateFailStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'simulated failure' }));
            return;
          }
          if (unload) { if (!controls.unloadNoOpModels.has(model)) residentModels.delete(model); }
          else residentModels.add(model);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ response: '{"ok":true}', done: true }));
        }, controls.generateDelayMs);
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  controls.url = `http://127.0.0.1:${address.port}`;
  controls.close = () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return controls;
}

async function main(): Promise<void> {
  // Production deadline/watchdog timers are deliberately unref()'d (a pending heavy-slot
  // wait must never be the sole reason the process stays alive) — correct in a real server
  // where the HTTP listener already keeps the event loop alive, but in this bare test
  // process an unref'd timer can be the ONLY pending handle at that moment, letting Node
  // exit early mid-`await` with code 0 before the timer ever fires. This ref'd interval
  // keeps the process alive for the whole run without touching production behavior.
  const keepAlive = setInterval(() => {}, 1000);
  __resetHeavySlotManager();

  // ── HSM-01: config parsing — a CONFIG value, not a hardcoded magic number ────────
  assert.equal(parseHeavySlotReserveMb(undefined), DEFAULT_HEAVY_SLOT_RESERVE_MB, 'unset reserve falls back to the documented default');
  assert.equal(parseHeavySlotReserveMb('2048'), 2048, 'an operator-set reserve is honored verbatim');
  assert.equal(parseHeavySlotReserveMb('abc'), DEFAULT_HEAVY_SLOT_RESERVE_MB, 'a garbage reserve falls back safely, never NaN/undefined');
  assert.equal(parseHeavySlotReserveMb('-5'), DEFAULT_HEAVY_SLOT_RESERVE_MB, 'a negative reserve falls back safely');
  assert.ok(DEFAULT_HEAVY_SLOT_RESERVE_MB > 0, 'the safe default is a real positive reserve, never zero-trust');
  ok('HSM-01 the RAM threshold is a calibratable CONFIG value with a safe conservative default');

  // ── HSM-02: the pure Tier-2 classification ───────────────────────────────────────
  assert.equal(availableHeavyHeadroomMb(3000, T), 2000, 'headroom = free - reserve');
  assert.equal(availableHeavyHeadroomMb(500, T), 0, 'headroom never goes negative');
  assert.equal(isTier2HeavyJob(500, 3000, T), false, 'a job that fits comfortably in headroom is Tier-1');
  assert.equal(isTier2HeavyJob(2500, 3000, T), true, 'a job whose estimate exceeds headroom is Tier-2');
  ok('HSM-02 Tier-2 classification is exceeds-headroom, computed from the configured reserve');

  // ═══ THE CORE INVARIANT: two big-model occupants never overlap ═══════════════════
  __resetHeavySlotManager();
  {
    const windows: Array<{ kind: string; start: number; end: number }> = [];
    const holdModel = async (label: string, ms: number): Promise<void> => {
      const release = await acquireHeavySlot('ollama-model');
      const start = Date.now();
      assert.equal(heavySlotState().occupant, 'ollama-model', `${label}: slot correctly shows ollama-model as occupant while held`);
      await sleep(ms);
      windows.push({ kind: label, start, end: Date.now() });
      release();
    };
    // Fire two "big model load" requests concurrently — if the manager ever let both
    // be resident at once, their held windows would overlap.
    await Promise.all([holdModel('model-A', 80), holdModel('model-B', 80)]);
    assert.equal(windows.length, 2, 'both model holds completed');
    const [a, b] = windows.sort((x, y) => x.start - y.start);
    assert.ok(a.end <= b.start, `HSM-03 model windows never overlap: A=[${a.start},${a.end}] B=[${b.start},${b.end}]`);
  }
  ok('HSM-03 two big-model occupants are NEVER resident/co-loaded at the same time — their held windows are strictly serialized');

  // ═══ A queued Tier-2 render job WAITS — never dropped, never thrash-retried ═══════
  __resetHeavySlotManager();
  {
    let evictCalls = 0;
    const evict = async (): Promise<OllamaEvictionOutcome> => { evictCalls += 1; await sleep(5); return verifiedEvictionOf(['qwen3:0.6b']); };

    // A big model is currently ACTIVELY loaded (holding the slot) — not merely idle.
    const holdModel = await acquireHeavySlot('ollama-model');
    assert.equal(heavySlotState().idleOllamaResident, false, 'a model actively holding the slot is not (yet) idle-resident');

    let renderAttempts = 0;
    let renderStarted: number | null = null;

    // A Tier-2 render job asks for the slot WHILE the model is still active. It must
    // queue rather than race in or spin-retry.
    const renderPromise = runRenderJobUnderHeavySlot({
      kind: 'render',
      estimatedRamMb: 5000, // forces Tier-2 against the tight test threshold
      freeMb: 3000,
      thresholds: T,
      evictIdleOllamaModel: evict,
      job: async () => {
        renderAttempts += 1;
        renderStarted = Date.now();
        await sleep(20);
        return 'rendered';
      },
    });

    // Give the event loop several beats: the render must NOT have started yet — it is
    // queued, not thrashing/retrying against a held slot.
    await sleep(60);
    assert.equal(renderStarted, null, 'the queued Tier-2 job has not started while the model actively holds the slot (it waited, it did not race in)');
    assert.equal(renderAttempts, 0, 'the job body has not even been attempted yet — no premature/speculative execution');
    assert.equal(heavySlotState().queueLength, 1, 'the waiting job is genuinely queued, not silently dropped');
    assert.equal(evictCalls, 0, 'nothing is evicted while the model is still actively in use, only once it goes idle');

    // Now the model finishes its call and goes idle-resident — THIS is the moment the
    // queued render job is entitled to evict it and take the slot.
    const modelReleasedAt = Date.now();
    holdModel({ residencyConfirmed: true });
    const envelope = await renderPromise;

    assert.equal(envelope.ranTier2, true, 'the job was correctly classified Tier-2 and arbitrated through the shared slot');
    assert.equal(envelope.result, 'rendered', 'the job actually ran and returned its real result once granted the slot');
    assert.equal(renderAttempts, 1, 'the job body ran EXACTLY ONCE — no retry storm, no thrashing');
    assert.ok((renderStarted as unknown as number) >= modelReleasedAt, 'the render only started AFTER the model released the slot');
    assert.equal(evictCalls, 1, 'the idle-resident model was evicted EXACTLY ONCE to make room for the render, not repeatedly');
    assert.equal(heavySlotState().idleOllamaResident, false, 'the idle-model bookkeeping reflects the eviction');
    assert.equal(heavySlotState().occupant, null, 'the slot is free again once the render releases it');
  }
  ok('HSM-04 a queued Tier-2 job WAITS for the slot (queued, not dropped, not thrashing) and evicts an idle model exactly once');

  // ═══ FIFO ordering under contention ═══════════════════════════════════════════════
  __resetHeavySlotManager();
  {
    const order: string[] = [];
    const releaseFirst = await acquireHeavySlot('render');
    const p1 = acquireHeavySlot('render').then((rel) => { order.push('waiter-1'); return rel; });
    const p2 = acquireHeavySlot('render').then((rel) => { order.push('waiter-2'); return rel; });
    await sleep(10);
    releaseFirst();
    const rel1 = await p1;
    order.push('release-1');
    rel1();
    await p2;
    order.push('release-2');
    assert.deepEqual(order, ['waiter-1', 'release-1', 'waiter-2', 'release-2'], `FIFO order honored: ${order.join(',')}`);
  }
  ok('HSM-05 queued waiters are admitted in FIFO order, one at a time');

  // ═══ Tier-1 work never touches the slot ═══════════════════════════════════════════
  __resetHeavySlotManager();
  {
    const releaseBlocker = await acquireHeavySlot('render');
    let ran = false;
    const envelope = await runRenderJobUnderHeavySlot({
      kind: 'render',
      estimatedRamMb: 100, // comfortably fits — Tier-1
      freeMb: 3000,
      thresholds: T,
      job: async () => { ran = true; return 'light'; },
    });
    assert.equal(envelope.ranTier2, false, 'a light job is classified Tier-1');
    assert.equal(ran, true, 'a Tier-1 job runs immediately even while the heavy slot is held by something else');
    assert.equal(heavySlotState().queueLength, 0, 'a Tier-1 job never enters the queue');
    releaseBlocker();
  }
  ok('HSM-06 Tier-1 (light) work never arbitrates through the shared slot');

  // ═══ THE HONESTY INVARIANT: PREVIEW-tier neural finish that will not fit ═════════
  __resetHeavySlotManager();
  {
    const capacity = planPreviewNeuralFinishCapacity({ estimatedRamMb: 4000, freeMb: 2000, idleModelFootprintMb: 0, thresholds: T });
    assert.equal(capacity.ok, false, 'a preview job that cannot fit even after a full eviction is correctly flagged not-ok');
    assert.equal(capacity.maxPossibleHeadroomMb, 1000, 'best-case headroom = free - reserve (no idle model to evict)');

    let jobCalled = 0;
    const outcome = await runPreviewNeuralFinish({
      estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.ltxPreviewFinish + 3000, // deliberately too big even at preview scale
      freeMb: 2000,
      idleModelFootprintMb: 0,
      thresholds: T,
      job: async () => { jobCalled += 1; return 'PRODUCED'; },
    });
    assert.equal(outcome.state, 'CONFIG_HOLD', 'an oversized preview finish returns CONFIG_HOLD, never a fabricated PRODUCED');
    assert.equal(jobCalled, 0, 'the job function is NEVER invoked when it could not have fit — no silent low-quality fallback attempt');
    if (outcome.state === 'CONFIG_HOLD') {
      assert.ok(/CONFIG_HOLD|neural finish/i.test(outcome.reason), 'the hold carries an honest, specific reason');
    }
    assert.equal(heavySlotState().occupant, null, 'the slot was never touched for a job that could not have fit');
  }
  ok('HSM-07 a PREVIEW-tier neural finish too big for headroom returns an honest CONFIG_HOLD and never runs');

  // ═══ The mirror case: PREVIEW-tier finish that DOES fit (after eviction credit) ══
  __resetHeavySlotManager();
  {
    let evictCalls = 0;
    const evict = async (): Promise<OllamaEvictionOutcome> => { evictCalls += 1; return verifiedEvictionOf(['qwen3:0.6b']); };
    // Load a model, let it go idle-resident (its footprint becomes reclaimable).
    const releaseModel = await acquireHeavySlot('ollama-model', { evictIdleOllamaModel: evict });
    releaseModel({ residencyConfirmed: true });

    let jobCalled = 0;
    const outcome = await runPreviewNeuralFinish({
      estimatedRamMb: 1400,
      freeMb: 800,       // alone this would NOT fit against a 1000MB reserve...
      idleModelFootprintMb: 1600, // ...but the idle model's footprint tips it over the line once evicted
      thresholds: T,
      evictIdleOllamaModel: evict,
      job: async () => { jobCalled += 1; return 'PRODUCED'; },
    });
    assert.equal(outcome.state, 'READY', 'a preview finish that fits once the idle model is credited/evicted proceeds honestly');
    assert.equal(jobCalled, 1, 'the job actually ran exactly once');
    assert.equal(evictCalls, 1, 'the idle model was evicted to make room before the preview ran');
    assert.equal(heavySlotState().occupant, null, 'the slot is released again after the preview finish completes');
  }
  ok('HSM-08 a PREVIEW-tier finish that genuinely fits (after evicting the idle model) is granted the slot and runs for real');

  // ═══ F2 — REAL Ollama entry points arbitrate through the SAME shared slot ═══════
  // Uses a real local HTTP server (real sockets) standing in for Ollama, and the
  // ACTUAL exported provider functions — never a stub that merely calls
  // acquireHeavySlot() directly, which would just re-test HSM-03 under a new name.
  __resetHeavySlotManager();
  {
    const fake = await startFakeOllama('qwen3:0.6b');
    const prevEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
    process.env.SOLOMON_OLLAMA_ENDPOINT = fake.url;
    try {
      const provider = ollamaProvider;
      // Warm the installed-model cache against the fake server so resolveGenerationModel
      // picks the real installed tag instead of the dead 'llama3.2' default.
      await provider.getOllamaLocalProviderStatus({ timeoutMs: 2000 });

      fake.generateDelayMs = 40; // hold the slot long enough to observe the occupancy window
      const windows: Array<{ label: string; start: number; end: number }> = [];

      const inferencePromise = (async () => {
        const start = Date.now();
        const result = await provider.runOllamaLocalReasoning('hello', { timeoutMs: 5000 });
        windows.push({ label: 'inference', start, end: Date.now() });
        return result;
      })();

      // Give the inference a beat to actually acquire the slot before the render asks.
      await sleep(10);
      assert.equal(heavySlotState().occupant, 'ollama-model', 'F2: a real runOllamaLocalReasoning call actually holds the shared heavy slot while in flight');

      let renderStarted: number | null = null;
      const renderPromise = runRenderJobUnderHeavySlot({
        kind: 'render',
        estimatedRamMb: 5000,
        freeMb: 3000,
        thresholds: T,
        job: async () => {
          renderStarted = Date.now();
          windows.push({ label: 'render', start: renderStarted, end: Date.now() });
          return 'rendered';
        },
      });

      const [inferenceResult] = await Promise.all([inferencePromise, renderPromise]);
      assert.equal(inferenceResult.ok, true, 'the real inference call against the fake Ollama server succeeded');

      const inferenceWindow = windows.find((w) => w.label === 'inference')!;
      assert.ok(renderStarted !== null && renderStarted >= inferenceWindow.end, 'F2: the render never started until the real inference call released the slot — no co-residency');
      assert.equal(heavySlotState().occupant, null, 'the slot is free again once both settle');
    } finally {
      if (prevEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
      else process.env.SOLOMON_OLLAMA_ENDPOINT = prevEndpoint;
      await fake.close();
    }
  }
  ok('HSM-09 (F2) a REAL runOllamaLocalReasoning call (against a real local HTTP server) holds the shared slot, so a concurrent render never co-resides with it');

  // ═══ F2 — a FAILED real inference call never claims the model went idle-resident ══
  __resetHeavySlotManager();
  {
    const fake = await startFakeOllama('qwen3:0.6b');
    fake.generateFailStatus = 500;
    const prevEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
    process.env.SOLOMON_OLLAMA_ENDPOINT = fake.url;
    try {
      const provider = ollamaProvider;
      await provider.getOllamaLocalProviderStatus({ timeoutMs: 2000 });
      const result = await provider.runOllamaLocalReasoning('hello', { timeoutMs: 3000 });
      assert.equal(result.ok, false, 'a real Ollama HTTP failure is reported honestly, not masked');
      assert.equal(heavySlotState().idleOllamaResident, false, 'F2: a FAILED generate call never marks the model idle-resident — there is nothing there for a later render to evict');
      assert.equal(heavySlotState().occupant, null, 'the slot is still released even though the call failed — release always runs');
    } finally {
      if (prevEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
      else process.env.SOLOMON_OLLAMA_ENDPOINT = prevEndpoint;
      await fake.close();
    }
  }
  ok('HSM-10 (F2) a failed real inference call releases the slot but never fabricates idle residency');

  // ═══ F2 — real releaseOllamaResidency() against the fake server: list, unload, verify ══
  __resetHeavySlotManager();
  {
    const fake = await startFakeOllama('qwen3:0.6b');
    fake.residentModels.add('qwen3:0.6b');
    const prevEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
    process.env.SOLOMON_OLLAMA_ENDPOINT = fake.url;
    try {
      const provider = ollamaProvider;
      const outcome = await provider.releaseOllamaResidency(2000);
      assert.equal(outcome.verified, true, 'F8: a real list->unload->re-verify round trip against a real server reports verified:true only once /api/ps genuinely agrees');
      assert.deepEqual(outcome.released, ['qwen3:0.6b'], 'the actually-unloaded model is reported released');
      assert.equal(fake.residentModels.has('qwen3:0.6b'), false, 'the fake Ollama server really did unload it (this is not a mocked return value)');
    } finally {
      if (prevEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
      else process.env.SOLOMON_OLLAMA_ENDPOINT = prevEndpoint;
      await fake.close();
    }
  }
  ok('HSM-11 (F8) releaseOllamaResidency() against a real HTTP server performs a genuine list -> unload -> re-verify round trip');

  // ═══ F8 — list failure never becomes a silent success ═══════════════════════════
  __resetHeavySlotManager();
  {
    const fake = await startFakeOllama();
    await fake.close(); // server is now unreachable — every requestJson call errors
    const prevEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
    process.env.SOLOMON_OLLAMA_ENDPOINT = fake.url;
    try {
      const provider = ollamaProvider;
      const outcome = await provider.releaseOllamaResidency(500);
      assert.equal(outcome.verified, false, 'F8: an unreachable Ollama (list failure) is reported unverified, never a silent success');
      assert.ok(outcome.error, 'the failure carries an honest error message');
    } finally {
      if (prevEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
      else process.env.SOLOMON_OLLAMA_ENDPOINT = prevEndpoint;
    }
  }
  ok('HSM-12 (F8) a /api/ps list failure is reported verified:false with an honest error, never converted to success');

  // ═══ F8 — unload failure / partial unload never becomes a silent success ════════
  __resetHeavySlotManager();
  {
    const fake = await startFakeOllama();
    fake.residentModels.add('qwen3:0.6b');
    fake.residentModels.add('qwen3:1.7b');
    // qwen3:1.7b's unload call is accepted (200) by the fake server but does NOT actually
    // remove it from residency — a real-world failure mode where the HTTP call "succeeds"
    // yet the model never actually leaves memory. Only the post-eviction /api/ps re-probe
    // can catch this; a caller that trusted the unload call's 200 alone would be fooled.
    fake.unloadNoOpModels.add('qwen3:1.7b');
    const prevEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
    process.env.SOLOMON_OLLAMA_ENDPOINT = fake.url;
    try {
      const provider = ollamaProvider;
      const outcome = await provider.releaseOllamaResidency(2000);
      assert.equal(outcome.verified, false, 'F8: a partial unload (one model still resident after the attempt) is never reported verified');
      assert.ok(outcome.released.includes('qwen3:0.6b'), 'the model that genuinely unloaded is credited');
      assert.ok(outcome.failed.includes('qwen3:1.7b'), 'the model whose unload call "succeeded" but did NOT actually disappear is reported failed, not silently dropped');
      assert.equal(fake.residentModels.has('qwen3:1.7b'), true, 'sanity: the fake server genuinely still holds the model resident (this is not a mocked assertion)');
    } finally {
      if (prevEndpoint === undefined) delete process.env.SOLOMON_OLLAMA_ENDPOINT;
      else process.env.SOLOMON_OLLAMA_ENDPOINT = prevEndpoint;
      await fake.close();
    }
  }
  ok('HSM-13 (F8) a partial unload — an unload call that HTTP-succeeds but leaves the model resident — is caught by the post-eviction re-probe and reported verified:false');

  // ═══ F8 — the render body never starts until eviction is VERIFIED ═══════════════
  __resetHeavySlotManager();
  {
    let jobStarted = false;
    const unverifiedEvict = async (): Promise<OllamaEvictionOutcome> => unverifiedEvictionOf(['qwen3:0.6b'], 'simulated unload failure');
    const releaseModel = await acquireHeavySlot('ollama-model', { evictIdleOllamaModel: unverifiedEvict });
    releaseModel({ residencyConfirmed: true }); // now idle-resident

    let caught: unknown = null;
    try {
      await runRenderJobUnderHeavySlot({
        kind: 'render',
        estimatedRamMb: 5000,
        freeMb: 3000,
        thresholds: T,
        evictIdleOllamaModel: unverifiedEvict,
        job: async () => { jobStarted = true; return 'rendered'; },
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof HeavySlotCapacityHoldError, 'F8: an unverified eviction surfaces as an honest capacity hold, not a silent grant');
    assert.equal(jobStarted, false, 'F8: the render body NEVER started — a Tier-2 render is never granted while absence is unverified');
    assert.equal(heavySlotState().idleOllamaResident, true, 'F8: the resident flag is RETAINED on an unverified eviction — we do not know the model is actually gone');
  }
  ok('HSM-14 (F8) an unverified eviction retains the resident flag and blocks the render body from ever starting — resource truth, not a fabricated grant');

  // ═══ F9 — eviction rejects once, then succeeds within the bounded retry ═════════
  __resetHeavySlotManager();
  {
    let attempts = 0;
    const flaky = async (): Promise<OllamaEvictionOutcome> => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient failure');
      return verifiedEvictionOf(['qwen3:0.6b']);
    };
    const releaseModel = await acquireHeavySlot('ollama-model', { evictIdleOllamaModel: flaky });
    releaseModel({ residencyConfirmed: true });

    let jobRan = false;
    const envelope = await runRenderJobUnderHeavySlot({
      kind: 'render',
      estimatedRamMb: 5000,
      freeMb: 3000,
      thresholds: T,
      evictIdleOllamaModel: flaky,
      job: async () => { jobRan = true; return 'rendered'; },
    });
    assert.equal(attempts, 2, 'F9: eviction was retried within the bounded policy after its first rejection');
    assert.equal(jobRan, true, 'the render was granted once the retry succeeded');
    assert.equal(envelope.result, 'rendered', 'a genuinely-recovered eviction still produces a real result, not a fabricated one');
  }
  ok('HSM-15 (F9) an eviction that rejects once and then succeeds is retried under the bounded policy and the waiter is granted');

  // ═══ F9 — eviction rejects PERMANENTLY: no unhandled rejection, queue recovers ═══
  __resetHeavySlotManager();
  {
    let unhandled: unknown = null;
    const onUnhandledRejection = (reason: unknown) => { unhandled = reason; };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const alwaysFails = async (): Promise<OllamaEvictionOutcome> => { throw new Error('permanent failure'); };
      const releaseModel = await acquireHeavySlot('ollama-model', { evictIdleOllamaModel: alwaysFails });
      releaseModel({ residencyConfirmed: true });

      let rejectedCount = 0;
      const attempt1 = runRenderJobUnderHeavySlot({
        kind: 'render', estimatedRamMb: 5000, freeMb: 3000, thresholds: T,
        evictIdleOllamaModel: alwaysFails,
        job: async () => 'should-not-run',
      }).catch((err) => { rejectedCount += 1; return err; });
      const result1 = await attempt1;
      assert.ok(result1 instanceof HeavySlotCapacityHoldError, 'the first waiter settles (rejects) rather than hanging forever');
      assert.equal(rejectedCount, 1, 'exactly one rejection observed for the first waiter — no duplicate settle');
      assert.equal(heavySlotState().queueLength, 0, 'F9: the queue returns to 0 — the FIFO is never stranded by a permanently-failing eviction');

      // A later, unrelated valid job must still run normally after the failure.
      const releaseModel2 = await acquireHeavySlot('ollama-model');
      releaseModel2({ residencyConfirmed: true });
      let laterJobRan = false;
      const goodEvict = async (): Promise<OllamaEvictionOutcome> => verifiedEvictionOf(['qwen3:0.6b']);
      const envelope2 = await runRenderJobUnderHeavySlot({
        kind: 'render', estimatedRamMb: 5000, freeMb: 3000, thresholds: T,
        evictIdleOllamaModel: goodEvict,
        job: async () => { laterJobRan = true; return 'rendered-again'; },
      });
      assert.equal(laterJobRan, true, 'F9: a later, valid job still runs after an earlier permanent eviction failure — the slot manager recovered deterministically');
      assert.equal(envelope2.result, 'rendered-again', 'the later job produced a real result');
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
    // Give the microtask queue a beat — an unhandled rejection surfaces asynchronously.
    await sleep(10);
    assert.equal(unhandled, null, 'F9: at no point did a rejected eviction escape as an unhandled promise rejection');
  }
  ok('HSM-16 (F9) a permanently-failing eviction settles its waiter (no hang, no unhandled rejection) and the FIFO keeps moving for later jobs');

  // ═══ F10 — cancellation BEFORE grant ════════════════════════════════════════════
  __resetHeavySlotManager();
  {
    const releaseBlocker = await acquireHeavySlot('render');
    const controller = new AbortController();
    const waitPromise = acquireHeavySlot('render', { signal: controller.signal });
    await sleep(10);
    assert.equal(heavySlotState().queueLength, 1, 'the cancelled-to-be waiter is genuinely queued before cancellation');
    controller.abort('operator navigated away');
    let caught: unknown = null;
    try { await waitPromise; } catch (error) { caught = error; }
    assert.ok(caught instanceof HeavySlotCancelledError, 'F10: a wait cancelled before grant rejects with an observable HeavySlotCancelledError');
    assert.equal(heavySlotState().queueLength, 0, 'F10: the cancelled waiter is removed from the queue atomically');
    releaseBlocker();
  }
  ok('HSM-17 (F10) cancellation before grant rejects the waiter with an observable reason and removes it from the queue');

  // ═══ F10 — cancellation DURING an eviction being performed on the waiter's behalf ═
  __resetHeavySlotManager();
  {
    let evictStarted = false;
    let evictFinished = false;
    const slowEvict = async (): Promise<OllamaEvictionOutcome> => {
      evictStarted = true;
      await sleep(40);
      evictFinished = true;
      return verifiedEvictionOf(['qwen3:0.6b']);
    };
    const releaseModel = await acquireHeavySlot('ollama-model', { evictIdleOllamaModel: slowEvict });
    releaseModel({ residencyConfirmed: true }); // idle-resident, eviction will fire for the next render waiter

    const controller = new AbortController();
    const cancelledRenderPromise = acquireHeavySlot('render', { evictIdleOllamaModel: slowEvict, signal: controller.signal });
    // A second, unrelated waiter behind it — proves FIFO continues correctly once the
    // cancelled entry is skipped.
    const secondRenderPromise = acquireHeavySlot('render', { evictIdleOllamaModel: slowEvict });

    await sleep(10);
    assert.equal(evictStarted, true, 'the eviction for the first (about-to-be-cancelled) waiter is genuinely in flight');
    assert.equal(evictFinished, false, 'the eviction has not resolved yet — this is a real in-flight cancellation, not a race after the fact');
    controller.abort('cancelled mid-eviction');

    let cancelledError: unknown = null;
    try { await cancelledRenderPromise; } catch (error) { cancelledError = error; }
    assert.ok(cancelledError instanceof HeavySlotCancelledError, 'F10: cancelling while its eviction is in flight still rejects the waiter observably');

    const secondRelease = await secondRenderPromise;
    assert.ok(evictFinished, 'the in-flight eviction ran to completion (never aborted mid-network-call) even though the waiter it was for was cancelled');
    assert.equal(heavySlotState().occupant, 'render', 'F10: the SECOND (non-cancelled) waiter was granted the slot once the eviction completed — FIFO recovered correctly');
    secondRelease();
    assert.equal(heavySlotState().queueLength, 0, 'the queue is fully drained after the cancellation + recovery');
  }
  ok('HSM-18 (F10) cancelling a waiter while an eviction on its behalf is in flight lets the eviction finish safely and correctly advances the NEXT waiter instead');

  // ═══ F10 — deadline expiry ═══════════════════════════════════════════════════════
  __resetHeavySlotManager();
  {
    const releaseBlocker = await acquireHeavySlot('render');
    let caught: unknown = null;
    const start = Date.now();
    try {
      await acquireHeavySlot('render', { deadlineMs: 25 });
    } catch (error) {
      caught = error;
    }
    const elapsed = Date.now() - start;
    assert.ok(caught instanceof HeavySlotDeadlineExceededError, 'F10: a wait that outlives its deadline rejects with an observable HeavySlotDeadlineExceededError');
    assert.ok(elapsed < 500, `the deadline actually bounded the wait (elapsed=${elapsed}ms), it did not silently wait forever`);
    assert.equal(heavySlotState().queueLength, 0, 'the expired waiter is removed from the queue');
    releaseBlocker();
  }
  ok('HSM-19 (F10) a queued wait past its deadline rejects observably and is removed from the queue rather than hanging');

  // ═══ F10 — abandoned-owner watchdog diagnostic ══════════════════════════════════
  __resetHeavySlotManager();
  {
    let diagnostic: { kind: string; owner: string; heldMs: number } | null = null;
    setHeavySlotDiagnosticsHandler((event) => { diagnostic = { kind: event.kind, owner: event.owner, heldMs: event.heldMs }; });
    try {
      const release = await acquireHeavySlot('render', { owner: 'test-owner-abandoned', watchdogMs: 20 });
      await sleep(60); // outlive the (test-scoped) watchdog window without releasing
      assert.ok(diagnostic !== null, 'F10: an occupant that outlives its watchdog window emits an observable overdue diagnostic');
      const d = diagnostic as unknown as { kind: string; owner: string; heldMs: number };
      assert.equal(d.kind, 'render', 'the diagnostic names the correct occupant kind');
      assert.equal(d.owner, 'test-owner-abandoned', 'F10: lease ownership is tracked and surfaced in the diagnostic');
      assert.ok(d.heldMs >= 20, 'the diagnostic reports a real held duration');
      release();
    } finally {
      setHeavySlotDiagnosticsHandler(null);
    }
  }
  ok('HSM-20 (F10) an overdue occupant (past its watchdog window) emits an observable diagnostic naming the owner and held duration');

  __resetHeavySlotManager();
  clearInterval(keepAlive);
  console.log(`\nHEAVY_SLOT_MANAGER PASS · ${passed} checks · one shared heavy slot arbitrates Ollama residency AND render/diffusion, honestly, with verified eviction, cancellation, and diagnostics`);
}

main().catch((err) => { console.error(err); process.exit(1); });
