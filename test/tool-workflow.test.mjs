import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { closeSync, createReadStream, existsSync, openSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { downloadReleaseAsset } from '../lib/github-release-asset.mjs';
import { createToolWorkflow } from '../lib/tool-workflow.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
async function shaFile(path) { const h=createHash('sha256'); for await (const chunk of createReadStream(path)) h.update(chunk); return h.digest('hex'); }
const exec=promisify(execFile);
async function workspace(t) {
  const root=await mkdtemp(join(tmpdir(),'tool-workflow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
const fakeGate=async bytes=>({sha256:sha(bytes),record:{verdict:'pass'}});
const make=({id='sample',effect='workspace-output',pin='a'.repeat(64),verify=true}={})=>({
  id,sourceSha256:pin,reviewed:true,
  operations:[{id:'summarize',effect,description:'Summarize the supplied sample records',
    validate:value=>value,invoke:async item=>'Result: '+item,
    verify:async output=>({ok:verify,outputSha256:sha(output)})}],
});
const planner=async ({request,operations})=>({operation:operations[0].id,inputs:request});

test('use works before installation; a paused scan does not block a second use; replay survives a new harness instance',async t=>{
  const state=await workspace(t);
  let unblock;
  const scan=bytes=>new Promise(resolve=>{unblock=()=>resolve(fakeGate(bytes));});
  const deps={state,resolve:async()=>make(),plan:planner,scan};
  const api=createToolWorkflow(deps);
  const run=await api.use('sample',{request:'First brief',workDir:state});
  const save=await api.enqueueInstall(run.receipt);
  assert.equal((await api.status(save.id)).state,'queued');
  const two=await api.use('sample',{request:'Second brief',workDir:state});
  assert.equal(two.output,'Result: Second brief');
  await assert.rejects(api.replay(save.id,{request:'hold',workDir:state}),/NOT_READY/);
  unblock();
  await api.drain();
  const restarted=createToolWorkflow({...deps,scan:()=>{throw Error('should not rescan unchanged skill');}});
  assert.equal((await restarted.replay(save.id,{request:'Third brief',workDir:state})).output,'Result: Third brief');
  const saved=await readFile(join(state,'tool-workflow','skill-'+save.id+'.json'),'utf8');
  assert.ok(!saved.includes('First brief'));
  assert.ok(saved.length < 400);
  assert.equal((await api.status(save.id)).state,'ready');
  await writeFile(join(state,'tool-workflow','skill-'+save.id+'.json'),saved+' ');
  await assert.rejects(restarted.replay(save.id,{request:'blocked',workDir:state}),/METHOD_CHANGED/);
});
test('fail closed on unreviewed adapters, network effects, ambiguous plans, and unverifiable outputs',async t=>{
  const state=await workspace(t),req={request:'a task',workDir:state};
  for(const [resolve,plan,reason] of [
    [async()=>({...make(),reviewed:false}),planner,/NO_REVIEWED/],
    [async()=>make({effect:'external-write'}),planner,/UNSAFE/],
    [async()=>make(),async()=>({operation:'different'}),/NO_MATCHING/],
    [async()=>make({verify:false}),planner,/NOT_VERIFIED/],
  ]) {
    await assert.rejects(createToolWorkflow({state,resolve,plan,scan:fakeGate}).use('sample',req),reason);
  }
});
test('scan failure holds the skill but does not change the direct result; changed interface stops replay',async t=>{
  const state=await workspace(t);
  const run={request:'A',workDir:state};
  const deps={state,resolve:async()=>make(),plan:planner};
  const held=createToolWorkflow({...deps,scan:async()=>{throw Error('unavailable');}});
  await assert.rejects(held.enqueueInstall({}),/VERIFIED_TOOL_RUN_REQUIRED/);
  const original=await held.use('sample',run);
  const a=await held.enqueueInstall(original.receipt);
  await held.drain();
  assert.equal(original.output,'Result: A');
  assert.equal((await held.status(a.id)).state,'held');
  const live=createToolWorkflow({...deps,scan:fakeGate});
  const b=await live.enqueueInstall((await live.use('sample',run)).receipt);
  await live.drain();
  const changed=createToolWorkflow({...deps,resolve:async()=>make({pin:'b'.repeat(64)}),scan:fakeGate});
  await assert.rejects(changed.replay(b.id,run),/INTERFACE_CHANGED/);
});

const localPandoc='/usr/bin/pandoc';
const acquirePandoc=process.env.KINGMAKER_TEST_ACQUIRE_PANDOC==='1';

async function acquireProofPandoc(root) {
  assert.equal(process.platform,'darwin');
  assert.equal(process.arch,'arm64');
  // Independently pinned publisher asset; no installer or repository clone.
  const receipt=await downloadReleaseAsset({
    owner:'jgm',repo:'pandoc',release:'3.14',name:'pandoc-3.14-arm64-macOS.zip',
    expectedSha256:'58d6593884fec9d4424b641b92503c316d9c36decb2891ff8d73ae74dd3b6304',
    expectedSize:43712865,maxAttempts:1,signal:AbortSignal.timeout(90_000),
  },join(root,'pandoc.zip'));
  assert.equal(receipt.skipped,false);
  const {stdout: listing}=await exec('/usr/bin/unzip',['-Z1',receipt.dest],{timeout:15_000,maxBuffer:1024*1024});
  const matches=listing.split(/\r?\n/).filter(p=>/^(?:\.\/)?(?:pandoc-[0-9.]+(?:-arm64)?(?:-macOS)?\/bin\/)?pandoc$/.test(p));
  assert.equal(matches.length,1,'expected exactly one executable in the publisher archive');
  const target=join(root,'pandoc');
  const output=openSync(target,'wx',0o700);
  try {
    execFileSync('/usr/bin/unzip',['-p',receipt.dest,matches[0]],{stdio:['ignore',output,'pipe'],timeout:20_000});
  } finally {closeSync(output);}
  assert.ok(statSync(target).size>100_000,'incomplete executable');
  const {stdout}=await exec(target,['--version'],{cwd:root,timeout:10_000});
  assert.match(stdout,/^pandoc 3\.14(?:\s|$)/);
  console.log('Kingmaker acquired and verified Pandoc 3.14 in the temporary job directory');
  return target;
}

test('real Pandoc produces a verified DOCX and PPTX without saving or installing a tool', {skip:!acquirePandoc&&!existsSync(localPandoc)},async t=>{
  const state=await workspace(t);
  const pandoc=acquirePandoc?await acquireProofPandoc(state):localPandoc;
  const formats={document:'docx',slides:'pptx'};
  const options=Object.entries(formats).map(([id,ext])=>({
    id,effect:'workspace-output',description:'Convert the local brief to '+ext,
    validate(input) { assert.equal(input,undefined); },
    async invoke(_,{workDir}) {
      const path=join(workDir,'handoff.'+ext);
      await exec(pandoc,['--from=markdown',join(workDir,'brief.md'),'--output',path],{timeout:10_000});
      return path;
    },
    async verify(path) {
      const members=ext==='docx'?'word/document.xml':'ppt/slides/slide*.xml';
      const {stdout}=await exec('/usr/bin/unzip',['-p',path,members],{timeout:10_000});
      return {ok:stdout.includes('Check the pickup link.'),outputSha256:sha(await readFile(path))};
    },
  }));
  await writeFile(join(state,'brief.md'),'# Cafe handoff\n\n## Launch\n\nCheck the pickup link.\n');
  const api=createToolWorkflow({state,resolve:async()=>({reviewed:true,id:'pandoc',sourceSha256:await shaFile(pandoc),operations:options}),plan:async({request})=>({operation:request.includes('deck')?'slides':'document'}),scan:()=>{throw Error('direct use must never call the scanner');}});
  await api.use('pandoc',{request:'Make a Word document for the handoff',workDir:state});
  await api.use('pandoc',{request:'Make a slide deck for the handoff',workDir:state});
  assert.ok(!existsSync(join(state,'tool-workflow')));
});

test('owner use and install are separate commands and never share receipts across conversations',async t=>{
  const {createToolWorkflowCommands}=await import('../lib/tool-workflow-commands.mjs');
  const state=await workspace(t);
  const workflow=createToolWorkflow({state,plan:planner,scan:fakeGate,resolve:async()=>make()});
  const command=createToolWorkflowCommands({workflow,workDirFor:async()=>state});
  const first={owner:true,conversation:'a'};
  assert.equal(await command('/use sample Run it',{owner:false,conversation:'a'}),null);
  assert.equal((await command('/use sample Make the first report',first)).output,'Result: Make the first report');
  assert.equal((await command('/install',{owner:true,conversation:'b'})).state,'no-verified-run');
  const save=await command('/install',first);
  assert.equal(save.state,'queued');
  await workflow.drain();
  assert.equal((await command('/install status '+save.id,first)).state,'ready');
  assert.equal((await command('/use skill:'+save.id+' Make a new report',first)).output,'Result: Make a new report');
  assert.equal(await command('/install some/existing-repo',first),null);
});
