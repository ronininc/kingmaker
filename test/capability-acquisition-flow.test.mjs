import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createToolWorkflow} from '../lib/tool-workflow.mjs';
import {createCapabilityAcquisition} from '../lib/capability-acquisition-flow.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
test('missing capability waits for owner choice, uses only that option, and keeps a verified method',async t=>{
 const state=await mkdtemp(join(tmpdir(),'km-acquire-flow-'));t.after(()=>rm(state,{recursive:true,force:true}));
 let used=[],release;
 const workflow=createToolWorkflow({state,scan:text=>new Promise(resolve=>{release=()=>resolve({sha256:sha(text),record:{verdict:'pass'}});}),
  resolve:async id=>({id,reviewed:true,sourceSha256:'a'.repeat(64),operations:[{id:'convert',effect:'workspace-output',description:'Convert a local sample into a document',validate:x=>x,invoke:async x=>{used.push(id);return x.toUpperCase();},verify:async x=>({ok:true,outputSha256:sha(x)})}]}),
  plan:async({request})=>({operation:'convert',inputs:request})});
 const a=createCapabilityAcquisition({workflow,identifyNeed:async()=>({missing:true,publicTerms:['markdown','to','docx']}),
  discover:async q=>{assert.deepEqual(q,{terms:['markdown','to','docx'],exactPhrase:true,limit:6});return {candidates:[{repository:'org/one'},{repository:'org/two'}]};},
  reviewCandidate:async row=>({repository:row.repository,tool:row.repository.split('/')[1],license:'MIT',bestFor:'Local conversion',tradeoff:'Requires a verified local binary'})});
 const req={conversation:'owner',request:'private sample content',workDir:state};
 assert.equal((await a.start(req)).state,'public-search-approval-required');
 const offer=await a.start({...req,allowPublicSearch:true});
 assert.equal(offer.state,'awaiting-choice');
 assert.equal(offer.options.length,2);
 assert.deepEqual(used,[]);
 const choice={conversation:'owner',offerId:offer.offerId,optionId:offer.options[1].id,keep:true};
 await assert.rejects(a.choose({...choice,owner:false}),/OWNER_CHOICE_REQUIRED/);
 await assert.rejects(a.choose({...choice,conversation:'other',owner:true}),/OWNER_CHOICE_REQUIRED/);
 const run=await a.choose({...choice,owner:true});
 assert.equal(run.output,'PRIVATE SAMPLE CONTENT');
 assert.deepEqual(used,['two']);
 assert.equal(run.saved.state,'queued');
 release();await workflow.drain();
 assert.equal((await workflow.replay(run.saved.id,{request:'different document',workDir:state})).output,'DIFFERENT DOCUMENT');
 await assert.rejects(a.choose({...choice,owner:true}),/OWNER_CHOICE_REQUIRED/);
});
