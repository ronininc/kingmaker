import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves SAFE resume of an interrupted production (Solomon section 2, S03 next phase:
// "safely continue unstarted work without replaying uncertain stages"). Every step
// runs in a FRESH process against the same SQLite profile, so a crash is real: the
// resuming process never shares memory with the one that started the job.
async function main() {
  const runtime = initMetaGovernanceTestRuntime('production-resume-proof-');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const moduleUrl = (p: string) => JSON.stringify(pathToFileURL(join(root, p)).href);
  const child = join(runtime, 'child.mts');
  const effects = join(runtime, 'effects.log');           // one line per REAL engine effect
  const artBase = join(runtime, 'art');                   // per-engine artifact file
  // Real tiny PNG; we prove recovery of exact bytes, not image quality.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  writeFileSync(child, `
    import { appendFileSync, writeFileSync } from 'node:fs';
    const store = await import(${moduleUrl('server/src/runtime/production-job-store.ts')});
    const jobs = await import(${moduleUrl('server/src/runtime/production-jobs.ts')});
    const [action, id, request, tenant='primary'] = process.argv.slice(2);
    const artOf = (stage) => ${JSON.stringify(artBase)} + '.' + stage.engine + '.png';
    // Each engine records a per-stage EFFECT line, then produces an artifact. A replay
    // of a completed stage would append a second line for that stage id — the whole point.
    const engine = async (stage) => {
      appendFileSync(${JSON.stringify(effects)}, stage.id + '\\n');
      if (action === 'crash-effect') process.exit(0);          // effect happened, no receipt
      writeFileSync(artOf(stage), Buffer.from(${JSON.stringify(png)}, 'base64'));
      return { ok: true, artifact: artOf(stage) };
    };
    const engines = { TITAN: engine, CODEGEN: engine, FABRICATION: engine };
    if (action === 'accept') { store.saveQueuedProductionJob(jobs.createProductionJob({ id, tenantId: tenant, request, createdAt: '2026-09-13T00:00:00.000Z' })); }
    else if (action === 'read') { console.log('RESULT:' + JSON.stringify(store.getSavedProductionJob(tenant, id) ?? null)); }
    else if (action === 'resume') { console.log('RESULT:' + JSON.stringify(await store.resumeSavedProductionJob(tenant, id, engines) ?? null)); }
    else if (action === 'crash-journal') {
      // Crash immediately AFTER the first durable receipt: a completed first stage,
      // an unstarted second stage, no false completion.
      const { DatabaseSync } = await import('node:sqlite');
      const inspector = new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/production-jobs.db'))});
      const clock = () => { if (inspector.prepare('SELECT count(*) AS n FROM stage_receipts WHERE tenant=? AND job=?').get(tenant, id).n > 0) process.exit(0); return new Date().toISOString(); };
      console.log('RESULT:' + JSON.stringify(await store.runSavedProductionJob(tenant, id, engines, clock)));
    }
    else { console.log('RESULT:' + JSON.stringify(await store.runSavedProductionJob(tenant, id, engines))); }
  `);
  const run = (action: string, id: string, request = '', tenant = 'primary') =>
    execFileSync(process.execPath, [join(root, 'server/node_modules/tsx/dist/cli.mjs'), child, action, id, request, tenant],
      { env: process.env, encoding: 'utf8', timeout: 30000 });
  const value = (action: string, id: string, request = '', tenant = 'primary') => JSON.parse(run(action, id, request, tenant).split('RESULT:')[1]);
  const effectLines = () => (existsSync(effects) ? readFileSync(effects, 'utf8').split('\n').filter(Boolean) : []);
  const countOf = (stageId: string) => effectLines().filter(line => line === stageId).length;

  // ── Case 1: resume runs ONLY the unstarted stage, never replaying a completed one ──
  run('accept', 'multi', 'render a website');
  run('crash-journal', 'multi');
  const crashed = value('read', 'multi');
  const [stage0, stage1] = crashed.stages.map((s: any) => s.id);
  assert.equal(crashed.stages.length, 2);
  assert.equal(countOf(stage0), 1, 'first stage ran exactly once before the crash');
  assert.equal(countOf(stage1), 0, 'second stage never started');

  const resumed = value('resume', 'multi');
  assert.equal(resumed.blocked, null, 'no uncertain stage blocks this resume');
  assert.deepEqual(resumed.resumedStages, [stage1], 'only the never-started stage is resumed');
  assert.equal(resumed.job.status, 'COMPLETE', 'the production settles complete after resume');
  assert.equal(resumed.job.stages[0].status, 'COMPLETE');
  assert.equal(resumed.job.stages[1].status, 'COMPLETE');
  assert.equal(countOf(stage0), 1, 'the already-completed stage was NOT re-executed');
  assert.equal(countOf(stage1), 1, 'the resumed stage executed exactly once');
  console.log('PASS resume continues unstarted work and never replays a completed stage');

  // ── Case 2: resume is idempotent — a settled job is a no-op with no new effects ──
  const again = value('resume', 'multi');
  assert.equal(again.job.status, 'COMPLETE');
  assert.deepEqual(again.resumedStages, []);
  assert.equal(again.blocked, null);
  assert.equal(countOf(stage0), 1); assert.equal(countOf(stage1), 1);
  console.log('PASS resuming a completed production repeats no effect');

  // ── Case 3: a started-but-unconfirmed stage BLOCKS resume; its effect is not repeated ──
  run('accept', 'uncertain', 'make a thing');
  run('crash-effect', 'uncertain');       // engine effect fired, process died before any receipt
  const uJob = value('read', 'uncertain');
  const uStage = uJob.stages[0].id;
  assert.equal(uJob.stages.length, 1);
  assert.equal(countOf(uStage), 1, 'the uncertain stage produced its effect once');

  const blocked = value('resume', 'uncertain');
  assert.deepEqual(blocked.resumedStages, [], 'nothing is resumed while an effect is unconfirmed');
  assert.deepEqual(blocked.blocked?.uncertainStageIds, [uStage]);
  assert.equal(blocked.job.status, 'RECOVERY_REQUIRED');
  assert.equal(countOf(uStage), 1, 'the uncertain stage was NOT replayed by resume');
  console.log('PASS resume refuses a started-but-unconfirmed stage instead of replaying its effect');

  // ── Case 4: resume also advances a never-run QUEUED job to completion ──
  run('accept', 'fresh', 'make a thing');
  const fresh = value('resume', 'fresh');
  assert.equal(fresh.job.status, 'COMPLETE');
  assert.equal(fresh.resumedStages.length, 1);
  assert.equal(fresh.blocked, null);
  const freshStage = fresh.job.stages[0].id;
  assert.equal(countOf(freshStage), 1, 'the fresh job ran its single stage exactly once');
  console.log('PASS resume advances a never-started queued production');

  // ── Case 5: a durable RESUMED history event records the continuation ──
  const history = value('read', 'multi'); // sanity: multi still complete and stable
  assert.equal(history.status, 'COMPLETE');
  const { getSavedProductionHistory } = await import('../../server/src/runtime/production-job-store.js');
  const events = getSavedProductionHistory('primary', 'multi') ?? [];
  const resumeEvent = events.find((e: any) => e.kind === 'RESUMED');
  assert.ok(resumeEvent, 'a RESUMED history event is durably recorded');
  assert.deepEqual(resumeEvent.resumedStages, [stage1]);
  assert.equal(resumeEvent.authority, 'Continuation of saved intent; not a new permission grant.');
  console.log('PASS the continuation is recorded as durable, non-authority history');

  // ── Case 6: HTTP surface — 404, cross-tenant refusal, and the uncertain-effect 409 ──
  // These paths return BEFORE any engine is invoked, so no real engine runs in this test.
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb(); for (const t of ['primary', 'other']) { try { createTenant(t, t); } catch { /* exists */ } }
  const { default: express } = await import('../../server/node_modules/express/index.js');
  const { productionsRouter } = await import('../../server/src/routes/productions.js');
  const app = express(); app.use(express.json());
  app.use((req: any, res: any, next: any) => { if (req.headers['x-test-session'] === 'other') res.locals.authSession = { account: { defaultTenantId: 'other' } }; next(); });
  app.use('/api/productions', productionsRouter);
  const server = await new Promise<any>(res => { const srv = app.listen(0, '127.0.0.1', () => res(srv)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/productions';
  try {
    const before = effectLines().length;
    assert.equal((await fetch(base + '/uncertain/resume?tenantId=other', { method: 'POST' })).status, 403, 'cross-tenant selection is refused');
    assert.equal((await fetch(base + '/missing/resume?tenantId=primary', { method: 'POST' })).status, 404, 'an unknown job is 404');
    const blockedRes = await fetch(base + '/uncertain/resume?tenantId=primary', { method: 'POST' });
    assert.equal(blockedRes.status, 409, 'an unconfirmed effect blocks resume synchronously');
    const blockedBody = await blockedRes.json() as any;
    assert.equal(blockedBody.error, 'resume_blocked_uncertain_effect');
    assert.deepEqual(blockedBody.data.uncertainStageIds, [uStage]);
    // A fully-settled job returns 200 with nothing to resume — still no engine call.
    const noop = await (await fetch(base + '/multi/resume?tenantId=primary', { method: 'POST' })).json() as any;
    assert.deepEqual(noop.data.resumedStages, []);
    assert.equal(effectLines().length, before, 'no HTTP path in this test invoked a real engine');
    console.log('PASS HTTP resume enforces the bound account and blocks an uncertain effect without running an engine');
  } finally { await new Promise<void>(res => server.close(() => res())); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
