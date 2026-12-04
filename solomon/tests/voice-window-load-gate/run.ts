#!/usr/bin/env tsx
// VOICE WINDOW LOAD GATE — while the operator talks on the 8 GB floor only the small voice model loads, and under
// memory pressure batch/background loads shed before voice (owner, 2026-10-06). The pure decision, the bounded
// wait, and every wired choke point (admitLocalModelLoad, the reasoning admission, the startup preload, the coder
// slot, the coder-residency chat re-warm) are proven against a FAKE Ollama on loopback that records every request:
// a deferred load must never reach /api/generate. Last, the desktop voice pipeline's reader is pointed at the real
// GET /api/voice-tts/pipeline-state route to prove adaptive mode acts on the guardrail's own signal. No real model
// is loaded or unloaded.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/voice-window-load-gate/run.ts

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';

// Every storage boundary goes to a temp root BEFORE the runtime modules load (the provider records measured sizes).
const runtimeRoot = mkdtempSync(join(tmpdir(), 'voice-window-gate-'));
process.env.NODE_ENV = 'test';
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
for (const name of ['SOLOMON_OLLAMA_MODEL', 'SOLOMON_OLLAMA_CLASSIFIER_MODEL', 'SOLOMON_PINNED_FAST_MODEL', 'OLLAMA_MAX_LOADED_MODELS',
  'SOLOMON_VOICE_WINDOW_LOAD_GATE', 'SOLOMON_VOICE_ACTIVE_WINDOW_MS', 'SOLOMON_QWEN17_ALWAYS', 'SOLOMON_LOCAL_CODING_MODEL', 'SOLOMON_CODEGEN_KEEP_ALIVE']) delete process.env[name];

let passed = 0;
const ok = (cond: boolean, label: string): void => { assert.ok(cond, label); passed += 1; console.log(`  ok  ${label}`); };
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  // ── Fake Ollama on loopback ─────────────────────────────────────────────────────────────────────────────
  const seen: Array<{ path: string; model?: string; keepAlive?: unknown }> = [];
  let resident: string[] = ['qwen3:0.6b'];
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : {};
      seen.push({ path: req.url || '', model: json.model, keepAlive: json.keep_alive });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'qwen3:0.6b', size: 520e6 }, { name: 'qwen3:1.7b', size: 1.36e9 }, { name: 'qwen2.5-coder:3b', size: 1.93e9 }] })); return; }
      if (req.url === '/api/ps') { res.end(JSON.stringify({ models: resident.map((name) => ({ name, size: 600e6, context_length: 4096 })) })); return; }
      if (req.url === '/api/generate') {
        if (json.model && !resident.includes(json.model)) resident = [json.model]; // OLLAMA_MAX_LOADED_MODELS=1: a load evicts
        res.end(JSON.stringify({ response: '{"ok":true}', done: true, done_reason: 'stop', eval_count: 1 })); return;
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  process.env.SOLOMON_OLLAMA_ENDPOINT = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  const generates = (model?: string) => seen.filter((s) => s.path === '/api/generate' && (model === undefined || s.model === model)).length;

  const gate = await import('../../server/src/runtime/voice-window-load-gate.js');
  const pin = await import('../../server/src/runtime/voice-model-pin.js');
  const provider = await import('../../server/src/runtime/ollama-local-provider.js');
  const guardrail = await import('../../server/src/runtime/memory-pressure-guardrail.js');
  const floor = await import('../../server/src/runtime/floor-model-load-guard.js');
  const slot = await import('../../server/src/runtime/heavy-slot-manager.js');
  const admission = await import('../../server/src/runtime/heavy-job-admission.js');
  const { withCoderSlot, CoderResidencyHoldError } = await import('../../server/src/runtime/coding/coder-slot.js');
  const { withCoderModelResidency } = await import('../../server/src/runtime/coder-model-residency.js');
  const { modelLoadRefusalMessage, __setHostMemoryReaderForTests } = await import('../../server/src/runtime/ollama-model-load-guard.js');
  // Pin host memory: the suite proves the voice-window gate, not whatever RAM this machine has free right now.
  __setHostMemoryReaderForTests(async () => ({ totalBytes: 8 * 1024 ** 3, availableBytes: 6 * 1024 ** 3, pressureLevel: 'normal' }));

  const { decideVoiceWindowLoad } = gate;
  const PINNED = ['qwen3:0.6b'];
  const base = { enabled: true, inVoiceTurn: false, voiceWindowOpen: true, floorTier: true, pressure: false, pinnedModels: PINNED };
  const decide = (model: string, lane: 'live' | 'background' | 'batch', over: Partial<typeof base> = {}) => decideVoiceWindowLoad({ ...base, model, lane, ...over });

  try {
    // ── 1) The pure decision ────────────────────────────────────────────────────────────────────────────
    ok(decide('qwen3:1.7b', 'batch').reason === 'VOICE_WINDOW' && decide('qwen3:1.7b', 'batch').defer, 'voice window on the 8 GB floor: a batch load of the 1.7b general tier is deferred');
    ok(decide('qwen2.5-coder:3b', 'background').defer && decide('nomic-embed-text', 'background').defer, 'coder and embedding background loads are deferred too');
    ok(!decide('qwen3:0.6b', 'batch').defer && decide('qwen3:0.6b', 'batch').reason === 'PINNED', 'the pinned voice model is never deferred');
    ok(!decide('llama3.2', 'batch', { pinnedModels: ['llama3.2:latest'] }).defer, 'pinned tags match across ":latest"');
    ok(decide('qwen3:1.7b', 'live').reason === 'LIVE_LANE' && !decide('qwen3:1.7b', 'live', { pressure: true }).defer, 'a live load is never deferred, not even under pressure — voice degrades last');
    ok(decide('qwen2.5-coder:3b', 'background', { inVoiceTurn: true }).reason === 'VOICE_TURN', 'background work inside a voice turn is never blocked');
    ok(decide('qwen2.5-coder:3b', 'batch', { inVoiceTurn: true }).reason === 'VOICE_WINDOW', 'batch work a voice turn started is still batch: deferred');
    ok(decide('qwen3:1.7b', 'batch', { floorTier: false }).reason === 'ABOVE_FLOOR', 'hosts above the 8 GB floor are untouched by the voice window');
    ok(decide('qwen3:1.7b', 'batch', { voiceWindowOpen: false }).reason === 'NO_VOICE_WINDOW', 'nobody talking: loads as before');
    const shed = decide('qwen3:1.7b', 'background', { floorTier: false, voiceWindowOpen: false, pressure: true });
    ok(shed.defer && shed.reason === 'PRESSURE_SHED', 'memory pressure sheds background/batch loads first, on every tier');
    ok(!decide('qwen3:1.7b', 'batch', { enabled: false, pressure: true }).defer, 'SOLOMON_VOICE_WINDOW_LOAD_GATE=off disables the gate');

    // ── 2) Live wiring on the real voice clock ─────────────────────────────────────────────────────────────
    gate.__setVoiceWindowLoadGateDepsForTests({ floorTier: () => true });
    process.env.SOLOMON_VOICE_ACTIVE_WINDOW_MS = '400';
    pin.__resetVoiceModelPin();
    ok(!gate.gateVoiceWindowLoad('qwen3:1.7b', { lane: 'batch', caller: 'test' }).defer, 'no voice turn yet: admitted');
    pin.markVoiceTurn();
    const live = gate.gateVoiceWindowLoad('qwen3:1.7b', { lane: 'batch', caller: 'test-batch' });
    ok(live.defer && gate.recentVoiceWindowLoadDeferrals().at(-1)?.caller === 'test-batch', 'a voice turn opens the window: the deferral is recorded with its caller');
    const t0 = Date.now();
    const cleared = await gate.awaitVoiceWindowLoadClearance('qwen3:1.7b', { lane: 'batch', caller: 'test', maxWaitMs: 3000, pollMs: 1000 });
    ok(cleared.cleared && Date.now() - t0 >= 300 && Date.now() - t0 < 1500, `a batch caller waits for the window to close, paced to the close (${cleared.waitedMs} ms)`);
    // Batch work started INSIDE a voice turn inherits its scope for life; it must still see the window close.
    let insideCleared = false;
    await pin.runInVoiceTurn(async () => {
      const r = await gate.awaitVoiceWindowLoadClearance('qwen2.5-coder:3b', { lane: 'batch', caller: 'voice-started-build', maxWaitMs: 3000, pollMs: 100 });
      insideCleared = r.cleared && r.waitedMs >= 300;
    });
    ok(insideCleared, 'batch work started inside a voice turn waits for the conversation to pause, then proceeds (clock, not scope)');
    pin.markVoiceTurn();
    await assert.rejects(gate.requireVoiceWindowLoadClearance('qwen3:1.7b', { lane: 'batch', caller: 'test', maxWaitMs: 60 }),
      (e: any) => e instanceof gate.VoiceWindowLoadDeferredError && e.code === 'VOICE_WINDOW_LOAD_DEFERRED' && e.retryable === true);
    ok(true, 'a wait that does not clear is a thrown, retryable VoiceWindowLoadDeferredError');

    // ── 3) admitLocalModelLoad: the gate runs before any probe ─────────────────────────────────────────────
    pin.markVoiceTurn();
    seen.length = 0;
    const deferred = await provider.admitLocalModelLoad('qwen3.5:2b', 'build-loop', { lane: 'batch' });
    ok(!deferred.allow && deferred.reason === 'voice-window-deferred' && seen.length === 0, 'a batch load in the voice window is refused as deferred, with no Ollama probe at all');
    ok(/deferred/.test(modelLoadRefusalMessage(deferred)) && !/not enough memory/.test(modelLoadRefusalMessage(deferred)), 'its message says deferred, not "not enough memory"');
    const liveLoad = await provider.admitLocalModelLoad('qwen3.5:2b', 'vision-context');
    ok(liveLoad.reason !== 'voice-window-deferred' && seen.some((s) => s.path === '/api/ps'), 'the default live lane (an operator vision frame) goes to the load guard as before');

    // ── 4) Reasoning admission: background coder call deferred; in a voice turn or live, it runs ───────────
    seen.length = 0;
    const bg = await provider.runOllamaLocalReasoning('draft a function', { model: 'qwen2.5-coder:3b', priority: 'background', timeoutMs: 3000 });
    ok(bg.ok === false && /deferred/.test(bg.error || '') && generates() === 0, 'a background coder call outside the voice turn is deferred and never reaches /api/generate');
    const inTurn = await pin.runInVoiceTurn(() => provider.runOllamaLocalReasoning('draft a function', { model: 'qwen2.5-coder:3b', priority: 'background', timeoutMs: 3000 }));
    ok(inTurn.ok === true && generates('qwen2.5-coder:3b') === 1, 'the same call inside a voice turn runs — voice is never blocked');
    resident = ['qwen3:0.6b'];
    const liveCall = await provider.runOllamaLocalReasoning('draft a function', { model: 'qwen2.5-coder:3b', priority: 'live', timeoutMs: 3000 });
    ok(liveCall.ok === true && generates('qwen2.5-coder:3b') === 2, 'a live call outside the turn runs as before');
    resident = ['qwen3:0.6b'];
    const planner = await provider.runOllamaStructuredGeneration({ prompt: 'route', schema: { type: 'object' }, model: 'qwen3:0.6b', priority: 'background', timeoutMs: 3000 });
    ok(planner.ok === true && generates('qwen3:0.6b') >= 1, 'a background call on the pinned voice model (the planner) is never deferred');

    // ── 5) Startup preload: the 1.7b general warm is deferred, the pinned classifier still warms ───────────
    pin.markVoiceTurn();
    seen.length = 0;
    resident = [];
    process.env.SOLOMON_OLLAMA_MODEL = 'qwen3:1.7b';
    floor.__setFloorModelGuardDepsForTests({ totalBytes: 8 * 1024 ** 3, env: { SOLOMON_QWEN17_ALWAYS: '1' } });
    slot.__setHeavySlotRssReaderForTests(() => 100);
    await provider.preloadReasoningModel();
    ok(generates('qwen3:1.7b') === 0, 'the 1.7b general-tier warm is deferred in the voice window (it would evict the voice model)');
    ok(generates('qwen3:0.6b') === 1 && resident.includes('qwen3:0.6b'), 'the pinned classifier still warms');
    delete process.env.SOLOMON_OLLAMA_MODEL;
    floor.__resetFloorModelGuard();

    // ── 6) Coder slot: waits for the pause (bounded by the caller's box), then runs ────────────────────────
    pin.markVoiceTurn();
    let ran = 0;
    await assert.rejects(withCoderSlot('build-to-spec', async () => { ran += 1; return 'code'; }, { residency: false, deadlineMs: 150 }),
      (e: any) => e instanceof CoderResidencyHoldError && e.state === 'VOICE_WINDOW' && /not called/.test(e.message));
    ok(ran === 0, 'a coder run whose box lapses inside the voice window is a retryable VOICE_WINDOW hold; the model was not called');
    pin.markVoiceTurn();
    const coded = await withCoderSlot('build-to-spec', async () => { ran += 1; return 'code'; }, { residency: false, deadlineMs: 5000 });
    ok(coded === 'code' && ran === 1, 'with room in its box, the coder runs once the conversation pauses');

    // ── 7) Coder residency: the chat-model re-warm after a build is deferred in the voice window ──────────
    admission.__resetHeavyJobAdmission();
    admission.__setHeavyJobAdmissionDepsForTests({
      pressureDeferred: () => false, readAvailableMb: () => 6000, budget: () => admission.EIGHT_GB_M3_PROFILE,
      residentModels: () => ({ pinnedMb: 881, evictableMb: 0 }),
      acquireSlot: (kind: any, o: any) => slot.acquireHeavySlot(kind, { ...o, rssCeilingMb: 0, evictIdleOllamaModel: async () => ({ verified: true, found: [], released: [], failed: [] }) }),
    });
    const fakeResident = new Set(['qwen3:0.6b', 'qwen3:1.7b']);
    seen.length = 0;
    const out = await withCoderModelResidency(async ({ coderModel }) => { fakeResident.add(coderModel); pin.markVoiceTurn(); return 'built'; }, {
      restore: 'await',
      deps: {
        listResident: async () => [...fakeResident].map((name, i) => ({ name, recency: i })),
        unload: async (m: string) => { fakeResident.delete(m); return true; },
        pinnedFastModels: () => ['qwen3:0.6b'],
        profile: () => admission.EIGHT_GB_M3_PROFILE,
      },
    });
    const restored = out.state === 'READY' ? await out.restored : ['n/a'];
    ok(out.state === 'READY' && restored.length === 0 && generates('qwen3:1.7b') === 0, 'the 1.7b chat model is not re-warmed while the operator is talking; the next turn loads what it needs');
    ok(gate.recentVoiceWindowLoadDeferrals().some((d) => d.caller === 'coder-residency:restore'), 'that deferral is logged with its caller');

    // ── 8) Memory pressure sheds batch/background first, on any tier, never the voice model or a live load ─
    pin.__resetVoiceModelPin();
    gate.__setVoiceWindowLoadGateDepsForTests({ floorTier: () => false });
    guardrail.engageHeavyJobDeferral(60_000);
    const shedEmbed = await provider.admitLocalModelLoad('nomic-embed-text', 'knowledge', { lane: 'background' });
    ok(!shedEmbed.allow && shedEmbed.reason === 'pressure-shed', 'under pressure a background embedding load is shed (above the floor too)');
    const keptPinned = await provider.admitLocalModelLoad('qwen3:0.6b', 'reflex', { lane: 'background' });
    ok(keptPinned.reason !== 'pressure-shed', 'the pinned voice model is not shed');
    const keptLive = await provider.admitLocalModelLoad('qwen3.5:2b', 'vision-context');
    ok(keptLive.reason !== 'pressure-shed', 'a live load is not shed by this gate (the existing guards still bound it)');
    guardrail.__resetMemoryPressureGuardrail();
    const calm = await provider.admitLocalModelLoad('nomic-embed-text', 'knowledge', { lane: 'background' });
    ok(calm.reason !== 'pressure-shed' && calm.reason !== 'voice-window-deferred', 'pressure cleared, nobody talking: background loads go to the guard as before');

    // ── 9) The desktop pipeline reads THIS guardrail signal over the real route (no second signal) ──────────
    const require = createRequire(new URL('../../server/package.json', import.meta.url));
    const express = require('express');
    const { createVoiceTtsRouter } = await import('../../server/src/routes/voice-tts.js');
    const { readPipelinePressure } = await import('../../desktop/voice-pipeline.mjs');
    const app = express();
    app.use('/api/voice-tts', createVoiceTtsRouter());
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    try {
      const backendUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const calmRead = await readPipelinePressure({ backendUrl, timeoutMs: 2000 });
      ok(calmRead.known === true && calmRead.elevated === false && calmRead.signal === 'guardrail', 'the desktop reads "no pressure" from the guardrail route');
      guardrail.engageHeavyJobDeferral(60_000);
      const hotRead = await readPipelinePressure({ backendUrl, timeoutMs: 2000 });
      ok(hotRead.elevated === true && hotRead.signal === 'guardrail', 'an active pressure episode (heavyJobsDeferred) reaches the desktop pipeline as elevated');
      guardrail.__resetMemoryPressureGuardrail();
      pin.markVoiceTurn();
      const state = await (await fetch(`${backendUrl}/api/voice-tts/pipeline-state`)).json() as { data: Record<string, unknown> };
      ok(state.data.voiceWindowOpen === true && Object.keys(state.data).sort().join() === 'pressure,signal,voiceWindowOpen', 'the route carries two booleans and the signal name, nothing else');
    } finally { await new Promise<void>((r) => server.close(() => r())); }

    console.log(`voice-window-load-gate: ${passed}/${passed} passed`);
  } finally {
    gate.__resetVoiceWindowLoadGate();
    pin.__resetVoiceModelPin();
    guardrail.__resetMemoryPressureGuardrail();
    await new Promise<void>((r) => fake.close(() => r()));
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
