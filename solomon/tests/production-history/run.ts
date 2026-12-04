import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Resolve from THIS file, not cwd: run-all runs suites from server/, where a cwd-relative
// 'server/…' path became server/server/… and the suite could not find its own sources.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  const runtime = initMetaGovernanceTestRuntime('production-history-');
  const repo = REPO_ROOT;
  const url = (file: string) => JSON.stringify(pathToFileURL(join(repo, file)).href);
  const child = join(runtime, 'child.mts');
  const effects = join(runtime, 'effects.log'); writeFileSync(effects, '');
  writeFileSync(child, `
    import { appendFileSync, writeFileSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    const s=await import(${url('server/src/runtime/production-job-store.ts')});
    const p=await import(${url('server/src/runtime/production-jobs.ts')});
    const c=await import(${url('server/src/runtime/pending-production.ts')});
    const [action,id,tenant='primary']=process.argv.slice(2);
    const emit=value=>console.log('RESULT:'+JSON.stringify(value));
    if(action==='accept') s.saveQueuedProductionJob(p.createProductionJob({id,tenantId:tenant,request:'render',createdAt:new Date().toISOString()}));
    else if(action==='history') emit({events:s.getSavedProductionHistory(tenant,id)??null,repair:s.getSavedProductionRepair(tenant,id),job:s.getSavedProductionJob(tenant,id)??null});
    else if(action==='arm') c.armPendingProduction(tenant,id,{route:'render',transcript:'private original request'});
    else if(action==='confirm-history') emit(c.getProductionConfirmationHistory(tenant,id));
    else if(action==='confirm-fail'||action==='confirm-ok') emit(await c.resumePendingProduction(tenant,id,async token=>{
      appendFileSync(${JSON.stringify(effects)},'confirmation:'+token.correlationId+'\\n');
      return action==='confirm-fail'?{outcome:'RETRYABLE_FAILURE',reason:'capacity'}:{outcome:'SUCCESS',result:{},receiptId:'artifact-proof-123'};
    }));
    else if(action==='cancel') c.cancelPendingProduction(tenant,id);
    else if(action==='expire') c.runPendingProductionMaintenance(Date.now()+700000);
    else if(action==='legacy') {
      const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/pending-production.db'))});
      db.prepare("UPDATE pending SET value=json_remove(value,'$.requestDigest') WHERE key=?").run(JSON.stringify([tenant,id]));db.close();
    }
    else if(action==='block-history') {
      const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/production-jobs.db'))});
      db.exec("CREATE TRIGGER block_history BEFORE INSERT ON production_history WHEN json_extract(NEW.value,'$.kind')='"+id+"' BEGIN SELECT RAISE(ABORT,'injected history write failure'); END;");db.close();
    } else if(action==='unblock-history') {
      const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/production-jobs.db'))});db.exec('DROP TRIGGER block_history');db.close();
    } else if(action==='block-confirmation') {
      const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/pending-production.db'))});
      db.exec("CREATE TRIGGER block_confirmation BEFORE INSERT ON confirmation_history WHEN json_extract(NEW.value,'$.event')='CONFIRMED' BEGIN SELECT RAISE(ABORT,'injected confirmation write failure'); END;");db.close();
    } else if(action==='unblock-confirmation') {
      const db=new DatabaseSync(${JSON.stringify(join(runtime, 'data/sqlite/nodes/pending-production.db'))});db.exec('DROP TRIGGER block_confirmation');db.close();
    } else {
      let count=0;
      const engine=async()=>{ count++;appendFileSync(${JSON.stringify(effects)},id+':'+count+'\\n');
        if(count===1||action==='fail') return {ok:false,reason:'temporary network failure'};
        const artifact=${JSON.stringify(join(runtime, 'result.txt'))};writeFileSync(artifact,'verified output');return {ok:true,artifact};
      };
      try { emit(await s.runSavedProductionJob(tenant,id,{TITAN:engine,CODEGEN:engine,FABRICATION:engine},undefined,undefined,
        {repairPolicy:{baseBackoffMs:0,sleep:async()=>{if(action==='crash-backoff')process.exit(0);}}})); }
      catch(error){emit({error:error.message});}
    }
  `);
  const run = (action: string, id: string, tenant = 'primary') => execFileSync(process.execPath,
    [join(repo, 'server/node_modules/tsx/dist/cli.mjs'), child, action, id, tenant], { encoding: 'utf8', env: process.env, timeout: 30000 });
  const read = (action: string, id: string, tenant = 'primary') => JSON.parse(run(action, id, tenant).split('RESULT:')[1]);
  run('accept', 'repaired'); run('run', 'repaired');
  const repaired = read('history', 'repaired');
  assert.deepEqual(repaired.events.map((e: any) => e.kind), ['ACCEPTED', 'ATTEMPT_STARTED', 'ATTEMPT_FINISHED', 'ATTEMPT_STARTED', 'ATTEMPT_FINISHED']);
  assert.equal(repaired.repair.repaired.length, 1); assert.equal(repaired.repair.clean, true);
  assert.equal(new Set(repaired.events.map((e: any) => e.requestDigest)).size, 1);
  assert.equal(read('history', 'repaired', 'other').events, null);
  console.log('PASS retry start, failure and success history survives restart with request identity and tenant isolation');

  run('accept', 'failed'); run('fail', 'failed');
  const failed = read('history', 'failed');
  assert.equal(failed.job.status, 'FAILED'); assert.equal(failed.repair.clean, false);
  assert.equal(failed.repair.escalations[0].attempts, 3); assert.equal(failed.events.at(-1).kind, 'ESCALATED');
  run('accept', 'interrupted'); run('crash-backoff', 'interrupted');
  const before = readFileSync(effects, 'utf8'); run('run', 'interrupted');
  assert.equal(readFileSync(effects, 'utf8'), before);
  const interrupted = read('history', 'interrupted');
  assert.equal(interrupted.events.at(-1).kind, 'ATTEMPT_FINISHED'); assert.equal(interrupted.events.at(-1).ok, false);
  assert.equal(interrupted.job.status, 'RECOVERY_REQUIRED'); assert.equal(interrupted.repair.clean, false);
  console.log('PASS exhausted repair and crash during backoff retain honest history without replaying unfinished work');

  run('accept', 'blocked-start'); run('block-history', 'ATTEMPT_STARTED'); run('run', 'blocked-start'); run('unblock-history', 'unused');
  assert.ok(!readFileSync(effects, 'utf8').includes('blocked-start:'));
  assert.equal(read('history', 'blocked-start').job.status, 'RECOVERY_REQUIRED');
  run('accept', 'blocked-result'); run('block-history', 'ATTEMPT_FINISHED'); run('run', 'blocked-result'); run('unblock-history', 'unused');
  assert.deepEqual(readFileSync(effects, 'utf8').split('\n').filter(line => line.startsWith('blocked-result:')), ['blocked-result:1']);
  assert.equal(read('history', 'blocked-result').job.status, 'RECOVERY_REQUIRED');
  console.log('PASS failed history commits stop first execution or further retries instead of becoming ordinary engine failures');

  run('arm', 'conversation'); assert.equal(read('confirm-fail', 'conversation').status, 'RETRY_SCHEDULED');
  const first = read('confirm-history', 'conversation');
  assert.deepEqual(first.map((e: any) => e.value.event), ['PROPOSED', 'CONFIRMED', 'RETRY_REQUIRED']);
  assert.equal(read('confirm-ok', 'conversation').status, 'EXECUTED');
  const history = read('confirm-history', 'conversation');
  assert.deepEqual(history.map((e: any) => e.value.event), ['PROPOSED', 'CONFIRMED', 'RETRY_REQUIRED', 'CONFIRMED', 'EXECUTED']);
  assert.equal(new Set(history.map((e: any) => e.value.correlationId)).size, 1);
  assert.equal(new Set(history.map((e: any) => e.value.requestDigest)).size, 1);
  assert.equal(history.at(-1).value.receiptId, 'artifact-proof-123');
  assert.ok(!JSON.stringify(history).includes('private original request'));
  assert.equal(read('confirm-ok', 'conversation').status, 'NOT_ARMED');
  assert.deepEqual(read('confirm-history', 'conversation', 'other'), []);
  console.log('PASS confirmation lineage and artifact receipt link survive token deletion; history contains no transcript or reusable authority');

  run('arm', 'cancelled'); run('cancel', 'cancelled');
  assert.equal(read('confirm-history', 'cancelled').at(-1).value.event, 'CANCELLED');
  assert.equal(read('confirm-ok', 'cancelled').status, 'NOT_ARMED');
  run('arm', 'expired'); run('expire', 'unused');
  assert.equal(read('confirm-history', 'expired').at(-1).value.event, 'EXPIRED');
  assert.equal(read('confirm-ok', 'expired').status, 'NOT_ARMED');
  run('arm', 'blocked-confirmation'); run('block-confirmation', 'unused');
  const beforeBlocked = readFileSync(effects, 'utf8');
  assert.throws(() => run('confirm-ok', 'blocked-confirmation'));
  assert.equal(readFileSync(effects, 'utf8'), beforeBlocked);
  run('unblock-confirmation', 'unused');
  assert.equal(read('confirm-ok', 'blocked-confirmation').status, 'EXECUTED');
  console.log('PASS cancellation and expiry remain final; failed confirmation-history commit rolls back the claim before any effect');
  run('arm', 'legacy'); run('legacy', 'legacy');
  read('confirm-fail', 'legacy'); read('confirm-fail', 'legacy');
  assert.equal(read('confirm-fail', 'legacy').status, 'FAILED_TERMINAL'); run('expire', 'unused');
  const legacy = read('confirm-history', 'legacy');
  assert.equal(new Set(legacy.map((e: any) => e.value.requestDigest)).size, 1);
  assert.equal(legacy.at(-1).value.event, 'EXPIRED');
  console.log('PASS pre-journal token migration retains the original request digest through terminal transcript scrubbing and expiry');
  console.log('EVIDENCE_RUNTIME:'+runtime);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
