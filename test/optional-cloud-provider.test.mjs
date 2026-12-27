import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { PROVIDERS, prepareProviderRequest, sendProviderRequest, cmdProvider } from '../lib/optional-cloud-provider.mjs';

const profile=PROVIDERS[0], id=profile.id, model=profile.api.models[0], text='Write one sentence describing a blue notebook.';
const synthetic='fixture-key-do-not-use';
const response=()=>new Response(JSON.stringify({choices:[{message:{content:'A blue notebook.',tool_calls:[]},finish_reason:'stop'}],usage:{prompt_tokens:8,completion_tokens:4}}));
test('real CLI catalog is read-only; noninteractive ask/open fail without external requests',()=>{
 const list=execFileSync(process.execPath,['lib/cli.mjs','provider','list'],{encoding:'utf8'});assert.match(list,/uncensored-ai.*separate credits/);assert.match(list,/freebuff.*Free API lane available/);assert.doesNotMatch(list,/freebuff.*website only/);
 for(const args of [['ask',id,model],['open','freebuff'],['ask','freebuff','some-model']]){
  const r=spawnSync(process.execPath,['lib/cli.mjs','provider',...args],{encoding:'utf8'});assert.equal(r.status,2);
 }
});
test('Freebuff entry offers its free API lane; invalid model/provider/control text denied',()=>{
 const freePlan=prepareProviderRequest('freebuff','deepseek/deepseek-v4-flash-fast','hi');
 assert.equal(freePlan.endpoint,'https://api.freebuff.page/v1/chat/completions');
 assert.equal(freePlan.costCents,0);
 assert.equal(freePlan.free,true);
 for(const a of [['freebuff','any','hi'],['bad','any','hi'],[id,'bad','hi'],[id,model,'hi\x1b'],[id,model,'x'.repeat(8001)]])assert.throws(()=>prepareProviderRequest(...a));
});
test('declined approval leaves key unread and transport uncalled',async()=>{
 let keys=0,calls=0;
 const r=await sendProviderRequest({id,model,text,approve:async()=>false,key:async()=>{keys++;return synthetic;},fetchImpl:async()=>{calls++;return response();}});
 assert.deepEqual(r,{state:'cancelled'});assert.equal(keys,0);assert.equal(calls,0);
});
test('one approved exact text uses documented HTTPS endpoint and dedicated key, receives only text',async()=>{
 let calls=0;
 const r=await sendProviderRequest({id,model,text,approve:async p=>{assert.equal(p.costCents,5);assert.equal(p.text,text);assert.ok(Object.isFrozen(p));return true;},key:async()=>synthetic,fetchImpl:async(url,opts)=>{
  calls++;assert.equal(url,profile.api.endpoint);assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.equal(opts.headers.authorization,'Bearer '+synthetic);assert.deepEqual(JSON.parse(opts.body),{model,messages:[{role:'user',content:text}],max_tokens:512,stream:false});return response();}});
 assert.equal(calls,1);assert.deepEqual(r,{state:'answered',content:'A blue notebook.',finishReason:'stop',usage:{input:8,output:4},costCents:5});
});
test('HTTP failure, network error and invalid credential never retry or expose provider body',async()=>{
 for (const f of [async()=>new Response('fixture secret body',{status:402}),async()=>{throw new Error('fixture secret body')}]){
  let calls=0;await assert.rejects(sendProviderRequest({id,model,text,approve:async()=>true,key:async()=>synthetic,fetchImpl:async()=>{calls++;return f();}}),e=>!e.message.includes('fixture secret body'));assert.equal(calls,1);
 }
 await assert.rejects(sendProviderRequest({id,model,text,approve:async()=>true,key:async()=>'',fetchImpl:async()=>{assert.fail('invalid key reaches network');}}),/No valid provider/);
});
test('Freebuff free lane errors never mention credits',async()=>{
 for (const f of [async()=>new Response('secret',{status:402}),async()=>{throw new Error('secret')}]){
  await assert.rejects(sendProviderRequest({id:'freebuff',model:'deepseek/deepseek-v4-flash-fast',text,approve:async()=>true,key:async()=>synthetic,fetchImpl:f}),e=>/Free API/.test(e.message)&&!/credits/i.test(e.message));
 }
});
test('actual interactive command entry confirms exact prompt and never opens or submits implicitly',async()=>{
 for(const decision of ['NO','SEND']){
  const prompts=[text,decision];let printed='',calls=0,keys=0,closed=0;
  const output={isTTY:true,write:s=>printed+=s},input={isTTY:true};
  const rc=await cmdProvider(['ask',id,model],{input,output,error:output,makeInterface:()=>({question:async()=>prompts.shift(),close:()=>closed++}),readKey:async()=>{keys++;return synthetic;},fetchImpl:async()=>{calls++;return response();}});
  assert.equal(rc,0);assert.match(printed,/Exact text: "Write one sentence/);assert.match(printed,/\$0.05/);assert.doesNotMatch(printed,new RegExp(synthetic));
  assert.equal(keys,decision==='SEND'?1:0);assert.equal(calls,keys);assert.equal(closed,1);
 }
});
test('manual window navigation opens only provider-owned URLs and never calls API',async()=>{
 const opened=[];const opts={input:{isTTY:true},output:{isTTY:true,write(){}},error:{write(){}},opener:u=>opened.push(u),fetchImpl:()=>assert.fail('website entry must not invoke API')};
 await cmdProvider(['open','freebuff'],opts);await cmdProvider(['open',id],opts);await cmdProvider(['docs',id],opts);
 assert.deepEqual(opened,['https://freebuff.com/','https://uncensored.ai/','https://uncensored.ai/api']);
});
