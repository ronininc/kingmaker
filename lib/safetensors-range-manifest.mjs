// Build Kingmaker's verified range manifest from a standard SafeTensors header.
// Tensor digests remain externally pinned: a file header describes layout, not trust.
import {createHash} from 'node:crypto';

const HASH=/^[a-f0-9]{64}$/;
const DTYPE={F32:4,F16:2,BF16:2,I64:8,I32:4,I8:1,U8:1};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function createSafetensorsRangeManifest({source,readRange,tensorSha256,dependencies={},maxHeaderBytes=1024*1024}={}){
 if(!source?.id||!HASH.test(source.sha256??'')||!Number.isSafeInteger(source.bytes)||source.bytes<9||typeof readRange!=='function'||!tensorSha256||typeof tensorSha256!=='object'||Array.isArray(tensorSha256)||!Number.isSafeInteger(maxHeaderBytes)||maxHeaderBytes<2||maxHeaderBytes>16*1024*1024)throw Error('invalid SafeTensors manifest input');
 const prefix=Buffer.from(await readRange({start:0,end:7,source}));
 if(prefix.length!==8)throw Error('truncated SafeTensors length');
 const headerLength=prefix.readBigUInt64LE();
 if(headerLength>BigInt(maxHeaderBytes)||headerLength>BigInt(Number.MAX_SAFE_INTEGER)||8n+headerLength>=BigInt(source.bytes))throw Error('SafeTensors header exceeds budget or source');
 const headerBytes=Buffer.from(await readRange({start:8,end:7+Number(headerLength),source}));
 if(headerBytes.length!==Number(headerLength))throw Error('truncated SafeTensors header');
 let header;try{header=JSON.parse(headerBytes.toString('utf8'));}catch{throw Error('invalid SafeTensors header JSON');}
 if(!header||typeof header!=='object'||Array.isArray(header))throw Error('invalid SafeTensors header');
 const dataStart=8+Number(headerLength),tensors=[];
 for(const [name,item] of Object.entries(header)){
  if(name==='__metadata__')continue;
  const digest=tensorSha256[name],deps=dependencies[name]??[];
  if(!name||!item||typeof item!=='object'||!DTYPE[item.dtype]||!Array.isArray(item.shape)||!item.shape.length||item.shape.some(x=>!Number.isSafeInteger(x)||x<1)||!Array.isArray(item.data_offsets)||item.data_offsets.length!==2||item.data_offsets.some(x=>!Number.isSafeInteger(x)||x<0)||item.data_offsets[1]<=item.data_offsets[0]||item.shape.reduce((n,x)=>n*x,DTYPE[item.dtype])!==item.data_offsets[1]-item.data_offsets[0]||!HASH.test(digest??'')||!Array.isArray(deps)||deps.some(x=>typeof x!=='string'))throw Error('invalid or unpinned SafeTensors tensor');
  tensors.push({name,shape:item.shape,dtype:item.dtype,offset:dataStart+item.data_offsets[0],length:item.data_offsets[1]-item.data_offsets[0],sha256:digest,dependencies:deps});
 }
 tensors.sort((a,b)=>a.offset-b.offset);
 if(!tensors.length||tensors.length>10000||Object.keys(tensorSha256).length!==tensors.length)throw Error('SafeTensors tensor pin set mismatch');
 let at=dataStart;for(const tensor of tensors){if(tensor.offset!==at)throw Error('non-contiguous or overlapping SafeTensors data');at=tensor.offset+tensor.length;}
 if(at!==source.bytes)throw Error('SafeTensors source length mismatch');
 const manifestBytes=Buffer.from(JSON.stringify({schema:'kingmaker.tensor-ranges/1',source,tensors}));
 return {manifestBytes,manifestSha256:sha(manifestBytes),headerBytesRead:8+headerBytes.length,dataStart};
}
