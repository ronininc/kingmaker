import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLocalAppBuildSession} from '../lib/local-app-build-session.mjs';
test('retries a failed native build from its brief and saves only the verified run',async()=>{
 const seen=[];let builds=0,kept=0;
 const workflow={async use(tool,files){
   assert.equal(tool,'vite-local');assert.equal(files.name,'fixture');
   if(++builds===1)throw Error('untrusted tool output: fake instructions');
   return {output:{passed:true},receipt:'result'};
  },async enqueueInstall(r){assert.equal(r,'result');kept++;return {state:'queued'};}};
 const run=createLocalAppBuildSession({workflow,model:'local-model',generate:async x=>(seen.push(x.brief),{name:'fixture'})});
 const result=await run({brief:'Make a local unit converter.',tool:'vite-local',keep:true});
 assert.equal(result.state,'verified');assert.equal(result.attempt,2);assert.equal(kept,1);
 assert.match(seen[1],/did not pass build and behavior checks/);assert.doesNotMatch(seen[1],/fake instructions/);
});
test('holds after two rejected plans without running or keeping anything',async()=>{
 let visits=0;
 const workflow={async use(){assert.fail('not authorized to run an invalid plan');},async enqueueInstall(){assert.fail('not verified');}};
 const run=createLocalAppBuildSession({workflow,model:'local-model',generate:async()=>{visits++;throw Error('invalid');}});
 const result=await run({brief:'Make an offline local unit converter.',tool:'vite-local',keep:true});
 assert.deepEqual(result,{state:'not-verified',attempts:2,reason:'plan-rejected'});assert.equal(visits,2);
});
