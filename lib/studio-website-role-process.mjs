import { createPrivateKey, createPublicKey, createHash, sign } from 'node:crypto';
import { mkdir, readFile, open, link, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStudioRoleFile, studioPrivatePath } from './studio-website-lifecycle.mjs';
import { createStudioWebsiteObserver } from './studio-website-observer.mjs';
import { createStudioWebsiteRenderer } from './studio-website-renderer.mjs';

const [, , role, directory]=process.argv;
const hash=x=>createHash('sha256').update(x).digest('hex');
const sha=x=>/^[a-f0-9]{64}$/.test(x??'');
let server, closing=false, started=false;
async function stop(){
  if(closing)return;
  closing=true;
  if(started)await server.stop().catch(()=>{});
  process.exit(0);
}
process.once('disconnect',()=>{void stop();});
process.once('SIGTERM',()=>{void stop();});
process.on('message',message=>{if(message==='stop')void stop();});
try {
  if(!process.send||!directory||!['observer','renderer'].includes(role))throw Error('ROLE_BOOTSTRAP_REQUIRED');
  studioPrivatePath(directory,s=>s.isDirectory());
  const cfg=JSON.parse(readStudioRoleFile(join(directory,'authority.json')));
  if(cfg.managedWebsiteRoles!==true||cfg.scope!=='website-draft-only')throw Error('ROLE_NOT_ENABLED');
  const rendererPublicKey=createPublicKey(cfg.rendererPublicKey);
  const observerPublicKey=createPublicKey(cfg.observerPublicKey);
  const approvalPublicKey=createPublicKey(cfg.approvalPublicKey);
  const pins=[rendererPublicKey,observerPublicKey,approvalPublicKey].map(key=>hash(key.export({type:'spki',format:'der'})));
  if([rendererPublicKey,observerPublicKey,approvalPublicKey].some(key=>key.asymmetricKeyType!=='ed25519')||
     new Set(pins).size!==3)throw Error('DISTINCT_ROLE_KEYS_REQUIRED');
  if(role==='observer'){
    server=createStudioWebsiteObserver({directory,tenantId:cfg.tenantId,instanceId:cfg.instanceId,
      rendererPublicKey,observerPublicKey,approvalPublicKey});
  } else {
    const privateKey=createPrivateKey(readStudioRoleFile(join(directory,'renderer-signing-key.pem')));
    if(privateKey.asymmetricKeyType!=='ed25519'||
      !createPublicKey(privateKey).export({type:'spki',format:'der'}).equals(rendererPublicKey.export({type:'spki',format:'der'})))
      throw Error('RENDERER_KEY_MISMATCH');
    const helper=fileURLToPath(new URL('../../../MacOS/KingmakerWebsiteCapture',import.meta.url));
    const artifacts=join(directory,'private-previews');
    await mkdir(artifacts,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    studioPrivatePath(artifacts,s=>s.isDirectory());
    async function retain(digest,ext,data){
      if(!sha(digest)||hash(data)!==digest)throw Error('PREVIEW_DIGEST_MISMATCH');
      const path=join(artifacts,digest+ext);
      // Publish complete bytes atomically and never replace an existing artifact.
      const pending=join(artifacts,'.'+digest+ext+'.'+process.pid+'.pending');
      const fd=await open(pending,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      try {
        try {await fd.writeFile(data);} finally {await fd.close();}
        try {await link(pending,path);} catch(e) {
          if(e.code!=='EEXIST')throw e;
          studioPrivatePath(path,s=>s.isFile());
          const existing=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
          try {if((await existing.stat()).size!==Buffer.byteLength(data)||hash(await existing.readFile())!==digest)
            throw Error('PREVIEW_ALREADY_EXISTS_WITH_DIFFERENT_CONTENT');} finally {await existing.close();}
        }
      } finally {await unlink(pending).catch(()=>{});}
    }
    server=createStudioWebsiteRenderer({directory,helper,helperSha256:cfg.captureHelperSha256,rendererPublicKey,
      signCapture:body=>sign(null,body,privateKey).toString('base64url'),
      async storeCapture({facts,html,png}){
        await retain(facts.previewSha256,'.html',html);
        await retain(facts.captureSha256,'.png',png);
      }});
  }
  if(!sha(cfg.captureHelperSha256))throw Error('STUDIO_CAPTURE_PIN_REQUIRED');
  if(role==='renderer'){
    const helper=fileURLToPath(new URL('../../../MacOS/KingmakerWebsiteCapture',import.meta.url));
    if(hash(await readFile(helper))!==cfg.captureHelperSha256)throw Error('STUDIO_CAPTURE_PIN_MISMATCH');
  }
  await server.start();started=true;
  process.send('ready');
} catch {
  process.send?.('failed',()=>{void stop();});
  if(!process.connected)void stop();
}
