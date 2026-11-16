// Small reference executor for one explicitly supported architecture: sequential
// F32 dense/ReLU layers with named output heads. Not an LLM, GGUF or general model loader.
import {createHash} from 'node:crypto';
import {createSelectiveTensorReader,validateTensorManifest} from './selective-tensor-reader.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
export function createSelectiveDenseExecutor({specBytes,specSha256,manifestBytes,manifestSha256,readRange}={}){
 const raw=Buffer.from(specBytes);
 if(raw.length>65536||sha(raw)!==specSha256)throw Error('dense model spec pin mismatch or size budget');
 const spec=JSON.parse(raw),manifest=validateTensorManifest(manifestBytes,manifestSha256);
 if(spec.schema!=='kingmaker.dense-heads/1'||spec.manifestSha256!==manifestSha256||!Number.isSafeInteger(spec.inputWidth)||spec.inputWidth<1||spec.inputWidth>128||!Array.isArray(spec.shared)||!spec.heads||typeof spec.heads!=='object'||Array.isArray(spec.heads)||Object.keys(spec.heads).length>16)throw Error('unsupported dense model specification');
 const tensors=new Map(manifest.tensors.map(t=>[t.name,t]));
 const compile=layers=>{
  if(!Array.isArray(layers)||layers.length<1||layers.length>8)throw Error('dense layer count budget');let width=spec.inputWidth,ops=0;
  for(const layer of layers){
   const w=tensors.get(layer.weight),b=tensors.get(layer.bias);
   if(!w||!b||w.dtype!=='F32'||b.dtype!=='F32'||w.shape.length!==2||b.shape.length!==1||w.shape[1]!==width||w.shape[0]!==b.shape[0]||w.shape[0]>128||!['none','relu'].includes(layer.activation))throw Error('incompatible dense tensor shapes or activation');
   ops+=w.shape[0]*width;width=w.shape[0];
  }
  if(ops>65536)throw Error('dense operation budget');return {layers,ops,outputWidth:width};
 };
 const plans=new Map(Object.entries(spec.heads).map(([name,layers])=>[name,compile([...spec.shared,...layers])]));
 const reader=createSelectiveTensorReader({manifestBytes,manifestSha256,readRange,maxReadBytes:256*1024,maxTensorBytes:128*1024});
 const decode=bytes=>{const out=new Float32Array(bytes.length/4);for(let i=0;i<out.length;i++){const value=bytes.readFloatLE(i*4);if(!Number.isFinite(value))throw Error('nonfinite dense weight');out[i]=value;}return out;};
 return {
  readiness:{architecture:'kingmaker.dense-heads/1',inferenceReady:true,scope:'bounded F32 dense/ReLU reference executor only; not LLM reasoning'},
  async forward({input,head}){
   const plan=plans.get(head);if(!plan)throw Error('unknown output head');
   if(!Array.isArray(input)||input.length!==spec.inputWidth||input.some(x=>typeof x!=='number'||!Number.isFinite(x)||Math.abs(x)>1e6))throw Error('invalid dense input');
   let activation=Float32Array.from(input),bytes=0,peak=0;const receipts=[];
   for(const layer of plan.layers){
    // Only this layer's tensors and manifest-declared dependencies enter memory.
    // Await each layer; do not preload unrelated heads or the entire checkpoint.
    const read=await reader.read([layer.weight,layer.bias]);
    const w=decode(read.tensors[layer.weight]),b=decode(read.tensors[layer.bias]);
    peak=Math.max(peak,read.receipt.weightBytesRead);bytes+=read.receipt.weightBytesRead;receipts.push(read.receipt);
    const out=new Float32Array(b.length);
    for(let row=0;row<out.length;row++){let sum=b[row];for(let col=0;col<activation.length;col++)sum+=w[row*activation.length+col]*activation[col];out[row]=layer.activation==='relu'?Math.max(0,sum):sum;if(!Number.isFinite(out[row]))throw Error('nonfinite dense output');}
    activation=out;
   }
   return {output:Array.from(activation),receipt:{schema:'kingmaker.selective-dense-forward/1',architecture:spec.schema,head,specSha256,manifestSha256,inferenceExecuted:true,weightBytesRead:bytes,peakLayerPayloadBytes:peak,checkpointBytes:manifest.source.bytes,multiplyAccumulateOperations:plan.ops,layerReceipts:receipts,transport:'injected bounded range source',scope:'exact supported dense forward, not language reasoning or general incompatible weights'}};
  }
 };
}
