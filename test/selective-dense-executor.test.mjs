import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createSelectiveDenseExecutor} from '../lib/selective-dense-executor.mjs';import {createLocalTensorRangeSource} from '../lib/selective-tensor-reader.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(){const definitions=[['shared.w',[2,2],[1,2,-1,1]],['shared.b',[2],[0,1]],['a.w',[1,2],[3,4]],['a.b',[1],[2]],['b.w',[1,2],[-2,5]],['b.b',[1],[-1]]];let offset=0;const blocks=[],tensors=[];
for(const [name,shape,values] of definitions){const bytes=Buffer.alloc(values.length*4);values.forEach((x,i)=>bytes.writeFloatLE(x,i*4));blocks.push(bytes);tensors.push({name,shape,dtype:'F32',offset,length:bytes.length,sha256:hash(bytes),dependencies:[]});offset+=bytes.length;}
const checkpoint=Buffer.concat(blocks),manifestBytes=Buffer.from(JSON.stringify({schema:'kingmaker.tensor-ranges/1',source:{id:'dense-fixture',bytes:checkpoint.length,sha256:hash(checkpoint)},tensors})),manifestSha256=hash(manifestBytes);
const spec={schema:'kingmaker.dense-heads/1',manifestSha256,inputWidth:2,shared:[{weight:'shared.w',bias:'shared.b',activation:'relu'}],heads:{a:[{weight:'a.w',bias:'a.b',activation:'none'}],b:[{weight:'b.w',bias:'b.b',activation:'none'}]}};
const specBytes=Buffer.from(JSON.stringify(spec));return {checkpoint,manifestBytes,manifestSha256,specBytes,specSha256:hash(specBytes)};}
test('actual selective dense inference matches full-weight baseline and never reads unused head',async()=>{
 const f=fixture(),dir=await mkdtemp(join(tmpdir(),'dense-executor-'));let source;
 try{const path=join(dir,'weights.bin');await writeFile(path,f.checkpoint);source=await createLocalTensorRangeSource(path);const reads=[];const executor=createSelectiveDenseExecutor({...f,readRange:async r=>{reads.push([r.start,r.end]);return source.readRange(r)}});
 const a=await executor.forward({input:[2,3],head:'a'}); // shared = [8,2], a = 3*8+4*2+2 = 34
 assert.deepEqual(a.output,[34]);assert.equal(a.receipt.inferenceExecuted,true);assert.equal(a.receipt.weightBytesRead,36);assert.equal(a.receipt.checkpointBytes,48);assert.equal(a.receipt.peakLayerPayloadBytes,24);assert.equal(a.receipt.multiplyAccumulateOperations,6);assert.ok(reads.every(([,end])=>end<36));
 reads.length=0;const b=await executor.forward({input:[2,3],head:'b'});assert.deepEqual(b.output,[-7]);assert.equal(b.receipt.weightBytesRead,36);assert.ok(reads.every(([start,end])=>end<24||start>=36));
 for(const input of [[1,-4],[0,0],[-3,5]]){const shared=[Math.max(0,input[0]+2*input[1]),Math.max(0,-input[0]+input[1]+1)];const expected=3*shared[0]+4*shared[1]+2;assert.deepEqual((await executor.forward({input,head:'a'})).output,[expected]);}
 }finally{await source?.close();await rm(dir,{recursive:true,force:true});}
});
test('unsupported head, corrupt bytes and incompatible model specs fail without pretending output',async()=>{
 const f=fixture();let calls=0;const executor=createSelectiveDenseExecutor({...f,readRange:async({start,end})=>{calls++;return Buffer.alloc(end-start+1)}});
 await assert.rejects(executor.forward({input:[2,3],head:'missing'}),/unknown/);assert.equal(calls,0);await assert.rejects(executor.forward({input:[2,3],head:'a'}),/digest/);
 const spec=JSON.parse(f.specBytes);spec.inputWidth=3;const specBytes=Buffer.from(JSON.stringify(spec));assert.throws(()=>createSelectiveDenseExecutor({...f,specBytes,specSha256:hash(specBytes),readRange:async()=>{}}),/incompatible/);
});
