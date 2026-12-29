// Exact local website grant only; never sends work to the generic agent inbox.
import { createPublicKey, verify } from 'node:crypto';
import { join } from 'node:path';
import { findInbox } from './job-inbox.mjs';
import { receiptBytes, approvalBytes } from './governed-hermes-issuer.mjs';
import { readStudioRoleFile, studioPrivatePath } from './studio-website-lifecycle.mjs';
import { sha } from './reviewed-mint.mjs';

export function privateWebsiteText(binding) {
  if (!/^[a-f0-9]{64}$/.test(binding?.skillDigest ?? '') ||
      typeof binding.skillMarkdown!=='string'||sha(binding.skillMarkdown)!==binding.skillDigest)
    throw Error('PRIVATE_WEBSITE_SKILL_DIGEST_MISMATCH');
  const text = 'Design a synthetic local website draft, following this exact approved private motion skill. '+
    'No tools, publishing, network assets, or external actions. Skill SHA-256: '+binding.skillDigest+'\n\n'+binding.skillMarkdown.trim();
  if(text.length>4000) throw Error('PRIVATE_WEBSITE_SCOPE_LIMIT');
  return text;
}

export async function dispatchPrivateWebsite(state,binding,approval,{openBotUiSession}={}) {
  if(openBotUiSession!==undefined&&(typeof openBotUiSession!=='string'||!/^[A-Za-z0-9_:-]{8,96}$/.test(openBotUiSession)))
    throw Error('OPENBOT_UI_SESSION_INVALID');
  const roles=join(state,'studio-website');
  studioPrivatePath(roles,s=>s.isDirectory());
  const cfg=JSON.parse(readStudioRoleFile(join(roles,'authority.json')));
  if(cfg.scope!=='website-draft-only'||cfg.tenantId!==binding.tenant)throw Error('PRIVATE_WEBSITE_TENANT_MISMATCH');
  const observer=createPublicKey(cfg.observerPublicKey), owner=createPublicKey(cfg.approvalPublicKey);
  if(observer.asymmetricKeyType!=='ed25519'||owner.asymmetricKeyType!=='ed25519'||
     observer.export({type:'spki',format:'der'}).equals(owner.export({type:'spki',format:'der'})))
    throw Error('PRIVATE_WEBSITE_TRUST_ROLES_REQUIRED');
  const text=privateWebsiteText(binding);
  if(!approval||approval.instanceId!==cfg.instanceId||approval.tenantId!==cfg.tenantId||
    approval.orderId!==binding.job||approval.textSha256!==sha(text)||
    !Number.isSafeInteger(approval.expiresAt)||approval.expiresAt<=Date.now()||
    !/^[A-Za-z0-9_-]{86}$/.test(approval.signature??'')||
    !verify(null,approvalBytes(approval),owner,Buffer.from(approval.signature,'base64url')))
    throw Error('PRIVATE_WEBSITE_EXACT_DISPATCH_APPROVAL_REQUIRED');
  for(const item of ['job-inbox.json','bar-link.key']) studioPrivatePath(join(state,item),s=>s.isFile());
  const inbox=findInbox(state);
  if(!inbox)throw Error('PRIVATE_WEBSITE_LIVE_INBOX_REQUIRED');
  const res=await fetch(inbox.url+'/jobs/website-draft',{ method:'POST', redirect:'error',
    signal:AbortSignal.timeout(Math.min(90000,approval.expiresAt-Date.now())),
    headers:{authorization:'Bearer '+inbox.key,'content-type':'application/json'},
    body:JSON.stringify({scope:'website-draft-only',text,approval,...(openBotUiSession!==undefined?{openBotUiSession}:{})}) });
  if(!res.ok)throw Error('PRIVATE_WEBSITE_DISPATCH_DENIED');
  const {result}=await res.json();
  const r=result?.evidence;
  const jobId='kmh_'+sha(JSON.stringify([cfg.instanceId,cfg.tenantId,binding.job])).slice(0,40);
  if(result?.state!=='done'||r?.kind!=='observed-hermes'||r.reviewRequired!==true||
    r.jobId!==jobId||r.instanceId!==cfg.instanceId||r.tenantId!==cfg.tenantId||r.orderId!==binding.job||
    r.textSha256!==sha(text)||r.attempt!==1||r.transportCalls!==1||!(/^[a-f0-9]{64}$/.test(r.outputSha256??''))||
    !/^[A-Za-z0-9_-]{86}$/.test(r.observerSignature??'')||
    !verify(null,receiptBytes(r),observer,Buffer.from(r.observerSignature,'base64url')))
    throw Error('PRIVATE_WEBSITE_SIGNED_NATIVE_RECEIPT_REQUIRED');
  return Object.freeze({outputSha:r.outputSha256,nativeJob:jobId,reviewRequired:true});
}
