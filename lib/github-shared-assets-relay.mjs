import {createHash} from 'node:crypto';
import {createSignedPluginLibraries} from './signed-plugin-library.mjs';
const LIBRARIES=['ronin-skill-library','kingmaker-brain-library'];
const REPO=/^[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_.-]{1,100}$/;
const REV=/^[a-f0-9]{40}$/;
const SHA=/^[a-f0-9]{64}$/;
const MAX_WIRE=512*1024,MAX_HTML=256*1024;
const sha256=b=>createHash('sha256').update(b).digest('hex');
function decode(s,max){
 if(typeof s!=='string'||s.length>Math.ceil(max/3)*4)throw Error('invalid catalog encoding');
 const b=Buffer.from(s,'base64');
 if(b.length>max||b.toString('base64')!==s)throw Error('invalid catalog encoding');
 return b;
}
function asSlug(value, pattern){return typeof value==='string'&&pattern.test(value);}
function envelope(bytes) {
 const e=JSON.parse(bytes.toString('utf8'));
 return {payload:decode(e.payload,MAX_WIRE/2),signature:decode(e.signature,64)};
}
function repoPath(root,leaf){
 if(typeof root!=='string'||root.length>128||!root.split('/').every(s=>/^[a-z0-9][a-z0-9_-]*$/i.test(s)))throw Error('untrusted catalog directory');
 return root+'/'+leaf;
}
// Transport reads only exact paths from a host-configured repo at a pinned
// Git revision, never URLs or shell command arguments from the catalog.
export function createGitHubSharedAssetsRelay({ownerPolicy, readBlob, now=Date.now}={}){
 if(typeof readBlob!=='function'||!ownerPolicy)throw Error('trusted relay configuration required');
 const policies=Object.fromEntries(LIBRARIES.map(library=>{
  const p=ownerPolicy[library];
  if(!asSlug(p?.repository,REPO)||!asSlug(p?.commit,REV)||typeof p?.publicKeyPem!=='string'||
     !Array.isArray(p?.allowedRepositories))throw Error('incomplete pinned catalog source');
  return [library,{...p,path:repoPath(p.root,library+'.json')}];
 }));
 let checked=null;
 async function read(p,path,maxBytes){
  const b=await readBlob({repository:p.repository,commit:p.commit,path,maxBytes});
  if(!Buffer.isBuffer(b)||b.length<1||b.length>maxBytes)throw Error('GitHub object has unexpected bytes');
  return b;
 }
 const tryCheck=async()=>{
  const wire=Object.create(null);
  for(const library of LIBRARIES)wire[library]=await read(policies[library],policies[library].path,MAX_WIRE);
  const readers=Object.fromEntries(LIBRARIES.map(library=>{
   const p=policies[library];
   return [library,{repositories:p.allowedRepositories,publicKeyPem:p.publicKeyPem,read:async()=>envelope(wire[library])}];
  }));
  const adapters=createSignedPluginLibraries({sources:readers,now});
  const rows=await adapters.readVerifiedCatalog();
  return {adapters,rows,wire};
 };
 async function refresh(){
  checked=null;
  const proof=await tryCheck();
  checked=proof;
  // Metadata only. Downloading packages requires a second explicit selection.
  return {snapshots:Object.fromEntries(LIBRARIES.map(library=>[library,Buffer.from(proof.wire[library])])),rowCount:proof.rows.length};
 }
 async function acquirePortable({library,id,version,packageSha256}={}){
  if(!checked||!LIBRARIES.includes(library)||!asSlug(packageSha256,SHA))throw Error('verify latest catalog before selecting');
  const selection=checked;
  const row=await selection.adapters.resolveVerifiedCatalogEntry({id,version,library});
  if(row?.state!=='admitted'||row.kind!=='local-tool-plugin'||row.action!=='build-static-app'||row.packageSha256!==packageSha256||
     !asSlug(row.sourceCommit,REV)||typeof row.repository!=='string')throw Error('selected package is not admitted');
  const p=policies[library];
  const b=await read(p,repoPath(p.root,'packages/'+packageSha256+'.html'),MAX_HTML);
  if(sha256(b)!==packageSha256)throw Error('selected package hash does not match catalog');
  // The approved snapshot might have expired during download.
  if(checked!==selection)throw Error('catalog refreshed during package acquisition');
  const current=await selection.adapters.resolveVerifiedCatalogEntry({id,version,library});
  if(current?.packageSha256!==packageSha256||current?.state!=='admitted')throw Error('catalog changed while fetching the package');
  return b;
 }
 return {refresh,acquirePortable};
}
