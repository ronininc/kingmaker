import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  const runtime = initMetaGovernanceTestRuntime('production-result-proof-');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const moduleUrl = (p:string) => JSON.stringify(pathToFileURL(join(root,p)).href);
  const child = join(runtime,'child.mts');
  const artifact = join(runtime,'result.png');
  const effects = join(runtime,'effects.log');
  const dbfile = join(runtime,'data/sqlite/nodes/production-jobs.db');
  // Real tiny PNG; testing recovery of bytes, not image generation quality.
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  writeFileSync(child, `
    import { DatabaseSync } from 'node:sqlite';
    import { appendFileSync,writeFileSync } from 'node:fs';
    const store=await import(${moduleUrl('server/src/runtime/production-job-store.ts')});
    const jobs=await import(${moduleUrl('server/src/runtime/production-jobs.ts')});
    const [action,id,tenant='primary']=process.argv.slice(2);
    const output=${JSON.stringify(artifact)};
    if(action==='accept') store.saveQueuedProductionJob(jobs.createProductionJob({id,tenantId:tenant,request:id==='multi'?'render a website':'render',createdAt:'2026-09-13T00:00:00.000Z'}));
    else if(action==='read') console.log('RESULT:'+JSON.stringify(store.getSavedProductionJob(tenant,id)??null));
    else if(action==='reconcile') console.log('RESULT:'+JSON.stringify(await store.reconcileSavedProductionJob(tenant,id)??null));
    else if(action==='change-request') { const db=new DatabaseSync(${JSON.stringify(dbfile)});const row=db.prepare('SELECT value FROM jobs WHERE tenant=? AND id=?').get(tenant,id);const job=JSON.parse(row.value);job.request='changed request';db.prepare('UPDATE jobs SET value=? WHERE tenant=? AND id=?').run(JSON.stringify(job),tenant,id);db.close(); }
    else {
      const inspector=new DatabaseSync(${JSON.stringify(dbfile)});
      const clock=()=>{if(action==='crash-journal'&&inspector.prepare('SELECT count(*) AS n FROM stage_receipts WHERE tenant=? AND job=?').get(tenant,id).n>0) process.exit(0);return new Date().toISOString();};
      const engine=async()=>{appendFileSync(${JSON.stringify(effects)},id+'\\n');writeFileSync(output,Buffer.from(${JSON.stringify(png)},'base64'));if(action==='crash-effect')process.exit(0);return {ok:true,artifact:output};};
      const result=await store.runSavedProductionJob(tenant,id,{TITAN:engine,CODEGEN:engine,FABRICATION:engine},clock);
      console.log('RESULT:'+JSON.stringify(result));inspector.close();
    }
  `);
  const run=(action:string,id:string,tenant='primary')=>execFileSync(process.execPath,[join(root,'server/node_modules/tsx/dist/cli.mjs'),child,action,id,tenant],{env:process.env,encoding:'utf8',timeout:30000});
  const value=(action:string,id:string,tenant='primary')=>JSON.parse(run(action,id,tenant).split('RESULT:')[1]);
  run('accept','journal');run('crash-journal','journal');
  assert.equal(value('read','journal').stages[0].status,'RUNNING');
  const recovered=value('reconcile','journal');
  assert.equal(recovered.job.status,'COMPLETE');assert.equal(recovered.verifiedStages.length,1);assert.equal(recovered.job.stages[0].artifact,artifact);
  const effectCount=readFileSync(effects,'utf8');run('run','journal');assert.equal(readFileSync(effects,'utf8'),effectCount);
  assert.equal(value('reconcile','journal','other'),null);
  console.log('PASS result receipt survives process exit before checkpoint and reconciles without engine replay');

  run('accept','multi');run('crash-journal','multi');
  const partial=value('reconcile','multi');assert.equal(partial.job.status,'RECOVERY_REQUIRED');assert.equal(partial.verifiedStages.length,1);
  assert.equal(partial.job.stages[1].status,'PENDING');
  console.log('PASS saved first-stage result is recovered while unstarted downstream work remains unresolved');

  run('accept','effect');run('crash-effect','effect');
  const unknown=value('reconcile','effect');assert.equal(unknown.job.status,'RECOVERY_REQUIRED');assert.equal(unknown.verifiedStages.length,0);
  console.log('PASS artifact existence alone cannot prove an unrecorded engine result');

  writeFileSync(artifact,'tampered');
  const tampered=value('reconcile','journal');assert.equal(tampered.job.status,'RECOVERY_REQUIRED');assert.equal(tampered.verifiedStages.length,0);
  assert.match(tampered.issues[0].reason,/digest|path/);
  unlinkSync(artifact);assert.equal(value('reconcile','journal').verifiedStages.length,0);
  const target=join(runtime,'other.png');writeFileSync(target,Buffer.from(png,'base64'));symlinkSync(target,artifact);
  assert.equal(value('reconcile','journal').verifiedStages.length,0);
  unlinkSync(artifact);writeFileSync(artifact,Buffer.from(png,'base64'));
  assert.equal(value('reconcile','journal').job.status,'COMPLETE');
  console.log('PASS changed, missing and symlink-retargeted artifacts are rejected; exact bytes at original path recover');

  run('change-request','journal');const changed=value('reconcile','journal');assert.equal(changed.job.status,'RECOVERY_REQUIRED');assert.match(changed.issues[0].reason,/request/);
  console.log('PASS receipt cannot be reused for an altered saved request');

  const { initDb }=await import('../../server/src/storage/db.js');const {createTenant}=await import('../../server/src/storage/tenants.js');
  initDb();for(const tenant of ['primary','other']){try{createTenant(tenant,tenant);}catch{}}
  const {reconcileSavedProductionJob}=await import('../../server/src/runtime/production-job-store.js');
  const {restoreProductionToConsole}=await import('../../server/src/runtime/production-console-restore.js');
  const {currentWall,getPane,resetWall}=await import('../../server/src/runtime/evidence-feed.js');
  const {managedProductionStageCount}=await import('../../server/src/runtime/production-engine-supervisor.js');
  // Restore the valid stage from the partial job; no start observer may fire.
  resetWall();const recovery=(await reconcileSavedProductionJob('primary','multi'))!;
  const before=readFileSync(effects,'utf8');const first=restoreProductionToConsole(recovery,'recovered-session');const count=currentWall().length;
  const again=restoreProductionToConsole(recovery,'recovered-session');assert.deepEqual(first,again);assert.equal(currentWall().length,count);
  assert.equal(getPane(first.jobPaneId)?.status,'BLOCKED');
  assert.equal(getPane(first.stagePaneIds[0])?.status,'DONE');assert.equal(getPane(first.stagePaneIds[1])?.status,'BLOCKED');
  assert.ok(getPane(first.stagePaneIds[0])?.frames.some(f=>f.detail?.imagePath===artifact));
  assert.equal(managedProductionStageCount('TITAN'),0);assert.equal(readFileSync(effects,'utf8'),before);
  const blocked=restoreProductionToConsole(unknown,'uncertain-session');assert.equal(getPane(blocked.stagePaneIds[0])?.status,'BLOCKED');
  assert.ok(!getPane(blocked.stagePaneIds[0])?.frames.some(f=>f.detail?.imagePath));
  assert.throws(()=>restoreProductionToConsole({...recovery,job:{...recovery.job,tenantId:'other'}},'other'),/local primary/);
  console.log('PASS console restore is idempotent, verifies media, shows unresolved stages and never starts a managed engine');

  const {default:express}=await import('../../server/node_modules/express/index.js');
  const {productionsRouter}=await import('../../server/src/routes/productions.js');
  const app=express();app.use(express.json());
  // Inject server-owned session identity; the request cannot choose this value.
  app.use((req:any,res:any,next:any)=>{if(req.headers['x-test-session']==='other')res.locals.authSession={account:{defaultTenantId:'other'}};next();});
  app.use('/api/productions',productionsRouter);
  const server=await new Promise<any>(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
  const base='http://127.0.0.1:'+server.address().port+'/api/productions';
  try {
    assert.equal((await fetch(base+'/multi/recovery?tenantId=other')).status,403);
    assert.equal((await fetch(base+'/multi/recovery?tenantId=primary',{headers:{'x-test-session':'other'}})).status,403);
    assert.equal((await fetch(base+'/multi/recovery?tenantId=other',{headers:{'x-test-session':'other'}})).status,404);
    const result=await (await fetch(base+'/multi/recovery?tenantId=primary')).json() as any;
    assert.equal(result.data.verifiedStages.length,1);
    const restored=await (await fetch(base+'/multi/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tenantId:'primary',sessionId:'http-restore'})})).json() as any;
    assert.ok(restored.data.jobPaneId);assert.equal(restored.data.recovery.job.status,'RECOVERY_REQUIRED');
    assert.equal((await fetch(base+'/multi/restore',{method:'POST',headers:{'Content-Type':'application/json','x-test-session':'other'},body:JSON.stringify({tenantId:'other',sessionId:'x'})})).status,409);
    assert.equal((await fetch(base+'/multi/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tenantId:'primary',sessionId:'x'.repeat(201)})})).status,400);
    assert.equal(readFileSync(effects,'utf8'),before);
    console.log('PASS HTTP reconciliation and console restore enforce the bound account and preserve the no-execution boundary');
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
