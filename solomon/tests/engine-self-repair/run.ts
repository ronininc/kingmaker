#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  classifyFailure,
  withSelfRepair,
  createLedger,
  buildRepairReport,
} from '../../server/src/runtime/engine-self-repair.js';
import {
  createProductionJob,
  runProductionJob,
  buildNotification,
} from '../../server/src/runtime/production-jobs.js';

// The operator is out selling and is not watching. So the loop must recover from
// bad luck on its own, refuse to waste the machine on failures that cannot
// recover, and — above all — never report something that reads as success when a
// stage did not actually succeed.

const noSleep = async () => {};

async function main(): Promise<void> {
  let passed = 0;

  // ── Classification ─────────────────────────────────────────────────────────

  // ESR-01: bad luck is retryable.
  for (const reason of [
    'ETIMEDOUT connecting to provider',
    'fetch failed: ECONNRESET',
    'Too Many Requests (429)',
    'upstream returned 503',
    'socket hang up',
  ]) {
    const v = classifyFailure(reason);
    assert.equal(v.failureClass, 'TRANSIENT', `"${reason}" → ${v.failureClass}`);
    assert.equal(v.retryable, true);
  }
  console.log('PASS ESR-01 network faults, throttling and 5xx are classified TRANSIENT and retryable');
  passed += 1;

  // ESR-02: THE WASTE GUARD. A deterministic failure must NOT be retried —
  // running a syntax error three times burns an 8GB box and delays the escalation.
  for (const reason of [
    'SyntaxError: unexpected token in generated source',
    'invalid input: expected an object',
    'ENOENT: no such file or directory',
    'validation failed: schema mismatch',
  ]) {
    const v = classifyFailure(reason);
    assert.equal(v.failureClass, 'DETERMINISTIC', `"${reason}" → ${v.failureClass}`);
    assert.equal(v.retryable, false, `"${reason}" must not be retried`);
    assert.ok(v.operatorAction, 'a non-retryable failure must tell the operator what to do');
  }
  console.log('PASS ESR-02 deterministic failures are NOT retried — the same input fails the same way');
  passed += 1;

  // ESR-03: a missing capability is the operator's to fix, not something to retry
  // around. Governance refusals especially: retrying past a FAIL_CLOSED would be
  // the runtime working around its own governance.
  const model = classifyFailure('model qwen2.5-coder:3b not found');
  assert.equal(model.failureClass, 'CAPABILITY_ABSENT');
  assert.equal(model.retryable, false);
  assert.match(model.operatorAction ?? '', /install/i);
  const governed = classifyFailure('FAIL_CLOSED: Internet access is disabled by Solomon Online Mode.');
  assert.equal(governed.failureClass, 'CAPABILITY_ABSENT');
  assert.equal(governed.retryable, false, 'a governance refusal must NEVER be retried around');
  assert.match(governed.rationale, /deliberate decision/i);
  const creds = classifyFailure('401 Unauthorized — missing api key');
  assert.equal(creds.retryable, false);
  console.log('PASS ESR-03 missing models, credentials and governance refusals are escalated, never retried around');
  passed += 1;

  // ESR-04: an unrecognised failure is NOT assumed transient. It gets one cautious
  // attempt, not a full budget — guessing in either direction is the error.
  const unknown = classifyFailure('the flux capacitor desynchronised');
  assert.equal(unknown.failureClass, 'UNKNOWN');
  assert.match(unknown.rationale, /rather than guessing/i);
  const silent = classifyFailure('');
  assert.equal(silent.failureClass, 'UNKNOWN');
  assert.match(silent.rationale, /without stating a reason/i);
  console.log('PASS ESR-04 unrecognised and reasonless failures are UNKNOWN — one cautious attempt, never assumed transient');
  passed += 1;

  // ── The loop ───────────────────────────────────────────────────────────────

  // ESR-05: RECOVERY. A stage that fails on bad luck and then succeeds is
  // genuinely repaired, and reported as such.
  const ledger1 = createLedger();
  let calls = 0;
  const flaky = withSelfRepair(async () => {
    calls += 1;
    if (calls < 3) return { ok: false, reason: 'ETIMEDOUT talking to the provider' };
    return { ok: true, artifact: 'site/index.html' };
  }, ledger1, { sleep: noSleep });
  const recovered = await flaky({ id: 's1', engine: 'codegen', label: 'Build the site' }, {});
  assert.equal(recovered.ok, true);
  assert.equal(calls, 3, 'it should have taken three attempts');
  assert.deepEqual(ledger1.repairedStageIds, ['s1'], 'a retry that SUCCEEDED is a repair');
  assert.equal(ledger1.escalations.length, 0, 'a recovered stage must not escalate');
  const report1 = buildRepairReport(ledger1);
  assert.equal(report1.clean, true);
  assert.match(report1.headline, /Nothing needs you/);
  console.log(`PASS ESR-05 a transient failure recovers after ${calls} attempts and is reported as repaired`);
  passed += 1;

  // ESR-06: BOUNDED. A permanently transient-looking failure stops after the
  // budget instead of retrying forever while the operator sells.
  const ledger2 = createLedger();
  let forever = 0;
  const broken = withSelfRepair(async () => { forever += 1; return { ok: false, reason: 'ECONNRESET' }; }, ledger2, { sleep: noSleep, maxAttempts: 3 });
  const gaveUp = await broken({ id: 's2', engine: 'titan', label: 'Render the twin' }, {});
  assert.equal(gaveUp.ok, false);
  assert.equal(forever, 3, `must stop at the budget, ran ${forever} times`);
  assert.equal(ledger2.repairedStageIds.length, 0, 'nothing was repaired, so nothing may be listed as repaired');
  assert.equal(ledger2.escalations.length, 1);
  console.log('PASS ESR-06 a permanently failing stage stops at the attempt budget and does not loop forever');
  passed += 1;

  // ESR-07: NO WASTED WORK. A deterministic failure is attempted exactly once.
  const ledger3 = createLedger();
  let detCalls = 0;
  const deterministic = withSelfRepair(async () => { detCalls += 1; return { ok: false, reason: 'SyntaxError: unexpected token' }; }, ledger3, { sleep: noSleep });
  await deterministic({ id: 's3', engine: 'codegen', label: 'Generate module' }, {});
  assert.equal(detCalls, 1, `a deterministic failure must run ONCE, ran ${detCalls}`);
  assert.equal(ledger3.attempts[0]?.retried, false);
  assert.match(ledger3.escalations[0]?.triedWhat ?? '', /did not retry/i);
  console.log('PASS ESR-07 a deterministic failure is attempted exactly once — no machine burned on a hopeless retry');
  passed += 1;

  // ESR-08: an UNKNOWN failure gets its smaller budget, not the full one.
  const ledger4 = createLedger();
  let unknownCalls = 0;
  const mystery = withSelfRepair(async () => { unknownCalls += 1; return { ok: false, reason: 'something odd happened' }; }, ledger4, { sleep: noSleep, maxAttempts: 5, maxUnknownAttempts: 2 });
  await mystery({ id: 's4', engine: 'fabrication', label: 'Cut the part' }, {});
  assert.equal(unknownCalls, 2, `UNKNOWN should get the smaller budget, ran ${unknownCalls}`);
  console.log('PASS ESR-08 an unknown failure gets the smaller cautious budget, not the full retry allowance');
  passed += 1;

  // ESR-09: BACKOFF grows, so a struggling provider is not hammered.
  const ledger5 = createLedger();
  const waits: number[] = [];
  const backing = withSelfRepair(async () => ({ ok: false, reason: 'rate limited' }), ledger5, {
    sleep: async (ms) => { waits.push(ms); }, maxAttempts: 4, baseBackoffMs: 100,
  });
  await backing({ id: 's5', engine: 'codegen', label: 'x' }, {});
  assert.deepEqual(waits, [100, 200, 400], 'backoff must double between attempts');
  console.log(`PASS ESR-09 backoff doubles (${waits.join('ms, ')}ms) instead of hammering a struggling provider`);
  passed += 1;

  // ESR-10: CIRCUIT BREAKER. An engine failing on every stage stops being called.
  const ledger6 = createLedger();
  let engineCalls = 0;
  const dead = withSelfRepair(async () => { engineCalls += 1; return { ok: false, reason: 'ECONNREFUSED' }; }, ledger6, {
    sleep: noSleep, maxAttempts: 2, circuitThreshold: 2,
  });
  for (const id of ['a', 'b', 'c', 'd']) {
    await dead({ id, engine: 'titan', label: `stage ${id}` }, {});
  }
  assert.equal(engineCalls, 4, `after the circuit opens the engine must not be called again — got ${engineCalls} calls`);
  assert.deepEqual(ledger6.openCircuits, ['titan']);
  const refused = ledger6.escalations.filter((e) => /circuit was already open/i.test(e.triedWhat));
  assert.equal(refused.length, 2, 'stages refused by the open circuit must still ESCALATE, never silently skip');
  console.log('PASS ESR-10 a comprehensively broken engine has its circuit opened and stops burning the machine');
  passed += 1;

  // ── The honesty invariant ──────────────────────────────────────────────────

  // ESR-11: THE ONE THAT MATTERS. Wrapped in a real production job, a stage that
  // never succeeded must not be reported as success — not by the job status, not
  // by the notification, not by the repair report.
  const ledger7 = createLedger();
  // A real decomposition: this request genuinely spans CodeGen and Titan.
  const job = createProductionJob({ id: 'job-1', request: 'Build a storefront website with a cinematic showroom render', tenantId: 't1', createdAt: '2026-07-25T09:00:00Z' });
  assert.ok(job.stages.length >= 2, 'the request should decompose into multiple engine stages');
  assert.ok(job.stages.some((s) => s.engine === 'TITAN'), 'a cinematic render should recruit TITAN');
  const executor = withSelfRepair(async (stage: { engine: string }) => {
    // CodeGen succeeds; the Titan render runs the box out of memory.
    if (stage.engine === 'CODEGEN') return { ok: true, artifact: 'index.html' };
    return { ok: false, reason: 'ENOMEM: out of memory rendering the hero' };
  }, ledger7, { sleep: noSleep, maxAttempts: 2 });
  const settled = await runProductionJob(job, {
    CODEGEN: executor, TITAN: executor, FABRICATION: executor,
  } as never);

  assert.notEqual(settled.status, 'COMPLETE', 'a job with a failed stage must NEVER settle COMPLETE');
  assert.equal(settled.status, 'PARTIAL');
  const notification = buildNotification(settled);
  assert.ok(!/^Production ready/.test(notification.headline), 'the notification must not read as ready');
  assert.match(notification.headline, /partially ready/i);
  const renderStage = settled.stages.find((s) => s.engine === 'TITAN');
  assert.equal(renderStage?.status, 'FAILED', 'the failed stage stays FAILED — self-repair never rewrites a status');
  assert.ok(String(renderStage?.reason).includes('out of memory'), 'the real reason survives the repair loop');

  const report7 = buildRepairReport(ledger7);
  assert.equal(report7.clean, false, 'the report must say something needs the operator');
  assert.equal(report7.repaired.length, 0, 'NOTHING was repaired, so nothing may be claimed as repaired');
  assert.match(report7.headline, /need you/i);
  assert.match(report7.detail, /STUCK/);
  assert.match(report7.detail, /what you need to do/);
  console.log('PASS ESR-11 a stage that never succeeded stays FAILED — job status, notification and repair report all agree');
  passed += 1;

  // ESR-12: the mirror case — a job whose stage recovers genuinely IS complete,
  // and the operator is told it healed itself rather than being left to wonder.
  const ledger8 = createLedger();
  const job2 = createProductionJob({ id: 'job-2', request: 'Build a storefront website', tenantId: 't1', createdAt: '2026-07-25T09:00:00Z' });
  const failedOnce = new Set<string>();
  const healing = withSelfRepair(async (stage: { id: string }) => {
    // Every stage drops its first connection, then works.
    if (!failedOnce.has(stage.id)) { failedOnce.add(stage.id); return { ok: false, reason: 'ETIMEDOUT' }; }
    return { ok: true, artifact: 'index.html' };
  }, ledger8, { sleep: noSleep });
  const settled2 = await runProductionJob(job2, {
    CODEGEN: healing, TITAN: healing, FABRICATION: healing,
  } as never);
  assert.equal(settled2.status, 'COMPLETE', 'a genuinely recovered job IS complete');
  const report8 = buildRepairReport(ledger8);
  assert.equal(report8.clean, true);
  assert.match(report8.headline, /Recovered on its own/i);
  assert.equal(report8.repaired.length, job2.stages.length, 'every stage that recovered is listed');
  console.log('PASS ESR-12 a genuinely recovered job completes, and the operator is told it healed itself');
  passed += 1;

  // ESR-13: every escalation carries an action. An escalation with no action is
  // noise to someone who has been selling all day.
  for (const ledger of [ledger2, ledger3, ledger4, ledger6, ledger7]) {
    for (const e of ledger.escalations) {
      assert.ok(e.operatorAction && e.operatorAction.length > 15, `escalation for ${e.stageId} has no usable action`);
      assert.ok(e.finalReason && e.finalReason.length > 5, `escalation for ${e.stageId} has no reason`);
      assert.ok(e.triedWhat && e.triedWhat.length > 5, `escalation for ${e.stageId} does not say what was tried`);
    }
  }
  console.log('PASS ESR-13 every escalation states the reason, what was tried, and what the operator must do');
  passed += 1;

  // ESR-14: WIRING. The unit behaviour above is worthless if nothing calls it.
  // This exercises the ACTUAL function the production route uses, with fake
  // engines injected so no model is ever loaded.
  const { selfRepairingExecutors } = await import('../../server/src/routes/productions.js');
  const ledger9 = createLedger();
  let titanTries = 0;
  const fakeEngines = {
    TITAN: async () => { titanTries += 1; return titanTries < 2 ? { ok: false, reason: 'ETIMEDOUT' } : { ok: true, artifact: 'render.mp4' }; },
    CODEGEN: async () => ({ ok: false, reason: 'SyntaxError: bad template' }),
    FABRICATION: async () => ({ ok: true, artifact: 'part.stl' }),
  };
  const wired = selfRepairingExecutors(ledger9, fakeEngines as never);
  const stage = { id: 'x', engine: 'TITAN', label: 'Render' } as never;
  const titanResult = await wired.TITAN(stage, {} as never);
  assert.equal(titanResult.ok, true, 'the route\'s executors must genuinely retry a transient failure');
  assert.equal(titanTries, 2);
  assert.deepEqual(ledger9.repairedStageIds, ['x']);
  const codegenResult = await wired.CODEGEN({ id: 'y', engine: 'CODEGEN', label: 'Generate' } as never, {} as never);
  assert.equal(codegenResult.ok, false, 'a deterministic failure still fails — the wrapper never invents success');
  assert.equal(ledger9.escalations.length, 1, 'and it escalates');
  console.log('PASS ESR-14 the production route\'s executors are genuinely wrapped: transient retried, deterministic escalated');
  passed += 1;

  console.log(`engine self-repair PASS (${passed}/14)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
