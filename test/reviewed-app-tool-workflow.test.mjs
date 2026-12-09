import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createReviewedAppToolWorkflow,digestReviewedPackageTree} from '../lib/reviewed-app-tool-workflow.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
async function fixture(t){
 const packageDir=await mkdtemp('/private/tmp/km-tool-workflow-fixture-');
 const state=await mkdtemp('/private/tmp/km-tool-workflow-state-');
 t.after(async()=>Promise.all([rm(packageDir,{recursive:true,force:true}),rm(state,{recursive:true,force:true})]));
 const entryPath=join(packageDir,'cli.js');await writeFile(entryPath,'console.log("test");');
 const row={id:'test-app-builder',admitted:true,packageDir,entryPath,entrySha256:sha('console.log("test");'),
  releaseBindingSha256:'a'.repeat(64),treeSha256:await digestReviewedPackageTree(packageDir)};
 const received=[];
 return {row,state,received, options:{state,resolveAdmitted:async()=>{
  received.push('resolve');return row;
 },run:async({workDir,operation})=>{
  received.push(operation);
  await mkdir(join(workDir,'dist'));await writeFile(join(workDir,'dist/index.html'),await readFile(join(workDir,'index.html')));
 },scan:async text=>({sha256:sha(text),record:{verdict:'pass'}}),verifyBehavior:async({output})=>{
  received.push('check');
  return {ok:(await readFile(output.index,'utf8')).includes('fixture'),outputSha256:output.outputSha256};
 }}};
}
test('a verified workflow can be saved and replayed on new, differently hashed input',async(t)=>{
 const f=await fixture(t);const one=createReviewedAppToolWorkflow(f.options);
 const first=await one.use(f.row.id,{'index.html':'<h1>First fixture</h1>'});
 const job=await one.enqueueInstall(first.receipt);await one.drain();
 assert.equal((await one.status(job.id)).state,'ready');
 const another=createReviewedAppToolWorkflow(f.options);
 const second=await another.replay(job.id,{'index.html':'<h1>Second fixture</h1>'});
 assert.notEqual(first.receipt.outputSha256,second.receipt.outputSha256);
 assert.match(await readFile(second.output.index,'utf8'),/Second fixture/);
 assert.deepEqual(f.received,['resolve','build','check','resolve','build','check']);
 for(const x of [first,second])t.after(()=>rm(join(x.output.index,'../..'),{recursive:true,force:true}));
});
test('an unreviewed package or tampered package never runs',async(t)=>{
 const f=await fixture(t);const api=createReviewedAppToolWorkflow(f.options);
 f.row.admitted=false;
 await assert.rejects(api.use(f.row.id,{'index.html':'fixture'}),/NO_REVIEWED_TOOL_INTERFACE/);
 f.row.admitted=true;await writeFile(f.row.entryPath,'replaced');
 await assert.rejects(api.use(f.row.id,{'index.html':'fixture'}),/package changed/);
 assert.deepEqual(f.received,['resolve','resolve']);
});
test('rejects escaped paths, config injection and missing independent output checks',async(t)=>{
 const f=await fixture(t);const api=createReviewedAppToolWorkflow(f.options);
 await assert.rejects(api.use(f.row.id,{'index.html':'fixture','../escape.js':'x'}),/unsupported static project/);
 await assert.rejects(api.use(f.row.id,{'index.html':'fixture','package.json':'{}'}),/unsupported static project/);
 await assert.rejects(api.use(f.row.id,{'index.html':'not what the checker expects'}),/behavior not independently verified/);
 assert.deepEqual(f.received,['resolve','build','check']);
 await symlink('/private/tmp',join(f.row.packageDir,'escape'));
 await assert.rejects(digestReviewedPackageTree(f.row.packageDir),/leaves its pinned tree/);
});
