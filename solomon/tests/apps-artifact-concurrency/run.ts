#!/usr/bin/env tsx
/**
 * APPS ARTIFACT-CONCURRENCY SUITE (Codex Wave 11 finding 3826913021)
 *
 * The PAID artifact producers POST /api/apps/appforge/build (→ ZIP) and POST /api/apps/leadengine/run
 * (→ CSV) each start a heavy job INLINE — a local-model build, or a DNS-heavy lead pipeline. They USED to
 * start every request immediately with no in-flight cap, so one entitled account firing concurrent requests
 * could saturate the shared server (the anonymous planner already caps itself; these paid routes did not).
 *
 * The fix adds a shared bounded-concurrency limiter (global + per-principal in-flight caps) that sheds with
 * 429 ARTIFACT_LANE_BUSY BEFORE the job starts. This suite proves:
 *   AC-01  the pure limiter enforces the global cap
 *   AC-02  the pure limiter enforces the per-principal cap, and release frees slots
 *   AC-03  /appforge/build consults the limiter (at global cap → 429, runBuild never reached)
 *   AC-04  /leadengine/run consults the limiter (at global cap → 429, runPipeline never reached)
 *
 * GATE SENSITIVITY: remove the `if (!tryAcquireArtifactSlot(principal)) { ...429... }` guard from either
 * route and AC-03/AC-04 flip — the handler falls through to runBuild/runPipeline (a real heavy job) instead
 * of shedding.
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  console.log('\n=== APPS ARTIFACT-CONCURRENCY SUITE ===\n');
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-apps-concurrency-'));
  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();
  const { appsRouter, __artifactLane } = await import('../../server/src/routes/apps.js');

  // ── Pure limiter ──────────────────────────────────────────────────────────
  __artifactLane.reset();
  const { global: G, perPrincipal: P } = __artifactLane.caps;
  assert.ok(G >= 1 && P >= 1, 'caps are positive');

  // AC-01: fill the global cap with DISTINCT principals; the next distinct principal is refused.
  __artifactLane.reset();
  for (let i = 0; i < G; i += 1) assert.equal(__artifactLane.tryAcquire(`acct:g${i}`), true, `slot ${i} within global cap`);
  assert.equal(__artifactLane.tryAcquire('acct:over'), false, 'a request beyond the global cap is refused');
  console.log('PASS AC-01 global in-flight cap enforced');

  // AC-02: per-principal cap, and release frees a slot.
  __artifactLane.reset();
  for (let i = 0; i < P; i += 1) assert.equal(__artifactLane.tryAcquire('acct:solo'), true, `per-principal slot ${i}`);
  assert.equal(__artifactLane.tryAcquire('acct:solo'), false, 'same principal beyond its cap is refused');
  __artifactLane.release('acct:solo');
  assert.equal(__artifactLane.tryAcquire('acct:solo'), true, 'release frees a per-principal slot');
  console.log('PASS AC-02 per-principal cap enforced; release frees slots');

  // ── Route consults the limiter ──────────────────────────────────────────────
  // Pull the FINAL handler off a route (skipping the auth/tier middleware — we stub the session directly).
  function finalHandler(path: string): (req: unknown, res: unknown) => unknown {
    const stack = (appsRouter as unknown as {
      stack: Array<{ route?: { path: string; stack: Array<{ method: string; handle: (...a: unknown[]) => unknown }> } }>;
    }).stack;
    for (const layer of stack) {
      if (layer.route && layer.route.path === path) {
        const posts = layer.route.stack.filter((e) => e.method === 'post');
        if (posts.length) return posts[posts.length - 1].handle as (req: unknown, res: unknown) => unknown;
      }
    }
    throw new Error(`route handler not found: POST ${path}`);
  }

  interface MockRes { statusCode: number; body: any; done: Promise<void>; status: (c: number) => MockRes; json: (b: unknown) => MockRes; }
  function call(handler: (req: unknown, res: unknown) => unknown, body: Record<string, unknown>): MockRes {
    let resolveDone!: () => void;
    const res: MockRes = {
      statusCode: 0, body: undefined,
      done: new Promise<void>((r) => { resolveDone = r; }),
      status(code) { this.statusCode = code; return this; },
      json(payload) { if (this.statusCode === 0) this.statusCode = 200; this.body = payload; resolveDone(); return this; },
    };
    const req = {
      body,
      ip: '203.0.113.7',
      socket: { remoteAddress: '203.0.113.7' },
      solomonAuthSession: { account: { id: 'acct-entitled', defaultTenantId: 't', role: 'MERCHANT', accountStatus: 'ACTIVE' } },
    };
    Promise.resolve(handler(req, res)).catch((e) => { res.body = { thrown: String(e) }; resolveDone(); });
    return res;
  }

  // AC-03: /appforge/build at the global cap sheds 429 BEFORE reaching runBuild (which would need a model).
  __artifactLane.reset();
  for (let i = 0; i < G; i += 1) __artifactLane.tryAcquire(`acct:fill${i}`); // fill the global cap
  const build = call(finalHandler('/appforge/build'), { prompt: 'a todo app' });
  await build.done;
  assert.equal(build.statusCode, 429, 'build sheds 429 when the artifact lane is full');
  assert.equal(build.body?.state, 'ARTIFACT_LANE_BUSY');
  console.log('PASS AC-03 /appforge/build consults the limiter (429 before runBuild)');

  // AC-04: /leadengine/run at the global cap sheds 429 BEFORE reaching runPipeline (which would do DNS).
  __artifactLane.reset();
  for (let i = 0; i < G; i += 1) __artifactLane.tryAcquire(`acct:fill${i}`);
  const run = call(finalHandler('/leadengine/run'), { yourBusiness: 'roofing', target: 'HOAs', area: 'Phoenix AZ' });
  await run.done;
  assert.equal(run.statusCode, 429, 'run sheds 429 when the artifact lane is full');
  assert.equal(run.body?.state, 'ARTIFACT_LANE_BUSY');
  console.log('PASS AC-04 /leadengine/run consults the limiter (429 before runPipeline)');

  __artifactLane.reset();
  console.log('\napps artifact-concurrency PASS (4/4)');
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
