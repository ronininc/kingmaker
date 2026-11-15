import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir}from'node:os';import{join}from'node:path';
import{createMethodConductor}from'../lib/method-conductor.mjs';import{createNativeCreationRuntime}from'../lib/native-creation-runtime.mjs';import{planNativeAssetRequest}from'../lib/native-asset-language.mjs';
const ids=['create-native-pbr-synthesis','create-native-lathe-mesh','create-native-textured-lathe','create-native-usd-lathe','create-native-camera-orbit'];
const make=(quality='procedural-proof')=>createNativeCreationRuntime({conductor:createMethodConductor({indexUrl:new URL('../catalog/native-creation-skills/index.json',import.meta.url),toolProvider:null}),admittedMethodIds:ids,planner:planNativeAssetRequest,approve:async p=>({approved:true,proposalSha256:p.proposalSha256}),filmQualityTarget:quality});
test('real colloquial native material and composed vase generate artifacts, no plugins/model fixtures',async t=>{
 const root=await mkdtemp(join(tmpdir(),'km-native-language-'));t.after(()=>rm(root,{recursive:true,force:true}));const rt=make();
 for(const request of ['hey make me a brushed metal material at 32 pixels seed 9','Please create a stone vase at 32 pixels','make me a USD vase','create a camera orbit with 12 views']){
  const p=await rt.propose(request);const r=await rt.execute(p,{workDir:root});assert.equal(r.status,'completed',r.reason);const receipt=r.runs[0].result.outputs.assets;assert.equal(receipt.record.qualityCertified,false);assert.ok(receipt.record.artifacts.length);for(const a of receipt.record.artifacts)assert.equal((await readFile(a.path)).length,a.bytes);
 }
});
test('actual native execution preserves unsupported production target',async t=>{const root=await mkdtemp(join(tmpdir(),'km-native-quality-'));t.after(()=>rm(root,{recursive:true,force:true}));const rt=make('cyberpunk-2077');const r=await rt.execute(await rt.propose('make me a stone vase'),{workDir:root});assert.equal(r.status,'failed');assert.match(r.reason,/unsupported fidelity target/);});
