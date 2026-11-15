import test from 'node:test';
import assert from 'node:assert/strict';
import {cacheCandidatesForTask,beforeModelSelection} from '../lib/weight-hunter.mjs';
const model=(tag,score)=>({tag,slug:tag,weights:{sha256:'a'.repeat(64),gguf:'x.gguf',parts:[{size:4}]},bench:[{fits:true,tokS:100,tools:score,route:score,write:score}]});
const library={models:[model('winner',90),...Array.from({length:100},(_,i)=>model(`other${i}`,30))]};
test('101 model catalog probes only winning score and ensures only one model',async()=>{
 const candidates=cacheCandidatesForTask({text:'write a story',library});assert.deepEqual(candidates.map(x=>x.tag),['winner']);
 const ensures=[];const r=await beforeModelSelection({text:'write a story',library,calibration:{weightHunter:{on:true}},ensure:async p=>ensures.push(p.tag)});
 assert.equal(r.model,'winner');assert.deepEqual(ensures,['winner']);
});
test('installed winner needs no cache probes or materialization',async()=>{
 assert.deepEqual(cacheCandidatesForTask({text:'write a story',library,installed:['winner']}),[]);
 let ensures=0;await beforeModelSelection({text:'write a story',library,installed:['winner'],calibration:{weightHunter:{on:true}},ensure:async()=>ensures++});assert.equal(ensures,0);
});
test('ties retain cache preference; irrelevant lane avoids probing',()=>{
 const tied={models:[model('one',90),model('two',90),model('lower',2)]};
 assert.deepEqual(cacheCandidatesForTask({text:'write a story',library:tied}).map(x=>x.tag),['one','two']);
 assert.deepEqual(cacheCandidatesForTask({text:'open https://example.com',library:tied}),[]);
});
test('disabled hunter does not load catalog or ensure weights',async()=>{
 const bad=async()=>{throw new Error('unexpected I/O');};const r=await beforeModelSelection({text:'write',calibration:{},loadLibrary:bad,ensure:bad});assert.equal(r.enabled,false);
});
