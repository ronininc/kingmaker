import { createHash } from 'node:crypto';
import { verify } from 'node:crypto';
import { createServer, request } from 'node:http';
import { chmodSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { receiptBytes } from './governed-hermes-issuer.mjs';

const id = x => /^[a-zA-Z0-9_-]{8,80}$/.test(x ?? '');
const hex = x => /^[a-f0-9]{64}$/.test(x ?? '');
const hash = x => createHash('sha256').update(x).digest('hex');
const cap = 256 * 1024;
const pub = k => k?.type === 'public' && k.asymmetricKeyType === 'ed25519';
const keyId = k => hash(k.export({type:'spki',format:'der'}));
const verifySig = (key, input, signature) =>
  typeof signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(signature) &&
  verify(null, input, key, Buffer.from(signature,'base64url'));
const bytes = d => Buffer.from(JSON.stringify(d));
const secure = (p, predicate) => {
  const st = lstatSync(p);
  if (st.uid !== process.getuid() || (st.mode & 0o077) || !predicate(st))
    throw Error('OBSERVER_PRIVATE_SOCKET_REQUIRED');
};
function consume(stream, max) {
  return new Promise((resolve,reject) => {
    let size=0; const chunks=[];
    stream.on('data',chunk=>{
      size += chunk.length;
      if (size > max) { stream.destroy(); reject(Error('OBSERVER_BODY_LIMIT')); return; }
      chunks.push(chunk);
    });
    stream.on('end',() => { try {resolve(JSON.parse(Buffer.concat(chunks)));} catch(e){reject(e);} });
    stream.on('error',reject);
    stream.on('aborted',() => reject(Error('OBSERVER_PEER_ABORTED')));
  });
}
function exchange(directory,name,path,payload,signal) {
  secure(directory,s=>s.isDirectory());
  const socketPath=join(directory,name); secure(socketPath,s=>s.isSocket());
  return new Promise((resolve,reject) => {
    const body=bytes(payload);
    if (body.length > cap) { reject(Error('OBSERVER_REQUEST_LIMIT')); return; }
    const req=request({socketPath,path,method:'POST',signal,agent:false,
      headers:{'content-type':'application/json','content-length':body.length}},res=>{
      if (res.statusCode!==200) {res.destroy(); reject(Error('OBSERVER_PEER_REFUSED')); return;}
      consume(res,16384).then(resolve,reject);
    });
    req.on('error',reject); req.end(body);
  });
}

// The renderer is a separate owner-selected process that renders inert static
// HTML in isolation, never runs draft scripts, and signs actual capture facts.
export const renderedWebsiteEvidenceBytes = e => bytes([
  'kingmaker-rendered-website/1',e.instanceId,e.tenantId,e.orderId,e.jobId,e.outputSha256,
  e.previewSha256,e.captureSha256,e.width,e.height,e.visibleTextSha256,e.networkRequests,e.scriptExecutions,e.observedAt,
]);

// This server owns no signing key. Only the distinct signer process signs the
// existing Hermes receipt after receiving exact independently signed render
// evidence. The signer must itself enforce that evidence and one-shot policy.
export function createStudioWebsiteObserver({directory,tenantId,instanceId,rendererPublicKey,observerPublicKey,approvalPublicKey}) {
  if (![tenantId,instanceId].every(id) || ![rendererPublicKey,observerPublicKey,approvalPublicKey].every(pub) ||
      new Set([rendererPublicKey,observerPublicKey,approvalPublicKey].map(keyId)).size !== 3)
    throw Error('OBSERVER_DISTINCT_TRUST_ROOTS_REQUIRED');
  let busy=false;
  const server=createServer(async (req,res)=>{
    const send=(status,body)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
    if (req.url!=='/v1/observe-hermes-website'||req.method!=='POST'||req.headers.origin) {send(404,{error:'NOT_FOUND'});return;}
    if (busy){send(409,{error:'OBSERVER_BUSY'});return;}
    busy=true;
    try {
      const p=await consume(req,cap); const row=p?.result?.native?.results?.[0];
      const draft=JSON.parse(row?.summary).value;
      if (p?.tenantId!==tenantId||p.instanceId!==instanceId||!id(p.orderId)||!hex(p.textSha256)||
          p.jobId!=='kmh_'+hash(JSON.stringify([instanceId,tenantId,p.orderId])).slice(0,40)||
          p.attempt!==1||p.result.id!==p.jobId||p.result.requestHash!==p.textSha256||
          p.result.model!=='qwen3:4b'||p.result.native.results.length!==1||
          row.task_index!==0||row.model!==p.result.model||row.status!=='completed'||row.exit_reason!=='completed'||
          row.api_calls!==1||row.truncated!==false||!Array.isArray(row.tool_trace)||row.tool_trace.length!==0||
          typeof draft!=='string'||!draft.trim()||Buffer.byteLength(draft)>12000||hash(draft)!==p.result.outputSha256)
        throw Error('OBSERVER_REJECTED_DRAFT');
      const receipt={instanceId,tenantId,orderId:p.orderId,jobId:p.jobId,textSha256:p.textSha256,
        attempt:1,transportCalls:1,outputSha256:p.result.outputSha256};
      const e=await exchange(directory,'renderer.sock','/v1/render-website-draft',{receipt,draft},AbortSignal.timeout(6000));
      if (!e||!['instanceId','tenantId','orderId','jobId','outputSha256'].every(k=>e[k]===receipt[k])||
          ![e.previewSha256,e.captureSha256,e.visibleTextSha256].every(hex)||
          ![e.width,e.height].every(n=>Number.isInteger(n)&&n>=128&&n<=4096)||
          e.networkRequests!==0||e.scriptExecutions!==0||!Number.isSafeInteger(e.observedAt)||
          e.observedAt>Date.now()||Date.now()-e.observedAt>60000||
          !verifySig(rendererPublicKey,renderedWebsiteEvidenceBytes(e),e.signature))
        throw Error('OBSERVER_RENDER_EVIDENCE_NOT_AUTHENTIC');
      const response=await exchange(directory,'signer.sock','/v1/sign-hermes-website-receipt',
        {receipt,renderEvidence:e},AbortSignal.timeout(3000));
      if (!verifySig(observerPublicKey,receiptBytes(receipt),response?.signature))
        throw Error('OBSERVER_SIGNER_RECEIPT_MISMATCH');
      send(200,{...receipt,signature:response.signature});
    } catch {if (!res.destroyed&&!res.headersSent) send(403,{error:'OBSERVER_EVIDENCE_UNAVAILABLE'});}
    finally { busy=false; }
  });
  server.requestTimeout=5000;
  server.headersTimeout=3000;
  server.maxConnections=2;
  return {
    async start() {
      secure(directory,s=>s.isDirectory());
      for (const name of ['renderer.sock','signer.sock']) secure(join(directory,name),s=>s.isSocket());
      const socketPath=join(directory,'observer.sock');
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
      chmodSync(socketPath,0o600);
    },
    stop() { return new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve())); },
  };
}
