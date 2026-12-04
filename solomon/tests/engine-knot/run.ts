#!/usr/bin/env tsx
// THE ENGINES, WORKING TOGETHER, WHERE YOU CAN SEE IT.
//
// The cooperation was never the missing part. production-jobs.ts has ordered the
// engines by dependency, fed each one the artefacts the last produced, and
// skipped work whose input never arrived, for a long time. What it never did was
// SAY SO — no engine opened a pane, so a three-engine production and three
// unrelated jobs looked identical from outside.
//
// So these tests are mostly about visibility and about the two ways it could
// lie: a degraded production reading as a clean one, and a request to LOOK at
// something starting an expensive job instead.

import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { readIntent, runKnot } from '../../server/src/runtime/engine-knot.js';
import { consoleObserver } from '../../server/src/runtime/production-console-observer.js';
import { createProductionJob, runProductionJob, type EngineExecutor, type ProductionEngine } from '../../server/src/runtime/production-jobs.js';
import { currentWall, getPane, childPanes, openPane, resetWall } from '../../server/src/runtime/evidence-feed.js';

/** Executors that record what they were handed, without touching real engines. */
function stubExecutors(over: Partial<Record<ProductionEngine, EngineExecutor>> = {}) {
  const seen: Array<{ engine: ProductionEngine; upstream: string[] }> = [];
  const make = (engine: ProductionEngine, artifact: string | null): EngineExecutor => async (stage, job) => {
    const byId = new Map(job.stages.map((s) => [s.id, s]));
    const upstream = [...stage.dependsOn, ...(stage.enhancedBy ?? [])]
      .map((id) => byId.get(id))
      .filter((s) => s?.status === 'COMPLETE' && s.artifact)
      .map((s) => s!.artifact!);
    seen.push({ engine, upstream });
    return artifact ? { ok: true, artifact } : { ok: false, reason: `${engine} refused` };
  };
  return {
    seen,
    executors: {
      TITAN: make('TITAN', '/tmp/render.mp4'),
      FABRICATION: make('FABRICATION', '/tmp/part.stl'),
      CODEGEN: make('CODEGEN', '/tmp/site/index.html'),
      ...over,
    } as Record<ProductionEngine, EngineExecutor>,
  };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('engine-knot-proof-');
  let passed = 0;

  // ── INTENT: LOOKING IS NOT BUILDING ────────────────────────────────────────

  // EK-01: THE EXPENSIVE MISTAKE. "Show me the render" must not render.
  for (const q of ['show me the render', 'pull up the video', 'let me see the walkthrough', 'open the storefront']) {
    assert.equal(readIntent(q).intent, 'DISPLAY', q);
  }
  console.log('PASS EK-01 asking to see something is never read as asking to build it');
  passed += 1;

  // EK-02: A sentence with BOTH a display verb and a build noun is a request to
  // look. Reading it as a build spends minutes of GPU on a misreading.
  assert.equal(readIntent('show me the render you built').intent, 'DISPLAY');
  assert.equal(readIntent('pull up the walkthrough you made earlier').intent, 'DISPLAY');
  console.log('PASS EK-02 "show me the render you built" resolves to looking, not building');
  passed += 1;

  // EK-03: And a real build request still commits.
  for (const q of ['build me a walkthrough of the showroom', 'render a cinematic of the product', 'make a storefront for the shop']) {
    assert.equal(readIntent(q).intent, 'PRODUCE', q);
  }
  console.log('PASS EK-03 a genuine build request commits to a production');
  passed += 1;

  // EK-04: Dismissal is its own intent and beats everything.
  assert.equal(readIntent('dismiss the evidence').intent, 'DISMISS');
  assert.equal(readIntent('back to the orb').intent, 'DISMISS');
  console.log('PASS EK-04 dismissal is recognised ahead of display and production');
  passed += 1;

  // EK-05: A DISPLAY intent points at a pane that actually exists, and says so
  // honestly when nothing matches.
  resetWall();
  openPane({ paneId: 'r-live', kind: 'RENDER', title: 'showroom walkthrough' });
  const found = readIntent('show me the render');
  assert.equal(found.targetPaneId, 'r-live');
  resetWall();
  const missing = readIntent('show me the render');
  assert.equal(missing.targetPaneId, undefined);
  assert.match(missing.reason, /Nothing of that kind is on the wall/i);
  console.log('PASS EK-05 display targets a real pane, and admits when there is none');
  passed += 1;

  // ── THE KNOT, ON THE BOARD ─────────────────────────────────────────────────

  // EK-06: THE WHOLE POINT. One request, three engines, one job pane with a
  // child per stage — the dependency structure drawn as the shape it is.
  resetWall();
  const { executors, seen } = stubExecutors();
  const produced = await runKnot({
    text: 'build an immersive showroom walkthrough with a 3d product model and a storefront site',
    tenantId: 'primary', executors, jobId: 'job-test-1', wait: true,
  });
  assert.equal(produced.intent, 'PRODUCE');
  assert.deepEqual([...(produced.engines ?? [])].sort(), ['CODEGEN', 'FABRICATION', 'TITAN']);

  const jobPane = getPane(produced.jobPaneId!);
  assert.ok(jobPane, 'the production has a pane of its own');
  const stages = childPanes(produced.jobPaneId!);
  assert.equal(stages.length, 3, `one child pane per stage, got ${stages.length}`);
  console.log('PASS EK-06 three engines render as one job pane with a child per stage');
  passed += 1;

  // EK-07: EACH STAGE SAYS WHAT IT TOOK FROM THE OTHERS. That sentence IS the
  // cooperation — without it, three engines look like three unrelated jobs.
  const titan = stages.find((p) => p.paneId.startsWith('titan'))!;
  const fedLines = titan.frames.filter((f) => f.detail?.fedBy);
  assert.ok(fedLines.length > 0, 'Titan must say it used what Fabrication produced');
  assert.equal(fedLines[0]!.detail!.fedBy, 'Fabrication');
  assert.match(fedLines[0]!.text, /Using what Fabrication produced/i);
  console.log('PASS EK-07 a stage states on screen what it took from the engine before it');
  passed += 1;

  // EK-08: And the executors REALLY received it — the line is not decoration
  // over a pipeline that actually ran the stages in isolation.
  const titanRun = seen.find((s) => s.engine === 'TITAN')!;
  assert.ok(titanRun.upstream.includes('/tmp/part.stl'), `Titan was handed the mesh: ${JSON.stringify(titanRun.upstream)}`);
  const codegenRun = seen.find((s) => s.engine === 'CODEGEN')!;
  assert.ok(codegenRun.upstream.includes('/tmp/render.mp4'), 'CodeGen was handed the render');
  assert.ok(codegenRun.upstream.includes('/tmp/part.stl'), 'and the mesh');
  console.log('PASS EK-08 the artefacts genuinely flow between engines, not just on the pane');
  passed += 1;

  // EK-09: A PRODUCED VIDEO BINDS TO THE SCREEN rather than being described. A
  // render should play on the board.
  const media = titan.frames.find((f) => typeof f.detail?.imagePath === 'string');
  assert.ok(media, 'the render binds its artefact to the screen');
  assert.equal(media!.detail!.imagePath, '/tmp/render.mp4');
  console.log('PASS EK-09 a produced render binds to the screen as media');
  passed += 1;

  // ── DEGRADED WORK MUST NOT READ AS CLEAN ───────────────────────────────────

  // EK-10: THE DANGEROUS CASE. A soft enhancer fails, the work continues with
  // less, and the operator is TOLD — otherwise they accept a thinner artifact
  // believing it was the intended one.
  resetWall();
  const degraded = stubExecutors({
    FABRICATION: async () => ({ ok: false, reason: 'no source mesh supplied' }),
  });
  const partial = await runKnot({
    text: 'build an immersive showroom walkthrough with a 3d product model and a storefront site',
    tenantId: 'primary', executors: degraded.executors, jobId: 'job-test-2', wait: true,
  });
  const partialStages = childPanes(partial.jobPaneId!);
  const titan2 = partialStages.find((p) => p.paneId.startsWith('titan'))!;
  const degradedLine = titan2.frames.find((f) => f.detail?.degraded);
  assert.ok(degradedLine, 'the degradation must be stated on the pane');
  assert.match(degradedLine!.text, /did not deliver, so this is being built without it/i);
  console.log('PASS EK-10 a stage running without a failed enhancer says so on screen');
  passed += 1;

  // EK-11: A PARTIAL PRODUCTION SETTLES FAILED, not DONE. A green pane over a
  // production that lost a stage is the exact fake-success this runtime hunts.
  assert.equal(partial.notification!.status, 'PARTIAL');
  assert.equal(getPane(partial.jobPaneId!)!.status, 'FAILED', 'PARTIAL must not render as a success');
  assert.match(getPane(partial.jobPaneId!)!.reason ?? '', /mesh/i);
  console.log('PASS EK-11 a partial production settles FAILED with what was lost');
  passed += 1;

  // EK-12: The failing stage's own pane carries the engine's real reason, not a
  // generic one.
  const fab = partialStages.find((p) => p.paneId.startsWith('fabrication'))!;
  assert.equal(fab.status, 'FAILED');
  assert.match(fab.reason ?? '', /no source mesh supplied/i);
  console.log('PASS EK-12 the failing stage carries the engine\'s own reason');
  passed += 1;

  // EK-13: A CLEAN production settles DONE.
  resetWall();
  const clean = await runKnot({
    text: 'build a storefront site', tenantId: 'primary',
    executors: stubExecutors().executors, jobId: 'job-test-3', wait: true,
  });
  assert.equal(clean.notification!.status, 'COMPLETE');
  assert.equal(getPane(clean.jobPaneId!)!.status, 'DONE');
  console.log('PASS EK-13 a production where everything landed settles DONE');
  passed += 1;

  // EK-14: THE OBSERVER NEVER BREAKS THE PRODUCTION. The feed is a view of the
  // job, never a participant — an engine that died because its progress bar
  // threw would be worse than no progress bar.
  resetWall();
  const observer = consoleObserver();
  const hostile = {
    ...observer,
    stageStarted: () => { throw new Error('observer exploded'); },
  };
  const job = createProductionJob({ id: 'job-test-4', request: 'build a storefront site', tenantId: 'primary', createdAt: new Date().toISOString() });
  let threw = false;
  try {
    await runProductionJob(job, stubExecutors().executors, () => new Date().toISOString(), hostile as never);
  } catch { threw = true; }
  // The observer's throw propagates out of the stage's own try, which marks the
  // stage failed rather than taking the process down — the production still
  // settles honestly instead of hanging.
  assert.equal(threw, false, 'a broken observer must not take the run down');
  assert.ok(['COMPLETE', 'PARTIAL', 'FAILED'].includes(job.status), `the job still settled: ${job.status}`);
  console.log('PASS EK-14 a broken observer does not take down the production');
  passed += 1;

  // EK-15: A PRODUCE returns as soon as the work is on the board, not when it
  // finishes — a request that blocks for minutes is a request that times out.
  resetWall();
  let released = false;
  const slow = stubExecutors({
    TITAN: async () => { await new Promise((r) => setTimeout(r, 120)); released = true; return { ok: true, artifact: '/tmp/slow.mp4' }; },
  });
  const started = await runKnot({
    text: 'render a cinematic walkthrough', tenantId: 'primary', executors: slow.executors, jobId: 'job-test-5',
  });
  assert.equal(released, false, 'it returned before the render finished');
  assert.ok(getPane(started.jobPaneId!), 'and the job is already on the board');
  assert.match(started.reason, /watch the board/i);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(released, true, 'the production continued in the background');
  console.log('PASS EK-15 a production returns to the board immediately and continues behind it');
  passed += 1;

  // EK-16: A DISPLAY target is chosen from the wall AS THE VIEWER SEES IT. The wall is one per process and a
  // tenant-owned pane (a Titan scene) belongs to its tenant: another tenant must neither be told it exists nor
  // be pointed at it instead of its own / a shared one. (It used to scan the unscoped wall.)
  resetWall();
  openPane({ paneId: 'titan:scene:a', kind: 'RENDER', title: 'Interactive scene · tenant-a product', tenantId: 'tenant-a' });
  const forB = readIntent('show me the scene', 'tenant-b');
  assert.equal(forB.intent, 'DISPLAY');
  assert.equal(forB.targetPaneId, undefined, "tenant-b is not pointed at tenant-a's owned pane");
  assert.match(forB.reason, /Nothing of that kind is on the wall/i, 'and is told honestly that it has none');
  assert.equal(readIntent('show me the scene').targetPaneId, undefined, 'an unbound viewer (null) sees shared panes only');
  assert.equal(readIntent('show me the scene', 'tenant-a').targetPaneId, 'titan:scene:a', 'the owner is pointed at its own pane');
  openPane({ paneId: 'render:shared', kind: 'RENDER', title: 'shared stage' });
  assert.equal(readIntent('show me the scene', 'tenant-b').targetPaneId, 'render:shared', 'tenant-b gets the shared render, not the owned one');
  const knotB = await runKnot({ text: 'show me the scene', tenantId: 'tenant-b', viewerTenantId: 'tenant-b' });
  assert.equal(knotB.intent, 'DISPLAY');
  assert.notEqual(knotB.targetPaneId, 'titan:scene:a', 'runKnot DISPLAY honours the bound viewer');
  const knotUnbound = await runKnot({ text: 'show me the scene', tenantId: 'tenant-a', viewerTenantId: null });
  assert.equal(knotUnbound.targetPaneId, 'render:shared', 'a route that could not bind the caller passes null: shared only, whatever tenantId the body named');
  console.log('PASS EK-16 a DISPLAY intent only ever targets a pane the (server-bound) viewer can see');
  passed += 1;

  console.log(`\nengine-knot ${passed}/16`);
  if (passed !== 16) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });
