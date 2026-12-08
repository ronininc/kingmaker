import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createToolRepair} from '../lib/tool-repair.mjs';

test('recovers from an unverified result using a reviewed alternative and new workspace',async()=>{
 let n=0;const called=[];
 const repair=createToolRepair({
  use:async(id,args)=>{called.push({id,...args});if(id==='first') throw Error('TOOL_RESULT_NOT_VERIFIED');if(id==='unknown') throw Error('NO_REVIEWED_TOOL_INTERFACE');return {output:'formatted document',receipt:{outputSha256:'a'.repeat(64)}};},
  findAlternatives:async args=>{assert.deepEqual(args,{terms:['markdown','docx'],reason:'TOOL_RESULT_NOT_VERIFIED'});return ['first','unknown','reviewed','unused'];},
  makeWorkDir:async()=>'/tmp/repair-'+(++n),
 });
 const r=await repair({initial:'first',request:'Confidential local brief',publicTerms:['markdown','docx']});
 assert.equal(r.state,'verified');
 assert.deepEqual(called.map(x=>x.id),['first','unknown','reviewed']);
 assert.equal(new Set(called.map(x=>x.workDir)).size,3);
 assert.equal(r.result.output,'formatted document');
});
test('authority failures are terminal, and result failures exhaust the bounded queue',async()=>{
 let searches=0,n=0;
 const d={findAlternatives:async()=>{searches++;return ['second','third','fourth'];},makeWorkDir:async()=>'/tmp/repair-'+(++n)};
 const denied=createToolRepair({...d,use:async()=>{throw Error('OWNER_APPROVAL_REQUIRED');}});
 const req={initial:'first',request:'Build a slide deck',publicTerms:['pptx']};
 await assert.rejects(denied(req),/OWNER_APPROVAL_REQUIRED/);
 assert.equal(searches,0);
 const exhausted=createToolRepair({...d,use:async()=>{throw Error('TOOL_RESULT_NOT_VERIFIED');}});
 assert.equal((await exhausted(req)).attempts.length,3);
 assert.equal(searches,1);
});
