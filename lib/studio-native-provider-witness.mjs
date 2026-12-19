// Separately owner-started role. Owns the real HTTP exchange with the already-running Ollama.
import { createHash, createPublicKey, createPrivateKey, sign, verify } from 'node:crypto';
import { chmodSync, constants, mkdirSync, openSync, closeSync, fsyncSync, writeFileSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { approvalBytes } from './governed-hermes-issuer.mjs';
import { studioPrivatePath, readStudioRoleFile } from './studio-website-lifecycle.mjs';
import { providerNativeBytes } from './studio-native-provider-receipt.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
const model = 'qwen3:4b';
const dir = process.argv[2];
if (!dir) throw Error('PRIVATE_STUDIO_STATE_DIRECTORY_REQUIRED');
studioPrivatePath(dir, s => s.isDirectory());
const cfg = JSON.parse(readStudioRoleFile(join(dir, 'authority.json')));
if (cfg.scope !== 'website-draft-only' || cfg.managedWebsiteRoles !== true || !id(cfg.instanceId) || !id(cfg.tenantId))
  throw Error('STUDIO_PROVIDER_ROLE_NOT_ENABLED');
const [approvalKey, observerKey, rendererKey, providerKey] =
  ['approvalPublicKey','observerPublicKey','rendererPublicKey','nativeProviderObserverPublicKey'].map(k=>createPublicKey(cfg[k]));
const privateKey = createPrivateKey(readStudioRoleFile(join(dir,'native-provider-signing-key.pem')));
const pub = key => key.export({ type:'spki', format:'der' });
if ([approvalKey, observerKey, rendererKey, providerKey, privateKey].some(k=>k.asymmetricKeyType!=='ed25519') ||
    new Set([approvalKey, observerKey, rendererKey, providerKey].map(k=>hash(pub(k)))).size !== 4 ||
    !pub(providerKey).equals(pub(createPublicKey(privateKey)))) throw Error('STUDIO_PROVIDER_DISTINCT_KEY_REQUIRED');
const dest = join(dir,'native-provider-evidence');
try { mkdirSync(dest,{mode:0o700}); } catch (err) { if(err.code!=='EEXIST') throw err; }
studioPrivatePath(dest,s=>s.isDirectory());

function lease(jobId, now) {
  const p=join(dir,'jobs.sqlite'); studioPrivatePath(p,s=>s.isFile());
  const db=new DatabaseSync(p,{readOnly:true});
  let row;
  try {
    row=db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId);
  } finally { db.close(); }
  if(!row||row.state!=='running'||row.lease_owner!=='kingmaker-native'||row.lease_until<=now||
    row.adapter!==jobId||row.idempotency_key!==jobId||row.attempts!==1||row.max_attempts!==1||
    !Number.isSafeInteger(row.acknowledged_at)||row.acknowledged_at>now||
    typeof row.lease_token!=='string'||typeof row.text!=='string'||row.text.length>4000||hash(row.text)!==row.text_sha256)
    throw Error('PROVIDER_ACTIVE_LEASE_REQUIRED');
  return row;
}
async function readBounded(stream, limit) {
  const chunks=[]; let size=0;
  for await(const chunk of stream) {
    const b=Buffer.from(chunk); size+=b.length;
    if(size>limit)throw Error('PROVIDER_BODY_LIMIT');
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
// https://docs.ollama.com/faq (native promptless unload; no second inference).
async function residentModels() {
  const response = await fetch('http://127.0.0.1:11434/api/ps', {
    redirect:'error', signal:AbortSignal.timeout(1200),
  });
  if (!response.ok || !response.body) throw Error('PROVIDER_RESIDENCY_UNKNOWN');
  const { models } = JSON.parse(await readBounded(response.body, 65536));
  if (!Array.isArray(models)) throw Error('PROVIDER_RESIDENCY_UNKNOWN');
  return models;
}
async function unloadCompletedModel() {
  const models = await residentModels();
  if (!models.length) return;
  if (models.length !== 1 || models[0]?.name !== model || models[0]?.model !== model)
    throw Error('PROVIDER_RESIDENCY_CHANGED');
  const response = await fetch('http://127.0.0.1:11434/api/generate', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(2000),
    headers:{'content-type':'application/json'},
    body:JSON.stringify({model, keep_alive:0, stream:false}),
  });
  if (!response.ok || !response.body) throw Error('PROVIDER_UNLOAD_FAILED');
  const ack = JSON.parse(await readBounded(response.body, 8192));
  if (ack.model !== model || ack.done !== true || ack.done_reason !== 'unload')
    throw Error('PROVIDER_UNLOAD_FAILED');
  const deadline = Date.now() + 1800;
  while (true) {
    const current = await residentModels();
    if (!current.length) return;
    if (current.length !== 1 || current[0]?.model !== model || Date.now() >= deadline)
      throw Error('PROVIDER_UNLOAD_UNVERIFIED');
    await delay(100);
  }
}
async function infer(req, signal) {
  const startedAt=Date.now();
  const jobId=req.headers['x-studio-job'], orderId=req.headers['x-studio-order'];
  if(!id(orderId)||jobId!=='kmh_'+hash(JSON.stringify([cfg.instanceId,cfg.tenantId,orderId])).slice(0,40))
    throw Error('PROVIDER_JOB_SCOPE_MISMATCH');
  const approved=JSON.parse(req.headers['x-studio-approval']??'null');
  const row=lease(jobId,startedAt);
  if(!approved||approved.instanceId!==cfg.instanceId||approved.tenantId!==cfg.tenantId||
    approved.orderId!==orderId||approved.textSha256!==row.text_sha256||!Number.isSafeInteger(approved.expiresAt)||
    approved.expiresAt<=startedAt||!(/^[A-Za-z0-9_-]{86}$/.test(approved.signature??''))||
    !verify(null,approvalBytes(approved),approvalKey,Buffer.from(approved.signature,'base64url')))
    throw Error('PROVIDER_SIGNED_APPROVAL_REQUIRED');
  const payload=JSON.parse(await readBounded(req,96*1024));
  if(payload.model!==model||payload.stream===true||(payload.tools!=null&&(!Array.isArray(payload.tools)||payload.tools.length))||
    payload.functions!=null||!Array.isArray(payload.messages)||payload.messages.length>4||
    payload.messages.some(m=>!['system','developer','user'].includes(m.role)||typeof m.content!=='string')||
    payload.messages.filter(m=>m.role==='user').length!==1||
    !payload.messages.find(m=>m.role==='user').content.includes(row.text))
    throw Error('PROVIDER_ONLY_APPROVED_DRAFT_REQUEST');
  // Persist a single reservation before inference, whether or not it completes.
  const marker=openSync(join(dest,jobId+'.started'),constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
  try { writeFileSync(marker,hash(row.lease_token)); fsyncSync(marker); } finally { closeSync(marker); }
  if ((await residentModels()).length) throw Error('PROVIDER_RESIDENCY_CHANGED');
  const latest=lease(jobId,Date.now());
  if (latest.lease_token!==row.lease_token||approved.expiresAt<=Date.now()) throw Error('PROVIDER_LEASE_CHANGED');
  const remaining=Math.min(27000,latest.lease_until-Date.now(),approved.expiresAt-Date.now());
  if(remaining<1)throw Error('PROVIDER_LEASE_EXPIRED');
  const response=await fetch('http://127.0.0.1:11434/v1/chat/completions',{
    method:'POST', redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(remaining)]),
    headers:{'content-type':'application/json','accept':'application/json'},
    body:JSON.stringify({model,stream:false,think:false,reasoning_effort:'none',max_tokens:2048,n:1,
      response_format:{type:'json_object'},messages:[
      {role:'system',content:'Draft a benign website. Return one JSON object: {"value":"draft website HTML"}. No scripting, links to external assets, credentials, tools, actions, or publishing.'},
      {role:'user',content:row.text}]})
  });
  if(!response.ok||!response.body||!response.headers.get('content-type')?.startsWith('application/json'))
    throw Error('PROVIDER_NO_NATIVE_COMPLETION');
  const bytes=await readBounded(response.body,256*1024);
  const output=JSON.parse(bytes), completedAt=Date.now();
  const choice=output.choices?.[0], message=choice?.message;
  if(output.model!==model||output.choices?.length!==1||choice.finish_reason!=='stop'||message?.role!=='assistant'||
    (message.tool_calls!=null&&(!Array.isArray(message.tool_calls)||message.tool_calls.length))||message.function_call!=null||
    typeof message.content!=='string'||!Number.isSafeInteger(output.usage?.completion_tokens)||output.usage.completion_tokens<1)
    throw Error('PROVIDER_NO_NATIVE_COMPLETION');
  // Keep the managed slot until a completed request's model is no longer resident.
  await unloadCompletedModel();
  const settledAt = Date.now();
  const draft=JSON.parse(message.content);
  if(!draft||Object.keys(draft).join(',')!=='value'||typeof draft.value!=='string'||!draft.value||draft.value.length>12000||
     lease(jobId,settledAt).lease_token!==row.lease_token||approved.expiresAt<=settledAt)
    throw Error('PROVIDER_DRAFT_OR_LEASE_CHANGED');
  const evidence={instanceId:cfg.instanceId,tenantId:cfg.tenantId,orderId,jobId,textSha256:row.text_sha256,
    leaseTokenSha256:hash(row.lease_token),attempt:1,provider:'loopback-ollama-11434',model,
    responseSha256:hash(bytes),outputSha256:hash(draft.value),requestsObserved:1,done:true,startedAt,completedAt};
  evidence.signature=sign(null,providerNativeBytes(evidence),privateKey).toString('base64url');
  const temp=join(dest,jobId+'.pending');
  const fd=openSync(temp,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
  try { writeFileSync(fd,JSON.stringify(evidence)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp,join(dest,jobId+'.json'));
  return bytes;
}
const server=createServer(async(req,res)=>{
  const reply=(code,bytes)=>{if(!res.destroyed&&!res.headersSent){res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(bytes);}};
  if(req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.origin){
    reply(404,'{"error":"NOT_FOUND"}');return;
  }
  const controller=new AbortController();
  res.on('close',()=>controller.abort());
  try { reply(200,await infer(req,controller.signal)); }
  catch { reply(403,'{"error":"STUDIO_NATIVE_COMPLETION_NOT_OBSERVED"}'); }
});
server.requestTimeout=5000; server.headersTimeout=3000; server.maxConnections=1;
const socket=join(dir,'provider.sock');
process.umask(0o077);
server.listen(socket,()=>{chmodSync(socket,0o600);process.send?.('ready');});
const close=()=>server.close();
process.once('SIGTERM',close);
process.once('SIGINT',close);

process.on('message',m=>{if(m==='stop')server.close(()=>process.disconnect?.());});
process.once('disconnect',()=>server.close());
