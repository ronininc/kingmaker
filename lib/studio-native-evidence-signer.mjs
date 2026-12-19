// Owner-started separate role; does not infer, launch Kingmaker, or mint
// native evidence. A provider-side observer must attest real responses.
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { constants, chmodSync, mkdirSync, openSync, closeSync, writeSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import { readStudioRoleFile, studioPrivatePath } from './studio-website-lifecycle.mjs';
import { providerNativeBytes } from './studio-native-provider-receipt.mjs';
import { receiptBytes } from './governed-hermes-issuer.mjs';
import { renderedWebsiteEvidenceBytes } from './studio-website-observer.mjs';

const [, ,directory]=process.argv;
const hash=x=>createHash('sha256').update(x).digest('hex');
const sha=x=>/^[a-f0-9]{64}$/.test(x??'');
const matched=(a,b,fields)=>fields.every(k=>a?.[k]===b?.[k]);
function checked(key,bytes,sig){
 return typeof sig==='string'&&/^[A-Za-z0-9_-]{86}$/.test(sig)&&verify(null,bytes,key,Buffer.from(sig,'base64url'));
}
if (!directory)throw Error('PRIVATE_STUDIO_STATE_DIRECTORY_REQUIRED');
studioPrivatePath(directory,s=>s.isDirectory());
const cfg=JSON.parse(readStudioRoleFile(join(directory,'authority.json')));
if(cfg.scope!=='website-draft-only'||cfg.managedWebsiteRoles!==true)throw Error('STUDIO_SIGNER_NOT_ENABLED');
const providerKey=createPublicKey(cfg.nativeProviderObserverPublicKey);
const rendererKey=createPublicKey(cfg.rendererPublicKey);
const approvalKey=createPublicKey(cfg.approvalPublicKey);
const privateKey=createPrivateKey(readStudioRoleFile(join(directory,'observer-signing-key.pem')));
const observerKey=createPublicKey(cfg.observerPublicKey);
const keys=[providerKey,rendererKey,approvalKey,observerKey];
if(keys.some(k=>k.asymmetricKeyType!=='ed25519')||privateKey.asymmetricKeyType!=='ed25519'||
 new Set(keys.map(k=>hash(k.export({type:'spki',format:'der'})))).size!==4||
 !observerKey.export({type:'spki',format:'der'}).equals(createPublicKey(privateKey).export({type:'spki',format:'der'})))
 throw Error('STUDIO_SIGNER_DISTINCT_KEYS_REQUIRED');
const evidenceDirectory=join(directory,'native-provider-evidence');
const consumedDirectory=join(directory,'issued-website-receipts');
for (const path of [consumedDirectory,evidenceDirectory]) {
 try {mkdirSync(path,{mode:0o700});} catch(e){if(e.code!=='EEXIST')throw e;}
 studioPrivatePath(path,s=>s.isDirectory());
}
const fields=['instanceId','tenantId','orderId','jobId','outputSha256'];
// Provider-side process obtains and signs fields from the actual native
// response, not a request to the signer or a worker's JSON claim.
function issue(request) {
 const {receipt:r,renderEvidence:re}=request??{};
 const at=Date.now();
 if(!r||r.tenantId!==cfg.tenantId||r.instanceId!==cfg.instanceId||!sha(r.outputSha256)||!sha(r.textSha256)||
  !/^[a-zA-Z0-9_-]{8,80}$/.test(r.orderId??'')||
  r.jobId!=='kmh_'+hash(JSON.stringify([r.instanceId,r.tenantId,r.orderId])).slice(0,40)||
  r.attempt!==1||r.transportCalls!==1||!matched(r,re,fields)||
  !checked(rendererKey,renderedWebsiteEvidenceBytes(re),re.signature)||
  ![re.previewSha256,re.captureSha256,re.visibleTextSha256].every(sha)||
  !Number.isSafeInteger(re.observedAt)||re.observedAt>at||at-re.observedAt>60000||
  re.networkRequests!==0||re.scriptExecutions!==0||
  ![re.width,re.height].every(n=>Number.isSafeInteger(n)&&n>=128&&n<=4096))
  throw Error('STUDIO_SIGNER_SCOPE_REJECTED');

 const dbPath=join(directory,'jobs.sqlite');
 studioPrivatePath(dbPath,s=>s.isFile());
 const db=new DatabaseSync(dbPath,{readOnly:true});
 let claim;
 try {
  claim=db.prepare('SELECT text_sha256, state, attempts, max_attempts, lease_owner, lease_token, lease_until, acknowledged_at, adapter FROM jobs WHERE id=?').get(r.jobId);
 } finally {db.close();}
 if(!claim||claim.state!=='running'||claim.lease_until<=at||claim.lease_owner!=='kingmaker-native'||
  typeof claim.lease_token!=='string'||!Number.isSafeInteger(claim.acknowledged_at)||
  claim.adapter!==r.jobId||claim.attempts!==1||claim.max_attempts!==1||claim.text_sha256!==r.textSha256)
  throw Error('STUDIO_SIGNER_ACTIVE_LEASE_REQUIRED');
 // The input is absent until provisioned by the real independent provider witness.
 const e=JSON.parse(readStudioRoleFile(join(evidenceDirectory,r.jobId+'.json')));
 if(!matched(r,e,[...fields,'textSha256','attempt'])||e.leaseTokenSha256!==hash(claim.lease_token)||
  e.provider!=='loopback-ollama-11434'||e.model!=='qwen3:4b'||!sha(e.responseSha256)||
  e.requestsObserved!==1||e.done!==true||!Number.isSafeInteger(e.startedAt)||!Number.isSafeInteger(e.completedAt)||
  e.startedAt<claim.acknowledged_at||e.completedAt<e.startedAt||e.completedAt>re.observedAt||
  !checked(providerKey,providerNativeBytes(e),e.signature))
  throw Error('STUDIO_SIGNER_NATIVE_PROVIDER_EVIDENCE_REQUIRED');
 const locked=openSync(join(consumedDirectory,r.jobId+'.json'),
  constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try {
  // No resend even on crash; report the failed exact lease to its owner.
  writeSync(locked,JSON.stringify({jobId:r.jobId,outputSha256:r.outputSha256,
   nativeEvidenceSha256:hash(providerNativeBytes(e)),renderEvidenceSha256:hash(renderedWebsiteEvidenceBytes(re))}));
  fsyncSync(locked);
 } finally {closeSync(locked);}
 return {signature:sign(null,receiptBytes(r),privateKey).toString('base64url')};
}
const server=createServer(async(req,res)=>{
 const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
 if(req.method!=='POST'||req.url!=='/v1/sign-hermes-website-receipt'||req.headers.origin){send(404,{error:'NOT_FOUND'});return;}
 try {
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>20000)throw Error('SIGNER_BODY_LIMIT');chunks.push(chunk);}
  const result=issue(JSON.parse(Buffer.concat(chunks)));
  send(200,result);
 } catch {if(!res.destroyed&&!res.headersSent)send(403,{error:'INDEPENDENT_NATIVE_EVIDENCE_REQUIRED'});}
});
server.requestTimeout=5000;server.headersTimeout=3000;server.maxConnections=2;
const socket=join(directory,'signer.sock');
server.listen(socket,()=>{chmodSync(socket,0o600);process.send?.('ready');});
process.once('SIGTERM',()=>server.close());
process.once('SIGINT',()=>server.close());

process.on('message',m=>{if(m==='stop')server.close(()=>process.disconnect?.());});
process.once('disconnect',()=>server.close());
