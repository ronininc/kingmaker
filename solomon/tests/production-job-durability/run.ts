import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  const root = initMetaGovernanceTestRuntime('production-durability-');
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const child = join(root, 'child.mts');
  const artifact = join(root, 'part.stl');
  const effects = join(root, 'effects.log');
  writeFileSync(child, `
    import { writeFileSync, appendFileSync } from 'node:fs';
    const s = await import(${JSON.stringify(pathToFileURL(join(repo,'server/src/runtime/production-job-store.ts')).href)});
    const p = await import(${JSON.stringify(pathToFileURL(join(repo,'server/src/runtime/production-jobs.ts')).href)});
    const [action,id,tenant='primary'] = process.argv.slice(2);
    if (action === 'accept') s.saveQueuedProductionJob(p.createProductionJob({ id, tenantId:tenant, request:'render the 3d model on a website', createdAt:new Date().toISOString() }));
    else if (action === 'read') console.log(JSON.stringify(s.getSavedProductionJob(tenant,id) ?? null));
    else if (action === 'list') console.log(JSON.stringify(s.listSavedProductionJobs(tenant)));
    else if (action === 'poll') {
      const {initDb}=await import(${JSON.stringify(pathToFileURL(join(repo,'server/src/storage/db.ts')).href)});
      const {createTenant}=await import(${JSON.stringify(pathToFileURL(join(repo,'server/src/storage/tenants.ts')).href)});
      initDb();for(const name of ['primary','other']){try{createTenant(name,name);}catch{}}
      const {default:express}=await import(${JSON.stringify(pathToFileURL(join(repo,'server/node_modules/express/index.js')).href)});
      const {productionsRouter}=await import(${JSON.stringify(pathToFileURL(join(repo,'server/src/routes/productions.ts')).href)});
      const app=express();app.use('/api/productions',productionsRouter);
      const server=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
      const base='http://127.0.0.1:'+server.address().port+'/api/productions';
      const own=await fetch(base+'/'+id+'?tenantId=primary');const ownBody=await own.json();
      const other=await fetch(base+'/'+id+'?tenantId=other');
      const listing=await (await fetch(base+'?tenantId=primary')).json();
      await new Promise(resolve=>server.close(resolve));
      console.log('POLL_RESULT:'+JSON.stringify({own:own.status,ownBody,other:other.status,listing}));
    }
    else {
      const done = async stage => ({ok:true, artifact:'saved://'+stage.engine});
      const engines = { FABRICATION:async stage => {
        appendFileSync(${JSON.stringify(effects)},id+'\\n');
        writeFileSync(${JSON.stringify(artifact)},'solid proof\\nendsolid proof\\n');
        if(action==='crash-artifact') process.exit(0);
        await new Promise(r=>setTimeout(r,100));
        return {ok:true,artifact:${JSON.stringify(artifact)}};
      }, TITAN:async stage => { if(action==='crash-between') process.exit(0); return done(stage); }, CODEGEN:done };
      console.log(JSON.stringify(await s.runSavedProductionJob(tenant,id,engines)));
    }
  `);
  const args = (action:string,id:string,tenant='primary') => [join(repo,'server/node_modules/tsx/dist/cli.mjs'),child,action,id,tenant];
  const run = (action:string,id:string,tenant='primary') => execFileSync(process.execPath,args(action,id,tenant), {encoding:'utf8',env:process.env,timeout:30000}).trim();
  const read = (id:string,tenant='primary') => JSON.parse(run('read',id,tenant));
  run('accept','queued');
  assert.equal(read('queued').status,'QUEUED');
  assert.equal(read('queued').request,'render the 3d model on a website');
  assert.equal(read('queued','other'),null);
  assert.deepEqual(JSON.parse(run('list','unused','other')),[]);
  console.log('PASS queued intent survives process restart with tenant isolation');
  run('run','queued');
  assert.equal(read('queued').status,'COMPLETE');
  assert.equal(read('queued').stages[0].artifact,artifact);
  const before=readFileSync(effects,'utf8');
  run('run','queued');
  assert.equal(readFileSync(effects,'utf8'),before);
  assert.throws(()=>run('accept','queued'));
  console.log('PASS committed completion, artifact references and duplicate-id refusal survive restart without replay');

  run('accept','between'); run('crash-between','between');
  const between=read('between');
  assert.equal(between.status,'RECOVERY_REQUIRED');
  assert.equal(between.stages[0].status,'COMPLETE');
  assert.equal(between.stages[0].artifact,artifact);
  assert.equal(between.stages[1].status,'RUNNING');
  const afterCrash=readFileSync(effects,'utf8');
  run('run','between');
  assert.equal(readFileSync(effects,'utf8'),afterCrash);
  console.log('PASS crash between stages retains completed work and blocks ambiguous replay');

  run('accept','artifact'); run('crash-artifact','artifact');
  assert.equal(read('artifact').status,'RECOVERY_REQUIRED');
  assert.equal(read('artifact').stages[0].status,'RUNNING');
  assert.ok(existsSync(artifact));
  assert.equal(read('artifact').stages[0].artifact,undefined);
  const afterEffect=readFileSync(effects,'utf8');
  run('run','artifact');
  assert.equal(readFileSync(effects,'utf8'),afterEffect);
  console.log('PASS crash after effect but before checkpoint stays uncertain and does not repeat effect');

  run('accept','race');
  await Promise.all([1,2].map(()=>promisify(execFile)(process.execPath,args('run','race'),{env:process.env,timeout:30000})));
  assert.equal(readFileSync(effects,'utf8').split('\n').filter(x=>x==='race').length,1);
  assert.equal(read('race').status,'COMPLETE');
  console.log('PASS two independent processes cannot execute the same accepted production twice');

  const poll = JSON.parse(run('poll','between').split('POLL_RESULT:')[1]);
  assert.equal(poll.own,200);assert.equal(poll.other,403);
  assert.equal(poll.ownBody.data.job.status,'RECOVERY_REQUIRED');
  assert.equal(poll.ownBody.data.job.stages[0].artifact,artifact);
  assert.match(poll.ownBody.data.notification.headline,/needs reconciliation/);
  assert.ok(poll.listing.data.productions.some((job:any)=>job.id==='queued'&&job.status==='COMPLETE'));
  console.log('PASS fresh HTTP router polls durable completed and interrupted jobs with tenant-scoped lookup');

  const { createProductionJob, runProductionJob, buildNotification } = await import('../../server/src/runtime/production-jobs.js');
  let calls=0;
  const engine=async()=>{calls++;return {ok:true};};
  await assert.rejects(runProductionJob(createProductionJob({id:'disk',tenantId:'primary',request:'render',createdAt:''}),
    {TITAN:engine,CODEGEN:engine,FABRICATION:engine},undefined,undefined,()=>{throw new Error('disk unavailable');}),/disk unavailable/);
  assert.equal(calls,0);
  assert.match(buildNotification(between).headline,/needs reconciliation/);
  assert.doesNotMatch(buildNotification(between).headline,/Nothing was produced/);
  console.log('PASS checkpoint failure prevents engine invocation and interrupted notification preserves uncertainty');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
