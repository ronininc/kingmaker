#!/usr/bin/env tsx
// ANSWER-LANE-BUDGET — every step of the answer lane (stable-knowledge model call, research, synthesis,
// and each call's Kimi/NIM overflow fallback) draws from ONE shared budget, so the lane can never exceed
// it no matter how slow each step is. Fake slow steps; no Ollama, no network. Budgets are scaled down
// (900 ms stands in for the 9 s voice budget) so the suite runs in about a second per scenario.

import assert from 'node:assert/strict';
import { createLaneBudget, answerLaneBudgetMs, VOICE_ANSWER_LANE_BUDGET_MS, TYPED_ANSWER_LANE_BUDGET_MS } from '../../server/src/runtime/answer-lane-budget.js';
import { runReasoningWithFallback, MIN_TIER_BUDGET_MS } from '../../server/src/runtime/inference/reasoning-router.js';

let passed = 0;
const ok = (cond: boolean, label: string): void => { assert.ok(cond, label); passed += 1; };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SLACK_MS = 150;

// A fake tier that ignores its timeout entirely (the real failure: a heavy-slot wait / queue that does
// not honour timeoutMs) and records the timeout it was handed.
function slowTier<T>(ms: number, value: T, seen: Array<number | undefined>) {
  return async (_prompt: string, opts: { timeoutMs?: number } = {}): Promise<T> => { seen.push(opts.timeoutMs); await sleep(ms); return value; };
}

async function main(): Promise<void> {
  // ── 0) Budget sizes: voice 9 s, typed 18 s (unchanged), env-overridable ────────
  ok(answerLaneBudgetMs('voice', {}) === VOICE_ANSWER_LANE_BUDGET_MS && VOICE_ANSWER_LANE_BUDGET_MS === 9_000, 'voice budget is 9s');
  ok(answerLaneBudgetMs('text', {}) === TYPED_ANSWER_LANE_BUDGET_MS && TYPED_ANSWER_LANE_BUDGET_MS === 18_000, 'typed budget is 18s');
  ok(answerLaneBudgetMs('voice', { SOLOMON_VOICE_ANSWER_LANE_BUDGET_MS: '7000' }) === 7_000, 'voice budget env override');

  // ── 1) Pure clamp math on a fake clock ─────────────────────────────────────────
  let t = 1_000;
  const clocked = createLaneBudget(9_000, () => t);
  ok(clocked.stepTimeoutMs(6_000) === 6_000, 'first step gets its own 6s cap');
  t += 6_000;
  ok(clocked.stepTimeoutMs(10_000) === 3_000, 'research gets only the 3s left, not 10s');
  t += 3_000;
  ok(clocked.stepTimeoutMs(8_000) === 0 && !clocked.has(1), 'synthesis gets 0 once the budget is spent');

  // ── 2) The whole lane with fake slow steps stays within budget + slack ────────
  {
    const BUDGET = 900;
    const started = Date.now();
    const lane = createLaneBudget(BUDGET);
    const localSeen: Array<number | undefined> = [];
    const nimSeen: Array<number | undefined> = [];
    // Step 1: stable-knowledge model call. Local takes 600 ms and fails; NIM would take 800 ms.
    const modelFirst = await runReasoningWithFallback('q', { timeoutMs: lane.stepTimeoutMs(600), nimTimeoutMs: 600, deadlineAt: lane.deadlineAt, minAcceptableChars: 2 }, {
      localReasoner: slowTier(600, { ok: false, endpoint: '', model: 'fake', response: '', error: 'timeout' }, localSeen) as never,
      kimiConfigured: () => false,
      nimConfigured: () => true,
      nimReasoner: slowTier(800, { ok: true, model: 'nim', response: 'a nim answer that is long enough', latencyMs: 800 }, nimSeen) as never,
    });
    ok(!modelFirst.ok, 'model-first failed inside the budget (NIM fallback could not fit)');
    ok((nimSeen[0] ?? 0) <= BUDGET - 600 + 20, `NIM fallback was handed only the remaining budget (got ${nimSeen[0]})`);
    // Step 2: research — a 2 s fake read, bounded by what is left.
    const research = await lane.race(async () => { await sleep(2_000); return 'grounded summary'; }, 1_000, () => 'TIMEOUT');
    ok(research === 'TIMEOUT', 'research beyond the remaining budget returns the honest timeout');
    // Step 3: synthesis — must not start (or must be cut) with nothing left.
    const synth = await runReasoningWithFallback('s', { timeoutMs: lane.stepTimeoutMs(800), deadlineAt: lane.deadlineAt }, {
      localReasoner: slowTier(800, { ok: true, endpoint: '', model: 'fake', response: 'synthesized answer long enough' }, []) as never,
      kimiConfigured: () => false, nimConfigured: () => false,
    });
    ok(!synth.ok && /lane-budget-exhausted/.test(String(synth.error)), `synthesis refused once the budget is gone (${synth.error})`);
    const total = Date.now() - started;
    ok(total <= BUDGET + SLACK_MS, `whole lane took ${total}ms, budget ${BUDGET}ms + ${SLACK_MS}ms slack`);
  }

  // ── 3) A tier that ignores its timeout is abandoned at the deadline ─────────────
  {
    const started = Date.now();
    const deadlineAt = Date.now() + 1_000;
    const r = await runReasoningWithFallback('q', { timeoutMs: 5_000, deadlineAt }, {
      localReasoner: slowTier(3_000, { ok: true, endpoint: '', model: 'fake', response: 'too late to matter at all' }, []) as never,
      kimiConfigured: () => false, nimConfigured: () => false,
    });
    const took = Date.now() - started;
    ok(!r.ok && took >= 900 && took <= 1_000 + SLACK_MS, `hung local tier abandoned at the deadline (${took}ms, ${r.error})`);
  }

  // ── 4) Kimi then NIM share the one budget — neither gets a fresh full timeout ─
  {
    const started = Date.now();
    const deadlineAt = Date.now() + 1_000;
    const kimiSeen: Array<number | undefined> = [];
    const nimSeen: Array<number | undefined> = [];
    const r = await runReasoningWithFallback('q', { timeoutMs: 4_000, kimiTimeoutMs: 4_000, nimTimeoutMs: 4_000, deadlineAt }, {
      localReasoner: slowTier(100, { ok: false, endpoint: '', model: 'fake', response: '', error: 'x' }, []) as never,
      kimiConfigured: () => true,
      kimiReasoner: slowTier(700, { ok: false, model: 'kimi', response: '', latencyMs: 700, error: 'kimi slow' }, kimiSeen) as never,
      nimConfigured: () => true,
      nimReasoner: slowTier(2_000, { ok: true, model: 'nim', response: 'late nim answer long enough', latencyMs: 2_000 }, nimSeen) as never,
    });
    const took = Date.now() - started;
    ok((kimiSeen[0] ?? 99_999) <= 1_000, `Kimi handed ≤ remaining budget (${kimiSeen[0]})`);
    ok(nimSeen.length === 0 || (nimSeen[0] ?? 99_999) <= 300, `NIM handed only the scraps or skipped (${nimSeen[0]})`);
    ok(!r.ok && took <= 1_000 + SLACK_MS, `three tiers stayed inside one 1s budget (${took}ms)`);
  }

  // ── 5) No deadline → behaviour unchanged (each tier keeps its own timeout) ──────
  {
    const seen: Array<number | undefined> = [];
    const r = await runReasoningWithFallback('q', { timeoutMs: 6_000, minAcceptableChars: 2 }, {
      localReasoner: slowTier(10, { ok: true, endpoint: '', model: 'fake', response: 'hola' }, seen) as never,
      kimiConfigured: () => false, nimConfigured: () => false,
    });
    ok(r.ok && seen[0] === 6_000, 'without deadlineAt the caller timeout passes through untouched');
  }

  ok(MIN_TIER_BUDGET_MS > 0, 'a tier needs a minimum budget to start');
  console.log(`answer-lane-budget: ${passed} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
