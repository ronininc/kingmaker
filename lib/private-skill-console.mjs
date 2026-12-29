// Local owner console only; not registered as a model tool or public endpoint.
import {skillMarkdown} from './skill-create.mjs';
import {sha,reviewApprovedDraft} from './reviewed-mint.mjs';
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {createPublicKey,verify} from 'node:crypto';
import {join,resolve} from 'node:path';
import {studioPrivatePath,readStudioRoleFile} from './studio-website-lifecycle.mjs';
import {dispatchPrivateWebsite,privateWebsiteText} from './native-private-website-dispatch.mjs';
const fields=['phase','tenant','job','originJob','sourceJob','sourceSha','digest','name','issued','expires','nonce'];
export const ownerBytes=e=>Buffer.from(JSON.stringify(['ronin-private-twin-owner-v1', ...fields.map(k=>e[k])]));
const digestRE=/^[a-f0-9]{64}$/;
const idRE=/^[A-Za-z0-9_.:-]{3,120}$/;
function file(p){return Buffer.from(readStudioRoleFile(p));}
function directory(p) {
 try{mkdirSync(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 studioPrivatePath(p,s=>s.isDirectory());
 if(realpathSync(p)!==p)throw Error('private console directory redirected');
 return p;
}
export function privateSkillConsole(state){
 const root=realpathSync(state), now=Date.now;
 if(root!==resolve(state)||!lstatSync(root).isDirectory())throw Error('private console root invalid');
 const roles=join(root,'studio-website');
 studioPrivatePath(roles,s=>s.isDirectory());
 const cfg=JSON.parse(readStudioRoleFile(join(roles,'authority.json')));
 const dir=join(root,'private-skill-console');
 studioPrivatePath(dir,s=>s.isDirectory());
 const policy=JSON.parse(readStudioRoleFile(join(dir,'authority.json')));
 const tenant=cfg.tenantId;
 if(cfg.scope!=='website-draft-only'||policy.enabled!==true||policy.tenant!==tenant||
    ![tenant,policy.owner,policy.job,policy.sourceJob,policy.writer,policy.reviewer].every(x=>typeof x==='string'&&idRE.test(x))||
    new Set([policy.owner,policy.writer,policy.reviewer]).size!==3)throw Error('private console authority required');
 const ownerKey=createPublicKey(cfg.approvalPublicKey);
 const reviewerKey=createPublicKey(policy.reviewerPublicKey);
 const others=[cfg.observerPublicKey,cfg.rendererPublicKey,cfg.nativeProviderObserverPublicKey].map(s=>createPublicKey(s));
 const keys=[ownerKey,reviewerKey,...others];
 if(keys.some(k=>k.asymmetricKeyType!=='ed25519')||
    new Set(keys.map(k=>sha(k.export({type:'spki',format:'der'})))).size!==keys.length)
   throw Error('private console requires distinct review authority');
 const source=file(join(dir,'source.md')), report=file(join(dir,'independent-review.json'));
 if(sha(source)!==policy.expectedSourceSha||sha(report)!==policy.expectedReviewSha)
    throw Error('private console source or review changed');
 const review={privateTwin:true,tenant,owner:policy.owner,job:policy.job,sourceJob:policy.sourceJob,
   writer:policy.writer,reviewer:policy.reviewer,source,expectedSourceSha:policy.expectedSourceSha,
   expectedReviewSha:policy.expectedReviewSha,reviewerKey,now};
 const claims=directory(join(dir,'owner-claims'));
 const skills=directory(join(dir,'skills'));
 const authorize=(grant,signature,phase)=>{
  if(!grant||Object.keys(grant).sort().join(',')!==[...fields].sort().join(',')||grant.phase!==phase||grant.tenant!==tenant||
    !fields.filter(k=>!['issued','expires'].includes(k)).every(k=>typeof grant[k]==='string'&&idRE.test(grant[k]))||
    !digestRE.test(grant.sourceSha)||!digestRE.test(grant.digest)||!/^[a-z0-9][a-z0-9-]{2,47}$/.test(grant.name)||
    !Number.isSafeInteger(grant.issued)||!Number.isSafeInteger(grant.expires)||grant.issued>now()||
    grant.expires<=now()||grant.expires-grant.issued>300000||
    typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature)||!verify(null,ownerBytes(grant),ownerKey,Buffer.from(signature,'base64')))
    throw Error('owner grant denied');
 };
 function reserve(grant){
   const id=sha(JSON.stringify([grant.tenant,grant.phase,grant.job]));
   try{writeFileSync(join(claims,id+'.json'),JSON.stringify({grantHash:sha(ownerBytes(grant)),job:grant.job,phase:grant.phase}),{flag:'wx',mode:0o600});}
   catch(e){if(e.code==='EEXIST')throw Error('workflow replay denied');throw e;}
 }
 return Object.freeze({
  mint(grant,signature,envelope){
   authorize(grant,signature,'mint');
   if(grant.originJob!==grant.job||grant.job!==review.job||grant.tenant!==review.tenant||
    grant.sourceJob!==review.sourceJob||grant.sourceSha!==review.expectedSourceSha||grant.name!==envelope?.draft?.slug||
    grant.digest!==envelope?.receipt?.draftSha)throw Error('mint binding mismatch');
   const accepted=reviewApprovedDraft(envelope,review);
   reserve(grant);
   const skillDir=join(skills,accepted.name);
   mkdirSync(skillDir,{mode:0o700});
   const markdown=skillMarkdown(accepted);
   writeFileSync(join(skillDir,'SKILL.md'),markdown,{flag:'wx',mode:0o600});
   writeFileSync(join(skillDir,'PRIVATE-REVIEW.json'),JSON.stringify({scope:'isolated-private',exportable:false,...accepted.provenance})+'\n',
    {flag:'wx',mode:0o600});
   const skillDigest=sha(markdown);
   return Object.freeze({tenant,job:grant.job,sourceJob:grant.sourceJob,sourceSha:grant.sourceSha,name:grant.name,skillDigest,event:'native-private-mint'});
  },
  async invoke(grant,signature,approval,{prepare=false,openBotUiSession}={}){
   if (typeof prepare!=='boolean') throw Error('invalid private console mode');
   if(openBotUiSession!==undefined&&(typeof openBotUiSession!=='string'||!/^[A-Za-z0-9_:-]{8,96}$/.test(openBotUiSession)))
    throw Error('OPENBOT_UI_SESSION_INVALID');
   authorize(grant,signature,'invoke');
   if(grant.job===grant.originJob||grant.originJob!==review.job||
    grant.sourceJob!==review.sourceJob||grant.sourceSha!==review.expectedSourceSha)throw Error('fresh website job required');
   const dir=join(skills,grant.name);
   studioPrivatePath(dir,s=>s.isDirectory());
   if(realpathSync(dir)!==dir)throw Error('skill path redirected');
   const markdown=file(join(dir,'SKILL.md'),32768);
   if(sha(markdown)!==grant.digest)throw Error('skill digest changed');
   const note=JSON.parse(file(join(dir,'PRIVATE-REVIEW.json'),8192));
   if(note.exportable!==false||note.scope!=='isolated-private'||note.tenant!==tenant||note.job!==grant.originJob||
     note.sourceJob!==grant.sourceJob||note.sourceSha!==grant.sourceSha||note.reviewer!==review.reviewer||
     note.reviewSha!==review.expectedReviewSha||note.writer!==review.writer)throw Error('skill provenance mismatch');
   const binding=Object.freeze({tenant,job:grant.job,originJob:grant.originJob,sourceJob:grant.sourceJob,
      sourceSha:grant.sourceSha,skillDigest:grant.digest,skillMarkdown:markdown.toString('utf8')});
   if(prepare)return Object.freeze({instanceId:cfg.instanceId,tenantId:tenant,orderId:grant.job,
     textSha256:sha(privateWebsiteText(binding)),expiresAt:grant.expires});
   if(approval?.expiresAt>grant.expires)throw Error('dispatch approval outlives console grant');
   reserve(grant);
   const result=await dispatchPrivateWebsite(root,binding,approval,
     openBotUiSession!==undefined?{openBotUiSession}:{});
   if(!result||!digestRE.test(result.outputSha))throw Error('missing website result digest');
   return Object.freeze({tenant,job:grant.job,originJob:grant.originJob,sourceJob:grant.sourceJob,sourceSha:grant.sourceSha,
      skillDigest:grant.digest,outputSha:result.outputSha,nativeJob:result.nativeJob,reviewRequired:true,event:'private-headless-invocation'});
  },
 });
}
