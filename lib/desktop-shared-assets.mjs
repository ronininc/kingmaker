import {open, rename, unlink} from 'node:fs/promises';
import {constants as FS} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createSignedPluginLibraries,toLauncherAssetRows} from './signed-plugin-library.mjs';
import {createConnectedPluginCatalog} from './connected-plugin-catalog.mjs';

const LIBRARIES=['ronin-skill-library','kingmaker-brain-library'];
const POLICY=new URL('../catalog/verified-plugin-library-policy.json',import.meta.url);
const unavailable=()=>({status:'unavailable',assets:[]});
async function jsonFile(path, limit) {
 const file=await open(path,FS.O_RDONLY|FS.O_NOFOLLOW|FS.O_NONBLOCK);
 try {
  const st=await file.stat();
  if(!st.isFile()||st.size>limit) throw Error('invalid catalog file');
  const body=Buffer.alloc(limit+1);
  let offset=0;
  while(offset<body.length){
   const {bytesRead}=await file.read(body,offset,body.length-offset,null);
   if(bytesRead===0) break;
   offset+=bytesRead;
  }
  if(offset>limit) throw Error('catalog file exceeds limit');
  return JSON.parse(body.subarray(0,offset).toString('utf8'));
 } finally { await file.close(); }
}
function base64(s) {
 if(typeof s!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw Error('invalid base64');
 const b=Buffer.from(s,'base64');
 if(b.toString('base64')!==s) throw Error('non-canonical base64');
 return b;
}
async function updateMark(root,library,mark) {
 const file=join(root,library+'.checkpoint.json'),lock=file+'.lock';
 const guard=await open(lock,'wx',0o600);
 let temp=null;
 try {
  const previous=await jsonFile(file,1024).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(previous){
   if(!Number.isSafeInteger(previous.sequence)||previous.sequence<1||typeof previous.hash!=='string'||!/^[a-f0-9]{64}$/.test(previous.hash)||
      mark.sequence<previous.sequence||(mark.sequence===previous.sequence&&mark.hash!==previous.hash))
    throw Error('persisted plugin catalog rollback or equivocation');
   if(mark.sequence===previous.sequence)return;
  }
  const pending=file+'.'+randomUUID()+'.pending';
  const handle=await open(pending,'wx',0o600);
  temp=pending;
  try {await handle.writeFile(JSON.stringify(mark));await handle.sync();}
  finally {await handle.close();}
  await rename(temp,file);
  temp=null;
 } finally {
  if(temp) await unlink(temp).catch(()=>{});
  await guard.close();
  await unlink(lock);
 }
}

export function createDesktopSharedAssets({state,policyFile=POLICY,now=Date.now}={}) {
 if(typeof state!=='string'||!state) throw Error('app state required');
 const root=join(state,'verified-plugin-libraries');
 let active;
 const refresh=async()=>{
  try {
   const records=await jsonFile(policyFile,16384);
   if(!Array.isArray(records)||records.length!==2) return unavailable();
   const sources=Object.create(null);
   for(const cfg of records){
    if(!LIBRARIES.includes(cfg?.library)||sources[cfg.library]||!Array.isArray(cfg.repositories))return unavailable();
    const rawKey=base64(cfg.key_base64);
    if(rawKey.length!==32)return unavailable();
    const publicKeyPem='-----BEGIN PUBLIC KEY-----\n'+Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),rawKey]).toString('base64')+'\n-----END PUBLIC KEY-----\n';
    sources[cfg.library]={repositories:cfg.repositories,publicKeyPem,
     read: async()=>{
      const entry=await jsonFile(join(root,cfg.library+'.json'),512*1024);
      return {payload:base64(entry.payload),signature:base64(entry.signature)};
     },
     checkpoint:mark=>updateMark(root,cfg.library,mark),
    };
   }
   const blocked=()=>{throw Error('install not available from view');};
   const catalog=createConnectedPluginCatalog({...createSignedPluginLibraries({sources,now}),
    requestLauncherInstall:blocked,verifyInstalled:blocked,drive:blocked});
   return {status:'ready',assets:toLauncherAssetRows(await catalog.list())};
  } catch {return unavailable();}
 };
 // A single local refresh is enough even if several legacy index updates arrive.
 return {view(){return active??=(refresh().finally(()=>{active=null;}));}};
}
