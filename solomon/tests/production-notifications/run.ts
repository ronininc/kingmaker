import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Resolve from THIS file, not cwd: run-all runs suites from server/, where a cwd-relative
// 'server/…' path became server/server/… and the suite could not find its own sources.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { promisify } from 'node:util';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  const runtime = initMetaGovernanceTestRuntime('production-notices-');
  const repo = REPO_ROOT; const child = join(runtime, 'child.mts');
  const effects = join(runtime, 'effects.log'); writeFileSync(effects, '');
  const url = (file: string) => JSON.stringify(pathToFileURL(join(repo, file)).href);
  writeFileSync(child, `
    import { writeFileSync, appendFileSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    const s=await import(${url('server/src/runtime/production-job-store.ts')});
    const p=await import(${url('server/src/runtime/production-jobs.ts')});
    const [action,id,tenant='primary']=process.argv.slice(2);
    const emit=value=>console.log('RESULT:'+JSON.stringify(value));
    if(action==='accept') s.saveQueuedProductionJob(p.createProductionJob({id,tenantId:tenant,request:id==='partial'?'render a website':'render',createdAt:new Date().toISOString()}));
    else if(action==='list') emit(s.listProductionNotifications(tenant));
    else if(action==='read') emit(s.getSavedProductionJob(tenant,id));
    else if(action==='ack') emit(s.acknowledgeProductionNotification(tenant,id));
    else if(action==='block') {const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/production-jobs.db'))});db.exec("CREATE TRIGGER block_notice BEFORE INSERT ON production_notifications BEGIN SELECT RAISE(ABORT,'injected notification write failure'); END;");db.close();}
    else if(action==='unblock') {const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/production-jobs.db'))});db.exec('DROP TRIGGER block_notice');db.close();}
    else {
      const engine=async stage=>{appendFileSync(${JSON.stringify(effects)},id+':'+stage.engine+'\\n');
        if(action==='fail'||(id==='partial'&&stage.engine==='CODEGEN'))return {ok:false,reason:'invalid input'};
        const artifact=${JSON.stringify(join(runtime, 'result.txt'))};writeFileSync(artifact,'retained output');return {ok:true,artifact};};
      const observer=action==='crash-after-commit'?{jobStarted(){},stageStarted(){},stageFinished(){},jobFinished(){process.exit(0);}}:undefined;
      try{emit(await s.runSavedProductionJob(tenant,id,{TITAN:engine,CODEGEN:engine,FABRICATION:engine},undefined,observer));}catch(error){emit({error:error.message});}
    }
  `);
  const args = (action: string, id: string, tenant = 'primary') => [join(repo, 'server/node_modules/tsx/dist/cli.mjs'), child, action, id, tenant];
  const run = (action: string, id = 'unused', tenant = 'primary') => execFileSync(process.execPath, args(action, id, tenant), {encoding: 'utf8', env: process.env, timeout: 30000});
  const read = (action: string, id = 'unused', tenant = 'primary') => JSON.parse(run(action, id, tenant).split('RESULT:')[1]);
  run('accept', 'complete'); run('crash-after-commit', 'complete');
  const first = read('list'); assert.equal(first.length, 1); assert.equal(first[0].notification.status, 'COMPLETE');
  assert.equal(read('read', 'complete').status, 'COMPLETE');
  assert.deepEqual(read('list'), first); // No acknowledgement from reading or a lost response.
  const raced = await Promise.all([1,2].map(() => promisify(execFile)(process.execPath, args('list', 'unused'), {env: process.env, timeout: 30000})));
  assert.equal(JSON.parse(raced[0].stdout.split('RESULT:')[1])[0].id, JSON.parse(raced[1].stdout.split('RESULT:')[1])[0].id);
  const before = readFileSync(effects, 'utf8'); run('run', 'complete');
  assert.equal(readFileSync(effects, 'utf8'), before); assert.deepEqual(read('list'), first);
  console.log('PASS terminal checkpoint and notification survive exit before observer delivery; lost reads redeliver one stable notice without engine replay');

  assert.equal(read('ack', first[0].id, 'other'), false); assert.deepEqual(read('list', 'unused', 'other'), []);
  assert.equal(read('ack', first[0].id), true); assert.equal(read('ack', first[0].id), true);
  assert.deepEqual(read('list'), []);
  assert.equal(read('read', 'complete').status, 'COMPLETE');
  console.log('PASS tenant-scoped acknowledgement is idempotent and survives restart without altering the job');

  for (const id of ['failed', 'partial']) {run('accept', id); run(id==='failed'?'fail':'run', id);}
  const mixed = read('list');
  assert.equal(mixed.find((n: any) => n.jobId==='failed').notification.status, 'FAILED');
  assert.match(mixed.find((n: any) => n.jobId==='failed').notification.headline, /failed/);
  assert.equal(mixed.find((n: any) => n.jobId==='partial').notification.status, 'PARTIAL');
  assert.match(mixed.find((n: any) => n.jobId==='partial').notification.headline, /partially/);
  run('accept', 'atomic'); run('block'); run('run', 'atomic'); run('unblock');
  assert.equal(read('read', 'atomic').status, 'RECOVERY_REQUIRED');
  assert.ok(!read('list').some((n: any) => n.jobId==='atomic'));
  const beforeAtomic = readFileSync(effects, 'utf8'); run('run', 'atomic'); assert.equal(readFileSync(effects, 'utf8'), beforeAtomic);
  console.log('PASS failed and partial notices remain truthful; failed inbox insert rolls back completion and cannot trigger engine replay');

  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb(); for (const id of ['primary','other']) {try{createTenant(id,id);}catch{}}
  const { default: express } = await import('../../server/node_modules/express/index.js');
  const { productionsRouter } = await import('../../server/src/routes/productions.js');
  const app = express(); app.use(express.json());
  // Fixture-only server-owned account identity, not a production header credential.
  app.use((req: any, res: any, next: any) => {if(req.headers['x-test-session']==='other')res.locals.authSession={account:{defaultTenantId:'other'}};next();});
  app.use('/api/productions', productionsRouter);
  const server = await new Promise<any>(resolve => {const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
  const base = 'http://127.0.0.1:'+server.address().port+'/api/productions';
  try {
    const page = await (await fetch(base+'/notifications?limit=1')).json() as any;
    assert.equal(page.data.notices.length,1);
    const next = await (await fetch(base+'/notifications?limit=1&after='+page.data.nextAfter)).json() as any;
    assert.equal(next.data.notices.length,1); assert.notEqual(page.data.notices[0].id,next.data.notices[0].id);
    assert.equal((await fetch(base+'/notifications?limit=101')).status,400);
    assert.equal((await fetch(base+'/notifications?tenantId=other')).status,403);
    const noticeId = page.data.notices[0].id;
    assert.equal((await fetch(base+'/notifications/'+noticeId+'/ack',{method:'POST',headers:{'x-test-session':'other'}})).status,404);
    assert.equal((await fetch(base+'/notifications/'+noticeId+'/ack',{method:'POST'})).status,200);
    assert.equal((await fetch(base+'/notifications/'+noticeId+'/ack',{method:'POST'})).status,200);
    const history = await (await fetch(base+'/failed/history?limit=2')).json() as any;
    assert.equal(history.data.events.length,2); assert.equal(history.data.events[0].kind,'ACCEPTED');
    assert.equal((await fetch(base+'/failed/history',{headers:{'x-test-session':'other'}})).status,404);
    const polled = await (await fetch(base+'/failed')).json() as any;
    assert.equal(polled.data.repair.clean,false); assert.equal(polled.data.repair.escalations.length,1);
    assert.equal((await fetch(base+'/confirmations')).status,400);
    const { armPendingProduction, cancelPendingProduction } = await import('../../server/src/runtime/pending-production.js');
    armPendingProduction('primary','history-http',{route:'render',transcript:'local task'}); cancelPendingProduction('primary','history-http');
    const confirmations = await (await fetch(base+'/confirmations?conversationId=history-http')).json() as any;
    assert.equal(confirmations.data.reusableAuthority,false); assert.equal(confirmations.data.events.length,2);
    const otherHistory = await (await fetch(base+'/confirmations?conversationId=history-http',{headers:{'x-test-session':'other'}})).json() as any;
    assert.deepEqual(otherHistory.data.events,[]);
    assert.equal(readFileSync(effects,'utf8'),beforeAtomic);
    console.log('PASS fresh HTTP router delivers persisted inbox/history with pagination, account binding and explicit acknowledgement only');
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
  console.log('EVIDENCE_RUNTIME:'+runtime);
}
main().catch(error => {console.error(error);process.exitCode=1;});
