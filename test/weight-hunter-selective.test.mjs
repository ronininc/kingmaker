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
test('verified cached selected GGUF transfers zero remote bytes',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');const {materializeLibraryModel}=await import('../lib/brain-library-fetch.mjs');
 const dir=await mkdtemp(join(tmpdir(),'weight-cache-'));let requests=0;
 try{const bytes=Buffer.from('GGUF');const sha256=createHash('sha256').update(bytes).digest('hex');await writeFile(join(dir,'fixture.gguf'),bytes);await writeFile(join(dir,'Modelfile'),'FROM "fixture.gguf"\n');
 const r=await materializeLibraryModel({tag:'fixture',weights:{gguf:'fixture.gguf',size:4,sha256,parts:[{name:'fixture.gguf',size:4,sha256}]}},{dir,create:false,fetchImpl:async()=>{requests++;throw Error('unexpected network');}});
 assert.equal(requests,0);assert.equal(r.transport,'cached-file');assert.equal(r.streamedToOllama,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
