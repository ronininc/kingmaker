// test/box.test.mjs — fixture-grade supporting evidence (node:test).
// The verdict-grade proof is the real end-to-end run: scripts/e2e.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Box, PIPELINE_STATES } from '../src/box.mjs';
import { validateRegistry, withDaemon } from '../src/registry.mjs';
import { evaluateCondition, normalizeConditions } from '../src/conditions.mjs';
import { validateReport, writeReport, readReports } from '../src/reports.mjs';
import { createTools, MANIFEST } from '../src/tools.mjs';

const REG = {
  schema: 'kingmaker.box/registry/1',
  daemons: [
    { pipeline: 'intake', daemon: 'intake-daemon', background: { kind: 'inbox-watch', description: 'watch inbox' }, conditions: [{ type: 'pipeline-state', stage: 'inbox', op: '>=', count: 1 }] },
    { pipeline: 'synthesis', daemon: 'synthesis-daemon', background: { kind: 'report-watch', description: 'watch reports' }, conditions: [{ type: 'report-arrival' }] },
    { pipeline: 'ledger-watch', daemon: 'ledger-watch-daemon', background: { kind: 'ledger-scan', description: 'slow scan', intervalMs: 3600000 }, conditions: [{ type: 'schedule', everyMs: 3600000 }] },
  ],
};
const mkBox = () => new Box({ stateRoot: mkdtempSync(join(tmpdir(), 'w1-box-')), registry: structuredClone(REG) });

// ---------- registry ----------
test('registry: valid registry loads, chat-summon injected on every daemon', () => {
  const r = validateRegistry(structuredClone(REG));
  assert.equal(r.daemons.length, 3);
  for (const d of r.daemons) assert.ok(d.conditions.some((c) => c.type === 'chat-summon'), `${d.daemon} must carry chat-summon`);
});

test('registry: a second daemon for a pipeline is REFUSED', () => {
  const bad = structuredClone(REG);
  bad.daemons.push({ pipeline: 'intake', daemon: 'rogue-daemon', background: { kind: 'x', description: 'x' }, conditions: [] });
  assert.throws(() => validateRegistry(bad), /refuses a second daemon for pipeline "intake"/);
  const box = mkBox();
  assert.throws(() => box.registerDaemon({ pipeline: 'intake', daemon: 'rogue', background: { kind: 'x', description: 'x' } }), /second daemon/);
  assert.throws(() => withDaemon(box.registry, { pipeline: 'synthesis', daemon: 'rogue2', background: { kind: 'x', description: 'x' } }), /second daemon/);
});

test('registry: duplicate daemon id refused; missing background descriptor refused; disabling chat-summon refused', () => {
  assert.throws(() => validateRegistry({ daemons: [
    { pipeline: 'a', daemon: 'same', background: { kind: 'x', description: 'x' } },
    { pipeline: 'b', daemon: 'same', background: { kind: 'x', description: 'x' } },
  ] }), /already owns pipeline/);
  assert.throws(() => validateRegistry({ daemons: [{ pipeline: 'a', daemon: 'd' }] }), /background task descriptor/);
  assert.throws(() => validateRegistry({ daemons: [{ pipeline: 'a', daemon: 'd', background: { kind: 'x', description: 'x' }, conditions: [{ type: 'chat-summon', enabled: false }] }] }), /cannot be disabled/);
});

// ---------- condition engine ----------
test('conditions: chat-summon fires only when summoned', () => {
  const c = { type: 'chat-summon' };
  assert.equal(evaluateCondition(c, { summoned: true }).fired, true);
  assert.equal(evaluateCondition(c, { summoned: false }).fired, false);
  assert.equal(evaluateCondition(c, {}).fired, false);
});

test('conditions: schedule fires at/after interval from baseline, not before', () => {
  const c = { type: 'schedule', everyMs: 1000 };
  assert.equal(evaluateCondition(c, { now: 1500, baselineAt: 0 }).fired, true);
  assert.equal(evaluateCondition(c, { now: 999, baselineAt: 0 }).fired, false);
});

test('conditions: pipeline-state compares real stage counts with the declared op', () => {
  const c = { type: 'pipeline-state', stage: 'inbox', op: '>=', count: 2 };
  assert.equal(evaluateCondition(c, { pipelineCounts: { inbox: 2 } }).fired, true);
  assert.equal(evaluateCondition(c, { pipelineCounts: { inbox: 1 } }).fired, false);
  assert.equal(evaluateCondition(c, { pipelineCounts: {} }).fired, false);
});

test('conditions: report-arrival fires on inbox reports, honoring fromPipeline', () => {
  assert.equal(evaluateCondition({ type: 'report-arrival' }, { inboxReports: [{ pipeline: 'intake' }] }).fired, true);
  assert.equal(evaluateCondition({ type: 'report-arrival' }, { inboxReports: [] }).fired, false);
  assert.equal(evaluateCondition({ type: 'report-arrival', fromPipeline: 'synthesis' }, { inboxReports: [{ pipeline: 'intake' }] }).fired, false);
});

test('conditions: normalizeConditions adds chat-summon exactly once', () => {
  assert.equal(normalizeConditions([]).filter((c) => c.type === 'chat-summon').length, 1);
  assert.equal(normalizeConditions([{ type: 'chat-summon' }]).filter((c) => c.type === 'chat-summon').length, 1);
});

// ---------- reports ----------
test('reports: schema accepts conclusions + artifact refs, refuses bulk payload fields', () => {
  const ok = { pipeline: 'intake', daemon: 'intake-daemon', stage: 0, verdict: 'pass', conclusions: ['words: 3'], artifacts: [{ ref: 'file:///tmp/x' }] };
  assert.doesNotThrow(() => validateReport(structuredClone(ok)));
  for (const key of ['payload', 'data', 'raw', 'input', 'bulk']) {
    assert.throws(() => validateReport({ ...structuredClone(ok), [key]: 'smuggled' }), new RegExp(`refuses field "${key}"`));
  }
  assert.throws(() => validateReport({ ...structuredClone(ok), verdict: 'maybe' }), /verdict is one of/);
  assert.throws(() => validateReport({ ...structuredClone(ok), conclusions: ['x'.repeat(20000)] }), /over the .* cap/);
});

test('reports: write/read roundtrip through an inbox dir, atomically named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'w1-reports-'));
  const { file } = writeReport(dir, { jobId: 'job-1', pipeline: 'intake', daemon: 'intake-daemon', stage: 0, verdict: 'pass', conclusions: ['a'] });
  assert.ok(file.endsWith('.report.json'));
  const got = readReports(dir);
  assert.equal(got.length, 1);
  assert.equal(got[0].report.jobId, 'job-1');
});

// ---------- selective wake + chaining + surface ----------
function wiredBox() {
  const box = mkBox();
  const calls = { intake: 0, synthesis: 0, ledger: 0 };
  box.setHandler('intake', async ({ input }) => {
    calls.intake += 1;
    const words = String(input.text ?? '').trim().split(/\s+/).filter(Boolean).length;
    return { conclusions: [`words:${words}`], artifacts: [], result: { wordCount: words } };
  });
  box.setHandler('synthesis', async ({ report }) => {
    calls.synthesis += 1;
    return { conclusions: [`synthesized from ${report.pipeline}`], artifacts: [], result: { summary: report.conclusions.join(' | '), basedOn: report.pipeline, sawInput: false } };
  });
  box.setHandler('ledger-watch', async () => { calls.ledger += 1; return { conclusions: [], result: {} }; });
  return { box, calls };
}

test('box: stage dirs use the K Office vocabulary for every pipeline', () => {
  const { box } = wiredBox();
  assert.deepEqual([...PIPELINE_STATES], ['inbox', 'claimed', 'done', 'failed', 'refused', 'parked']);
  for (const p of ['intake', 'synthesis', 'ledger-watch']) for (const s of PIPELINE_STATES) {
    assert.ok(existsSync(box.stageDir(p, s)), `${p}/${s} must exist`);
  }
});

test('box (a): chat-summon instant job returns ONLY jobId/status/result; only that daemon starts', async () => {
  const { box, calls } = wiredBox();
  const out = await box.summon('intake', { by: 'chat', input: { text: 'one two three' } });
  assert.deepEqual(Object.keys(out).sort(), ['jobId', 'result', 'status']);
  assert.equal(out.status, 'done');
  assert.deepEqual(out.result, { wordCount: 3 });
  const snap = box.snapshot();
  const byDaemon = Object.fromEntries(snap.daemons.map((d) => [d.daemon, d]));
  assert.equal(byDaemon['intake-daemon'].started, true);
  assert.equal(byDaemon['intake-daemon'].lastWakeCause, 'chat-summon');
  assert.equal(byDaemon['synthesis-daemon'].started, false);
  assert.equal(byDaemon['ledger-watch-daemon'].started, false);
  assert.equal(calls.synthesis + calls.ledger, 0);
});

test('box (b): two-stage job chains by report — stage 2 wakes on report-arrival and sees no input', async () => {
  const { box } = wiredBox();
  let stage2ArgKeys = null;
  box.setHandler('synthesis', async (ctx) => {
    stage2ArgKeys = Object.keys(ctx).sort();
    return { conclusions: ['done'], result: { fromReport: ctx.report.conclusions } };
  });
  const out = await box.submitJob({ pipelines: ['intake', 'synthesis'], input: { text: 'alpha beta' } });
  assert.equal(out.status, 'done');
  assert.deepEqual(out.result.fromReport, ['words:2']);
  assert.ok(!stage2ArgKeys.includes('input'), 'stage 2 must never receive the job input');
  assert.ok(stage2ArgKeys.includes('report'));
  const st = box.jobState(out.jobId);
  assert.equal(st.stages[0].wakeCause, 'job-selective-wake');
  assert.equal(st.stages[1].wakeCause, 'report-arrival');
  assert.equal(st.locations.synthesis, 'done');
  const feed = box.evidenceFeed(out.jobId);
  assert.ok(feed.feed.some((e) => e.type === 'report-written' && e.toDaemon === 'synthesis-daemon'));
  assert.ok(feed.feed.some((e) => e.type === 'report-consumed' && e.daemon === 'synthesis-daemon'));
});

test('box (c): idle proof — unrelated daemon never wakes across ticks and other jobs', async () => {
  const { box, calls } = wiredBox();
  box.tick(); box.tick();
  await box.submitJob({ pipelines: ['intake'], input: { text: 'solo' } });
  const snap = box.snapshot();
  const ledger = snap.daemons.find((d) => d.daemon === 'ledger-watch-daemon');
  assert.equal(ledger.started, false);
  assert.equal(ledger.wakeCount, 0);
  assert.equal(calls.ledger, 0);
  assert.ok(box.receipts.some((e) => e.type === 'daemon-checked-idle' && e.daemon === 'ledger-watch-daemon'));
});

test('box: tick wakes a daemon whose schedule condition has fired (background only, no handler)', async () => {
  let t = 0;
  const box = new Box({ stateRoot: mkdtempSync(join(tmpdir(), 'w1-box-')), registry: structuredClone(REG), now: () => t });
  let handlerRan = 0;
  box.setHandler('ledger-watch', async () => { handlerRan += 1; return { conclusions: [], result: {} }; });
  t = 3600000 + 1;
  const outcomes = box.tick();
  const lw = outcomes.find((o) => o.daemon === 'ledger-watch-daemon');
  assert.equal(lw.fired, true);
  const act = box.snapshot().daemons.find((d) => d.daemon === 'ledger-watch-daemon');
  assert.equal(act.backgroundRuns, 1);
  assert.equal(handlerRan, 0);
});

test('box: reserved-set job PARKS, handler never runs, job file lands in parked/', async () => {
  const { box, calls } = wiredBox();
  const out = await box.submitJob({ pipelines: ['intake'], input: { text: 'x' }, action: 'publish' });
  assert.equal(out.status, 'parked');
  assert.equal(out.result.reservedClass, 'public-publishing');
  assert.equal(out.result.requires, 'owner-word');
  assert.equal(calls.intake, 0);
  assert.equal(box.jobState(out.jobId).locations.intake, 'parked');
  for (const [action, cls] of [['pay', 'money-out'], ['rotate-key', 'key-lifecycle'], ['ban', 'denylist'], ['wipe', 'irreversible']]) {
    const r = await box.submitJob({ pipelines: ['intake'], input: {}, action });
    assert.equal(r.status, 'parked', action);
    assert.equal(r.result.reservedClass, cls, action);
  }
  assert.equal(calls.intake, 0);
});

test('box: handler failure settles the job file in failed/ with the error ledgered', async () => {
  const { box } = wiredBox();
  box.setHandler('intake', async () => { throw new Error('boom'); });
  const out = await box.submitJob({ pipelines: ['intake'], input: {} });
  assert.equal(out.status, 'failed');
  assert.equal(box.jobState(out.jobId).locations.intake, 'failed');
  assert.equal(box.jobState(out.jobId).error, 'boom');
});

test('box: long job returns a handle immediately; evidence feed shows real claimed state, then done', async () => {
  const { box } = wiredBox();
  const out = await box.submitJob({ pipelines: ['intake'], input: { text: 'slow job' }, mode: 'long', stepDelayMs: 300 });
  assert.deepEqual(Object.keys(out).sort(), ['handle', 'jobId', 'status']);
  assert.equal(out.status, 'running');
  assert.equal(out.handle.jobId, out.jobId);
  const midState = box.jobState(out.jobId);
  assert.equal(midState.status, 'running');
  assert.equal(midState.locations.intake, 'claimed'); // real on-disk state while the stage runs
  const midFeed = box.evidenceFeed(out.jobId);
  assert.ok(midFeed.feed.some((e) => e.type === 'daemon-woken'));
  assert.ok(midFeed.stageCounts.intake.claimed >= 1);
  const final = await box.whenDone(out.jobId);
  assert.equal(final.status, 'done');
  assert.equal(final.locations.intake, 'done');
});

test('box: summon without input wakes only that daemon for its background task', async () => {
  const { box } = wiredBox();
  const out = await box.summon('ledger-watch-daemon', { by: 'chat', message: 'ledger watch, report in' });
  assert.deepEqual(out, { daemon: 'ledger-watch-daemon', pipeline: 'ledger-watch', woken: true, cause: 'chat-summon' });
  const snap = box.snapshot();
  assert.equal(snap.daemons.find((d) => d.daemon === 'ledger-watch-daemon').backgroundRuns, 1);
  assert.equal(snap.daemons.find((d) => d.daemon === 'intake-daemon').started, false);
});

// ---------- tools ----------
test('tools: manifest and dispatcher agree; all five tools wired and callable', async () => {
  const { box } = wiredBox();
  const tools = createTools(box);
  assert.deepEqual(tools.names().sort(), MANIFEST.tools.map((t) => t.name).sort());
  for (const t of MANIFEST.tools) {
    assert.equal(t.wiring, 'wired', t.name);
    assert.ok(t.purpose && t.inputSchema && t.inputSchema.type === 'object', t.name);
  }
  const reg = await tools.call('register_daemon', { pipeline: 'extra', daemon: 'extra-daemon', background: { kind: 'watch', description: 'extra watch' }, conditions: [] });
  assert.ok(reg.conditions.includes('chat-summon'));
  box.setHandler('extra', async () => ({ conclusions: ['ok'], result: { ok: true } }));
  const job = await tools.call('submit_job', { pipelines: ['extra'], input: {} });
  assert.equal(job.status, 'done');
  assert.equal((await tools.call('job_state', { jobId: job.jobId })).status, 'done');
  assert.ok((await tools.call('evidence_feed', { jobId: job.jobId })).feed.length > 0);
  const woken = await tools.call('summon', { ref: 'extra-daemon' });
  assert.equal(woken.woken, true);
  await assert.rejects(() => tools.call('nope', {}), /unknown tool/);
  await assert.rejects(() => tools.call('job_state', {}), /missing required argument/);
});

test('ledger: receipts are persisted to ledger.jsonl under the state root', async () => {
  const { box } = wiredBox();
  await box.summon('intake', { input: { text: 'persist me' } });
  const lines = readFileSync(join(box.stateRoot, 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.some((e) => e.type === 'chat-summon'));
  assert.ok(lines.some((e) => e.type === 'job-done'));
});
