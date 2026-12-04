#!/usr/bin/env tsx
// REASONER TIER — the advisory decision analysis is placed and sized to what the 8 GB host can deliver
// (server/src/runtime/reasoner-tier.ts, wired into decision-reasoner.ts defaultReasoner).
//
// The defect (live 2026-10-02..10-06): under memory pressure the analysis was forced onto qwen3:0.6b with a 220-token
// budget inside the provider's 9 s pressure clamp; at the measured 7-10 tok/s that is ~27 s, so every call timed out
// ("Advisory model call returned an error: Ollama request timed out") and nothing was returned. Now:
//   1. the plan picks a RESIDENT model under pressure / mid-conversation, the preferred one only with headroom
//   2. the token budget always fits the effective timeout at the measured throughput
//   3. a budget too small for a sentence skips the call at once (the governed review stands, no 9 s wait)
//   4. a failed call degrades once: a resident model, half the tokens, never a new load of the bigger model
//   5. every reasoning call's tok/s is recorded and the median of recent calls is what the next plan uses
//   6. the default reasoner runs the plan end to end (fake runtime: no Ollama)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RT = mkdtempSync(join(tmpdir(), 'reasoner-tier-'));
mkdirSync(join(RT, 'data', 'sqlite'), { recursive: true });
process.env.NODE_ENV = 'test';
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:9';
process.env.OLLAMA_HOST = 'http://127.0.0.1:9';
delete process.env.SOLOMON_OLLAMA_DECISION_MODEL;

let pass = 0;
const ok = (name: string, cond: unknown, detail = ''): void => { assert.ok(cond, `${name} ${detail}`); pass += 1; console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`); };

async function main(): Promise<void> {
  const tier = await import('../../server/src/runtime/reasoner-tier.ts');
  const reasoner = await import('../../server/src/runtime/decision-reasoner.ts');

  // Footprints measured on the 8 GB M3 at num_ctx 4096 (/api/ps size_vram, 2026-10-06).
  const footprintMb = (m: string): number => (m.startsWith('qwen3:1.7b') ? 1581 : 773);
  const base = {
    preferred: 'qwen3:1.7b', fast: 'qwen3:0.6b', resident: [] as string[] | null, pressure: false, voiceActive: false,
    footprintMb, requestedTimeoutMs: 35_000, effectiveTimeoutMs: 35_000, maxTokens: 220, throughput: () => null as number | null, defaultTokensPerSecond: 8,
  };

  // ── 1) placement ───────────────────────────────────────────────────────────────────────────────────────────
  const roomy = tier.planReasonerTier(base);
  ok('RT-01 roomy: no pressure, not mid-conversation → the preferred model (qwen3:1.7b); the floor guard still decides its load', roomy.tier === 'roomy' && roomy.model === 'qwen3:1.7b' && roomy.why === 'preferred_cold_floor_guard_admits', roomy.why);
  const pressed = tier.planReasonerTier({ ...base, pressure: true, effectiveTimeoutMs: 9_000, resident: ['qwen3:0.6b'] });
  ok('RT-02 pressure: the RESIDENT fast model, no load, no eviction', pressed.tier === 'tight' && pressed.model === 'qwen3:0.6b' && pressed.why === 'memory_pressure:resident_qwen3:0.6b');
  const pressed17 = tier.planReasonerTier({ ...base, pressure: true, effectiveTimeoutMs: 9_000, resident: ['qwen3:1.7b'] });
  ok('RT-03 pressure with qwen3:1.7b already resident: use it (forcing 0.6b would swap the models)', pressed17.model === 'qwen3:1.7b' && pressed17.tier === 'tight');
  const voice = tier.planReasonerTier({ ...base, voiceActive: true, resident: ['qwen3:1.7b'] });
  ok('RT-04 mid-conversation: always the pinned fast model, even if the bigger one is resident', voice.model === 'qwen3:0.6b');
  const roomyCold = tier.planReasonerTier({ ...base, resident: ['qwen3:0.6b'] });
  ok('RT-05 roomy but the 1.7b is not resident: its budget pays for the cold load (~5.4 s)', roomyCold.overheadMs > tier.WARM_OVERHEAD_MS + 5_000 && roomyCold.numPredict < 220, `${roomyCold.numPredict} tokens`);
  const cold = tier.planReasonerTier({ ...base, pressure: true, effectiveTimeoutMs: 9_000, resident: [] });
  ok('RT-06 pressure, nothing resident: the fast model cold, budgeted for its load too', cold.tier === 'tight' && cold.model === 'qwen3:0.6b' && cold.overheadMs > tier.WARM_OVERHEAD_MS && cold.numPredict < pressed.numPredict, `${cold.numPredict} vs ${pressed.numPredict} tokens`);

  // ── 2) the token budget fits the time ─────────────────────────────────────────────────────────────────────────
  ok('RT-07 under the 9 s clamp at 8 tok/s the budget is ~50 tokens (two sentences), not 220', pressed.numPredict >= 40 && pressed.numPredict <= 60 && pressed.timeoutMs === 9_000, `${pressed.numPredict} tokens`);
  const old = 220 / 8 * 1000 + tier.WARM_OVERHEAD_MS;
  ok('RT-08 the old fixed 220-token call could not fit the clamp (that was the timeout)', old > 9_000, `${Math.round(old)} ms needed`);
  let allFit = true;
  for (const tps of [4, 8, 12, 30]) for (const timeout of [5_000, 9_000, 20_000, 35_000]) for (const resident of [[], ['qwen3:0.6b'], ['qwen3:1.7b']]) for (const pressure of [false, true]) {
    const p = tier.planReasonerTier({ ...base, pressure, resident, requestedTimeoutMs: timeout, effectiveTimeoutMs: pressure ? Math.min(timeout, 9_000) : timeout, throughput: () => tps });
    if (p.tier !== 'skip' && p.overheadMs + (p.numPredict / tps) * 1000 > p.timeoutMs) allFit = false;
    if (p.tier !== 'skip' && (p.numPredict < tier.MIN_USEFUL_TOKENS || p.numPredict > 220)) allFit = false;
  }
  ok('RT-09 for every throughput/timeout/residency/pressure combination the planned generation fits inside its timeout', allFit);
  const fast = tier.planReasonerTier({ ...base, pressure: true, effectiveTimeoutMs: 9_000, resident: ['qwen3:0.6b'], throughput: () => 30 });
  ok('RT-10 a faster measured rate buys a longer answer (capped at the caller\'s 220)', fast.numPredict > pressed.numPredict && fast.numPredict <= 220, `${fast.numPredict} tokens at 30 tok/s`);
  const skip = tier.planReasonerTier({ ...base, pressure: true, requestedTimeoutMs: 3_000, effectiveTimeoutMs: 3_000, resident: ['qwen3:0.6b'] });
  ok('RT-11 no room for a sentence: skip the call (the governed review stands at once)', skip.tier === 'skip' && skip.model === null, skip.why);
  ok('RT-12 a cold load is expected to cost ~3 s for 0.6b and ~5.4 s for 1.7b (measured 1.6-1.9 s / 5.4 s)', Math.abs(tier.expectedLoadMs(773) - 3164) < 5 && Math.abs(tier.expectedLoadMs(1581) - 5427) < 5);

  // ── 3) degrade ─────────────────────────────────────────────────────────────────────────────────────────────
  const failed = { tier: 'roomy' as const, model: 'qwen3:1.7b', numPredict: 180, timeoutMs: 35_000, overheadMs: 6_900, why: 'x' };
  const d1 = tier.planReasonerDegrade({ failed, fast: 'qwen3:0.6b', residentNow: ['qwen3:1.7b'], remainingMs: 20_000, effectiveTimeoutMs: 20_000, throughput: () => null, defaultTokensPerSecond: 8 });
  ok('RT-13 degrade: the failed model if it is resident now, half the tokens', d1?.model === 'qwen3:1.7b' && d1.numPredict === 90);
  const d2 = tier.planReasonerDegrade({ failed, fast: 'qwen3:0.6b', residentNow: ['qwen3:0.6b'], remainingMs: 9_000, effectiveTimeoutMs: 9_000, throughput: () => null, defaultTokensPerSecond: 8 });
  ok('RT-14 degrade: else the resident fast model, budgeted to the remaining time', d2?.model === 'qwen3:0.6b' && d2.numPredict <= 51 && d2.numPredict >= tier.MIN_USEFUL_TOKENS, `${d2?.numPredict} tokens`);
  ok('RT-15 degrade never loads a model: nothing resident → no retry', tier.planReasonerDegrade({ failed, fast: 'qwen3:0.6b', residentNow: [], remainingMs: 20_000, effectiveTimeoutMs: 20_000, throughput: () => null, defaultTokensPerSecond: 8 }) === null);
  ok('RT-16 degrade: no time left for a sentence → no retry', tier.planReasonerDegrade({ failed, fast: 'qwen3:0.6b', residentNow: ['qwen3:0.6b'], remainingMs: 2_000, effectiveTimeoutMs: 9_000, throughput: () => null, defaultTokensPerSecond: 8 }) === null);

  // ── 4) measured throughput ─────────────────────────────────────────────────────────────────────────────────
  tier.__resetThroughputForTests();
  ok('RT-17 an unmeasured model has no rate (the host default is used)', tier.measuredThroughput('qwen3:0.6b') === null);
  tier.recordGenerationThroughput('qwen3:0.6b', 99, 10_597);   // 9.3 tok/s (measured)
  tier.recordGenerationThroughput('qwen3:0.6b', 180, 24_468);  // 7.4 tok/s (measured)
  tier.recordGenerationThroughput('qwen3:0.6b', 86, 11_245);   // 7.6 tok/s (measured)
  tier.recordGenerationThroughput('qwen3:0.6b', 3, 100);       // too small to count
  ok('RT-18 the median of the recent measured rates', Math.abs(tier.measuredThroughput('qwen3:0.6b')! - 7.65) < 0.05, `${tier.measuredThroughput('qwen3:0.6b')!.toFixed(2)} tok/s`);
  ok('RT-19 tags are normalised (":latest")', tier.measuredThroughput('QWEN3:0.6b') !== null);

  // ── 5) the default reasoner end to end (fake runtime: no Ollama) ─────────────────────────────────────────────
  const calls: Array<{ model: string; maxTokens?: number; timeoutMs?: number }> = [];
  let script: Array<(o: { model?: string }) => Awaited<ReturnType<typeof import('../../server/src/runtime/ollama-local-provider.ts')['runOllamaLocalReasoning']>>> = [];
  const runtime = (over: Record<string, unknown> = {}) => ({
    run: async (_prompt: string, o: { model?: string; maxTokens?: number; timeoutMs?: number }) => { calls.push({ model: String(o.model), maxTokens: o.maxTokens, timeoutMs: o.timeoutMs }); return script.shift()!(o); },
    resident: async () => ['qwen3:0.6b'], pressure: () => true, voicePinned: () => false,
    footprintMb, throughput: () => null, effectiveTimeoutMs: (ms: number, p: boolean) => (p ? Math.min(ms, 9_000) : ms), defaultTokensPerSecond: () => 8,
    ...over,
  });
  const truncated = (o: { model?: string }) => ({ ok: false, endpoint: 'x', model: String(o.model), response: 'I would keep the price at $125 only if the residual is held for a year. Otherwise charge more up front and', completion: 'truncated' as const, error: 'Local generation reached its token budget; draft is incomplete.' });
  const timedOut = (o: { model?: string }) => ({ ok: false, endpoint: 'x', model: String(o.model), response: '', error: 'Ollama request timed out' });
  reasoner.__setReasonerRuntimeForTests(runtime());
  script = [truncated];
  const out1 = await reasoner.__defaultDecisionReasonerForTests('should I charge 125?', { timeoutMs: 35_000 });
  ok('RT-20 pressure: one call on the resident 0.6b, sized to the 9 s clamp (not 220 tokens)', calls.length === 1 && calls[0]!.model === 'qwen3:0.6b' && calls[0]!.maxTokens! <= 60 && calls[0]!.timeoutMs === 9_000, JSON.stringify(calls[0]));
  ok('RT-21 the capped answer is kept, cut to its last full sentence', out1 === 'I would keep the price at $125 only if the residual is held for a year.', String(out1));
  calls.length = 0;
  script = [timedOut, truncated];
  const out2 = await reasoner.__defaultDecisionReasonerForTests('should I charge 125?', { timeoutMs: 35_000 });
  ok('RT-22 a failed call degrades once: same resident model, half the tokens', calls.length === 2 && calls[1]!.model === 'qwen3:0.6b' && calls[1]!.maxTokens === Math.floor(calls[0]!.maxTokens! / 2) && out2 !== null, JSON.stringify(calls));
  calls.length = 0;
  reasoner.__setReasonerRuntimeForTests(runtime({ resident: async () => [] }));
  script = [timedOut];
  const out3 = await reasoner.__defaultDecisionReasonerForTests('should I charge 125?', { timeoutMs: 35_000 });
  ok('RT-23 nothing resident after a failure: no retry (a retry would be a new load) → null, the template stands', calls.length === 1 && out3 === null);
  calls.length = 0;
  reasoner.__setReasonerRuntimeForTests(runtime({ effectiveTimeoutMs: () => 2_500 }));
  const t0 = Date.now();
  const out4 = await reasoner.__defaultDecisionReasonerForTests('should I charge 125?', { timeoutMs: 2_500 });
  ok('RT-24 no time for a sentence: no model call at all, null at once', calls.length === 0 && out4 === null && Date.now() - t0 < 100);
  calls.length = 0;
  reasoner.__setReasonerRuntimeForTests(runtime({ pressure: () => false, resident: async () => [] }));
  script = [(o) => ({ ok: true, endpoint: 'x', model: String(o.model), response: 'Fine.', completion: 'complete' as const })];
  await reasoner.__defaultDecisionReasonerForTests('should I charge 125?', { timeoutMs: 35_000 });
  ok('RT-25 a roomy host still gets the preferred qwen3:1.7b with a full-sized budget', calls[0]!.model === 'qwen3:1.7b' && calls[0]!.maxTokens! > 150 && calls[0]!.timeoutMs === 35_000, JSON.stringify(calls[0]));
  reasoner.__setReasonerRuntimeForTests(null);

  console.log(`\nREASONER-TIER: ${pass}/${pass} checks passed.`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
