import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the REAL engine runner the conductor injects: it adapts a decomposed hop onto the existing
// route-dispatch.planRoute (reuse, not a new engine), executes a READY plan on an activation edge, and
// reports honest {ok, artifact, detail} for every plan kind (READY / ANSWER / NEEDS / NONE) — then drives
// conductPursuit end-to-end so a BUILDABLE goal actually EXECUTES through the runner and records a win.
async function main() {
  initMetaGovernanceTestRuntime('pursuit-engine-runner-'); // isolate the learning ledger
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { createPursuitEngineRunner } = await import(join(root, 'server/src/runtime/pursuit-engine-runner.ts'));
  const { conductPursuit } = await import(join(root, 'server/src/runtime/pursuit-conductor.ts'));
  const ctx = { tenantId: 't1', userId: 'u1', conversationId: 'c1' };
  const hop = (segment: string, route: string) => ({ segment, route, consumesFromPrev: false });

  // ── READY + activation edge → the engine EXECUTES; the runner reports the real artifact + ok ──
  const readyRunner = createPursuitEngineRunner(ctx, {
    planRoute: async (route: string) => ({ kind: 'READY', spoken: `built via ${route}`, execute: async () => ({ spoken: `built via ${route}`, executed: true, artifactId: `art-${route}` }) }),
  });
  const built = await readyRunner(hop('build the landing page', 'codegen'), {} as any);
  assert.equal(built.ok, true, 'a READY plan on an activation command executes');
  assert.equal(built.artifact, 'art-codegen', 'the runner threads the engine artifact id back');
  assert.match(built.detail, /built via codegen/);
  console.log('PASS READY + activation → the engine executes and the real artifact is reported');

  // ── READY but NO activation edge → NOT executed, honest (never a fabricated win) ──
  const noActivation = createPursuitEngineRunner({ ...ctx, activated: false }, {
    planRoute: async () => ({ kind: 'READY', spoken: 'ready to build', execute: async () => ({ spoken: 'x', executed: true }) }),
  });
  const held = await noActivation(hop('build the landing page', 'codegen'), {} as any);
  assert.equal(held.ok, false, 'without activation a READY plan is NOT executed');
  assert.match(held.detail, /not executed/);
  console.log('PASS READY without activation → held, not executed (no fabricated win)');

  // ── ANSWER (read-only research/decision already resolved) → ok, it produced its part ──
  const answerRunner = createPursuitEngineRunner(ctx, { planRoute: async () => ({ kind: 'ANSWER', spoken: 'here is the grounded answer', spokenKind: 'reasoned' }) });
  const answered = await answerRunner(hop('research the background', 'research'), {} as any);
  assert.equal(answered.ok, true, 'a resolved read-only hop produced its part');
  assert.match(answered.detail, /grounded answer/);
  console.log('PASS ANSWER → a read-only hop counts as produced');

  // ── NEEDS (a missing fact) and NONE (no dispatch) → honest non-success ──
  const needsRunner = createPursuitEngineRunner(ctx, { planRoute: async () => ({ kind: 'NEEDS', slotId: 'merchant', question: 'Which business is this for?' }) });
  const needs = await needsRunner(hop('build the landing page', 'codegen'), {} as any);
  assert.equal(needs.ok, false); assert.match(needs.detail, /needs input/);
  const noneRunner = createPursuitEngineRunner(ctx, { planRoute: async () => ({ kind: 'NONE' }) });
  const none = await noneRunner(hop('do the thing', 'unknown'), {} as any);
  assert.equal(none.ok, false); assert.match(none.detail, /no engine dispatch/);
  console.log('PASS NEEDS / NONE → honest non-success, never a fake pass');

  // ── END-TO-END: the real runner drives conductPursuit — a BUILDABLE goal EXECUTES through it ──
  const conducted = await conductPursuit('build my CRM a booking page', { runEngine: readyRunner });
  assert.equal(conducted.phase, 'EXECUTED', 'the conductor plays the hop through the real runner');
  assert.equal(conducted.won, true, 'a verifiable build is proven by execution');
  assert.ok(conducted.results.length >= 1 && conducted.results.every((r: any) => r.ok), 'every hop executed');
  console.log('PASS end-to-end — the conductor executes a BUILDABLE pursuit through the real engine runner');

  console.log('\nALL PASS — the conductor has a REAL engine runner: reuses route-dispatch.planRoute, executes gated hops, reports honestly');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
