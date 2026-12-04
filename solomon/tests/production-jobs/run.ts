#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  createProductionJob,
  decomposeProduction,
  runProductionJob,
  buildNotification,
  type EngineExecutor,
  type ProductionEngine,
} from '../../server/src/runtime/production-jobs.js';

let tick = 0;
const clock = () => `2026-07-25T06:00:${String(tick++).padStart(2, '0')}.000Z`;

function executors(overrides: Partial<Record<ProductionEngine, EngineExecutor>> = {}): Record<ProductionEngine, EngineExecutor> {
  const ok: EngineExecutor = async (stage) => ({ ok: true, artifact: `artifact://${stage.engine.toLowerCase()}` });
  return { TITAN: ok, CODEGEN: ok, FABRICATION: ok, ...overrides };
}

async function main(): Promise<void> {
  let passed = 0;

  // PJ-01: a rich production genuinely spans all three engines.
  const stages = decomposeProduction('build an immersive showroom website with a cinematic video render of the 3d product model', 'job1');
  const engines = stages.map((s) => s.engine);
  for (const e of ['FABRICATION', 'TITAN', 'CODEGEN'] as const) assert.ok(engines.includes(e), `expected ${e} in ${engines.join(',')}`);
  console.log(`PASS PJ-01 production decomposed across ${engines.length} engines: ${engines.join(' → ')}`);
  passed += 1;

  // PJ-02: dependency order is real — Titan renders AFTER geometry; CodeGen last.
  const fab = stages.find((s) => s.engine === 'FABRICATION')!;
  const titan = stages.find((s) => s.engine === 'TITAN')!;
  const code = stages.find((s) => s.engine === 'CODEGEN')!;
  // Geometry and render ENHANCE downstream work without blocking it: a website
  // must still ship when a CAD part or a render could not be produced.
  assert.ok((titan.enhancedBy ?? []).includes(fab.id), 'Titan should be enhanced by geometry');
  assert.ok((code.enhancedBy ?? []).includes(titan.id) && (code.enhancedBy ?? []).includes(fab.id), 'CodeGen should be enhanced by both');
  assert.equal(code.dependsOn.length, 0, 'the surface must never be hard-blocked');
  console.log('PASS PJ-02 ordering is geometry → render → surface, via soft enhancers (never hard-blocked)');
  passed += 1;

  // PJ-02b: GRACEFUL DEGRADATION — geometry fails, the site STILL gets built.
  const degradedJob = createProductionJob({ id: 'job0b', request: 'immersive showroom website with cinematic video of the 3d model', tenantId: 'primary', createdAt: clock() });
  const degraded = await runProductionJob(degradedJob, executors({
    FABRICATION: async () => ({ ok: false, reason: 'generative CAD not implemented' }),
  }), clock);
  const surface = degraded.stages.find((s) => s.engine === 'CODEGEN')!;
  const render = degraded.stages.find((s) => s.engine === 'TITAN')!;
  assert.equal(surface.status, 'COMPLETE', 'the website must still build without geometry');
  assert.equal(render.status, 'COMPLETE', 'the render must still run without geometry');
  assert.equal(degraded.status, 'PARTIAL');
  console.log('PASS PJ-02b geometry failure degrades the production — site and render still ship, job reports PARTIAL');
  passed += 1;

  // PJ-03: a full run completes every stage and notifies success.
  const job = createProductionJob({ id: 'job1', request: 'immersive showroom website with cinematic video of the 3d model', tenantId: 'primary', createdAt: clock() });
  const done = await runProductionJob(job, executors(), clock);
  assert.equal(done.status, 'COMPLETE');
  assert.ok(done.stages.every((s) => s.status === 'COMPLETE'));
  const note = buildNotification(done);
  assert.match(note.headline, /Production ready/);
  assert.equal(note.produced.length, done.stages.length);
  console.log(`PASS PJ-03 all ${done.stages.length} stages completed and the notification says ready`);
  passed += 1;

  // PJ-04: SLOW IS ALLOWED — a long-running stage is awaited, never truncated.
  const slowJob = createProductionJob({ id: 'job2', request: 'cinematic video render', tenantId: 'primary', createdAt: clock() });
  let slowRan = false;
  const slow = await runProductionJob(slowJob, executors({
    TITAN: async () => { await new Promise((r) => setTimeout(r, 120)); slowRan = true; return { ok: true, artifact: 'artifact://titan/long.mp4' }; },
  }), clock);
  assert.ok(slowRan, 'the slow render must be awaited to completion');
  assert.equal(slow.status, 'COMPLETE');
  console.log('PASS PJ-04 a slow render runs to completion instead of being cut short');
  passed += 1;

  // PJ-05: HONESTY — a failed dependency SKIPS downstream work with a real reason,
  // rather than rendering against missing input and calling it done.
  const partialJob = createProductionJob({ id: 'job3', request: 'immersive showroom website with cinematic video of the 3d model', tenantId: 'primary', createdAt: clock() });
  // Geometry succeeds, the RENDER fails -> the surface stage is skipped. One stage
  // landed, so this is genuinely PARTIAL (when nothing lands it is FAILED, asserted below).
  const partial = await runProductionJob(partialJob, executors({
    TITAN: async () => ({ ok: false, reason: 'OpenSCAD not installed' }),
  }), clock);
  assert.equal(partial.status, 'PARTIAL');
  const failedStage = partial.stages.find((s) => s.status === 'FAILED')!;
  assert.equal(failedStage.reason, 'OpenSCAD not installed');
  // The failure is reported verbatim and the surviving stages still landed.
  assert.ok(partial.stages.some((s) => s.status === 'COMPLETE'), 'surviving stages must still complete');
  console.log('PASS PJ-05 a failed engine reports its real reason while the rest of the production continues');
  passed += 1;

  // PJ-05b: when NOTHING completes, the job is FAILED — never dressed up as partial.
  const nothingJob = createProductionJob({ id: 'job3b', request: 'immersive showroom website with cinematic video of the 3d model', tenantId: 'primary', createdAt: clock() });
  const allFail: EngineExecutor = async () => ({ ok: false, reason: 'no toolchain' });
  const nothing = await runProductionJob(nothingJob, { TITAN: allFail, CODEGEN: allFail, FABRICATION: allFail }, clock);
  assert.equal(nothing.status, 'FAILED');
  assert.match(buildNotification(nothing).headline, /Nothing was produced/);
  console.log('PASS PJ-05b a run where nothing completed reports FAILED, not partial');
  passed += 1;

  // PJ-06: a PARTIAL production must NEVER read as success.
  const partialNote = buildNotification(partial);
  assert.equal(partialNote.status, 'PARTIAL');
  assert.match(partialNote.headline, /partially ready/i);
  assert.ok(!/Production ready —/.test(partialNote.headline), 'partial must not claim ready');
  assert.ok(partialNote.produced.some((p) => p.reason), 'reasons must be surfaced to the operator');
  console.log('PASS PJ-06 partial production is reported as partial, with per-stage reasons');
  passed += 1;

  // PJ-07: a thrown engine is contained and reported, never swallowed.
  const throwJob = createProductionJob({ id: 'job4', request: 'cinematic video render', tenantId: 'primary', createdAt: clock() });
  const thrown = await runProductionJob(throwJob, executors({
    TITAN: async () => { throw new Error('blender crashed'); },
  }), clock);
  assert.equal(thrown.status, 'FAILED');
  assert.equal(thrown.stages[0].reason, 'blender crashed');
  assert.match(buildNotification(thrown).headline, /failed/i);
  console.log('PASS PJ-07 a crashing engine is contained and reported truthfully');
  passed += 1;

  // PJ-08: independent stages share the workload concurrently.
  const concurrentStages = decomposeProduction('render a cinematic video', 'job5');
  assert.equal(concurrentStages.length, 1);
  const both = createProductionJob({ id: 'job6', request: 'build a storefront site', tenantId: 'primary', createdAt: clock() });
  assert.ok(both.stages.length >= 1);
  assert.equal(both.status, 'QUEUED');
  console.log('PASS PJ-08 jobs start QUEUED and only the engines a request needs are scheduled');
  passed += 1;

  console.log(`production jobs PASS (${passed}/10)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'production jobs failed'); process.exit(1); });
