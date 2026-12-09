// A host-admitted app builder can run a bounded static project through the
// same verified use/Keep/replay path as reviewed document tools. The method
// never accepts an executable, argv, a file location, or a review from chat.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,lstat,readlink,readdir,realpath,rm,writeFile,mkdtemp} from 'node:fs/promises';
import {isAbsolute,join,relative,sep} from 'node:path';
import {createToolWorkflow} from './tool-workflow.mjs';
import {runMacAppTool} from './local-app-tool-sandbox.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const word=/^[a-z][a-z0-9-]{0,40}$/;
const hex=/^[a-f0-9]{64}$/;
const under=(p,r)=>p.startsWith(r+sep);
const suffix=/^(?:index\.html|(?:[a-zA-Z0-9_-]+\/){0,3}[a-zA-Z0-9_-]+\.(?:js|css|json|svg))$/;
const blocked=/(?:^|\/)(?:package|vite\.config|rollup\.config|tsconfig)\.json$/i;
const outputFile=/^(?:index\.html|assets\/[a-zA-Z0-9_./-]+)$/;

async function digestFile(path) {
 const h=createHash('sha256');for await(const chunk of createReadStream(path))h.update(chunk);return h.digest('hex');
}

// Includes intra-tree links by target and rejects dangling/escaping links,
// strange inodes and over-budget content. A digest covers file paths and bytes.
export async function digestReviewedPackageTree(packageDir) {
 const root=await realpath(packageDir);
 if(root!==packageDir||!/^\/private\/tmp\/km-[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(root))throw Error('canonical private package tree required');
 const entries=[];let bytes=0;
 async function visit(dir,depth=0){
  if(depth>32)throw Error('package tree depth exceeds budget');
  for(const name of (await readdir(dir)).sort()){
   if(!name||name.includes('\0')||entries.length>=8192)throw Error('package tree exceeds entry budget');
   const path=join(dir,name),rel=relative(root,path),info=await lstat(path);
   if(info.isDirectory()){entries.push([rel,'dir']);await visit(path,depth+1);}
   else if(info.isSymbolicLink()){
    const dest=await readlink(path);const target=await realpath(path);
    if(isAbsolute(dest)||!under(target,root))throw Error('package link leaves its pinned tree');
    entries.push([rel,'link',dest]);
   }else if(info.isFile()){
    bytes+=info.size;if(bytes>256*1024*1024)throw Error('package tree exceeds byte budget');
    entries.push([rel,'file',info.size,await digestFile(path)]);
   }else throw Error('unsupported object in package tree');
  }
 }
 await visit(root);if(!entries.length)throw Error('package tree is empty');
 return hash(JSON.stringify(entries));
}

function validateProject(files) {
 if(!files||typeof files!=='object'||Array.isArray(files))throw Error('static project files required');
 const list=Object.entries(files);let bytes=0;
 if(!list.length||list.length>24||!Object.hasOwn(files,'index.html'))throw Error('bounded static project with index.html required');
 for(const [name,data] of list){
  if(!suffix.test(name)||blocked.test(name)||typeof data!=='string'||data.includes('\0'))throw Error('unsupported static project input');
  bytes+=Buffer.byteLength(data);
 }
 if(bytes>512*1024)throw Error('project input exceeds byte budget');
 return list.map(([name,data])=>Object.freeze([name,data]));
}

async function verifiedOutput(root) {
 const dist=join(root,'dist'),names=[];let bytes=0;
 if(await realpath(dist)!==dist||!(await lstat(dist)).isDirectory())throw Error('invalid build directory');
 async function visit(dir,depth=0){
  if(depth>6)throw Error('build output exceeds depth budget');
  for(const name of(await readdir(dir)).sort()){
   const path=join(dir,name),rel=relative(dist,path),st=await lstat(path);
   if(st.isDirectory()&&rel==='assets')await visit(path,depth+1);
   else {
    if(!st.isFile()||!outputFile.test(rel)||names.length>=64||st.size<1)throw Error('unexpected static build output');
    bytes+=st.size;if(bytes>16*1024*1024)throw Error('build output exceeds byte budget');
    names.push([rel,st.size,await digestFile(path)]);
   }
  }
 }
 await visit(dist);
 if(!names.some(x=>x[0]==='index.html'))throw Error('missing built app entry point');
 const object={schema:'kingmaker.static-app-output/1',index:join(dist,'index.html'),files:names,bytes,
  outputSha256:hash(JSON.stringify(names)),interactiveBehaviorVerified:false};
 await writeFile(join(root,'build-receipt.json'),JSON.stringify(object,null,2)+'\n',{flag:'wx',mode:0o600});
 return object;
}

/** resolveAdmitted is an internal host registry, never a method/LLM payload.
 * The registry must authenticate exact package+release+owner approval.
 * The checker must be independent of the builder's own output. */
export function createReviewedAppToolWorkflow({state,resolveAdmitted,scan,verifyBehavior,run=runMacAppTool,record}={}){
 if(typeof resolveAdmitted!=='function'||typeof verifyBehavior!=='function')throw Error('trusted app-tool registry and independent checker required');
 const projects=new Map();
 const workflow=createToolWorkflow({state,record,scan,
  async resolve(target){
   const value=await resolveAdmitted(target);
   if(value?.admitted!==true||!word.test(value.id??'')||value.id!==target||!hex.test(value.treeSha256??'')||
      !hex.test(value.entrySha256??'')||!hex.test(value.releaseBindingSha256??''))return null;
   const pinned=Object.freeze({...value,dependencyRoots:Object.freeze([...(value.dependencyRoots??[])])});
   if(await digestReviewedPackageTree(pinned.packageDir)!==pinned.treeSha256)throw Error('admitted package changed');
   return {id:pinned.id,reviewed:true,
    sourceSha256:hash(JSON.stringify([pinned.treeSha256,pinned.entrySha256,pinned.releaseBindingSha256])),
    operations:[{id:'build-static-app',effect:'workspace-output',description:'Build a reviewed static web project offline',
     validate(input,{workDir}){
      if(input!==undefined||!projects.has(workDir))throw Error('missing host-scoped project');
      return projects.get(workDir);
     },
     async invoke(files,{workDir}){
      for(const [name,data] of files){
       const parts=name.split('/');parts.pop();const parent=join(workDir,...parts);
       await mkdir(parent,{recursive:true,mode:0o700});
       await writeFile(join(workDir,name),data,{flag:'wx',mode:0o600});
      }
      await run({...pinned,workDir,operation:'build'});
      if(await digestReviewedPackageTree(pinned.packageDir)!==pinned.treeSha256)throw Error('admitted package changed during execution');
      return verifiedOutput(workDir);
     },
     async verify(built,_files,{workDir}){
      const result=await verifyBehavior({workDir,output:structuredClone(built)});
      if(result?.ok!==true||result.outputSha256!==built.outputSha256)throw Error('app behavior not independently verified');
      const current=await Promise.all(built.files.map(async ([name,size,digest])=>{
       const path=join(workDir,'dist',name);
       return await realpath(path)===path&&(await lstat(path)).size===size&&await digestFile(path)===digest;
      }));
      if(current.some(x=>!x))throw Error('build changed during verification');
      const proof={schema:'kingmaker.static-app-behavior/1',outputSha256:built.outputSha256,verified:true};
      await writeFile(join(workDir,'behavior-receipt.json'),JSON.stringify(proof)+'\n',{flag:'wx',mode:0o600});
      return {ok:true,outputSha256:built.outputSha256};
     }}]};
  },
  async plan({request,operations}){return request==='build-static-app'&&operations.some(op=>op.id===request)?{operation:request}:null;}
 });
 async function withProject(files,fn){
  const list=validateProject(files);
  const workDir=await mkdtemp('/private/tmp/km-app-method-');
  projects.set(workDir,list);
  try{return await fn(workDir);}
  catch(e){await rm(workDir,{recursive:true,force:true});throw e;}
  finally{projects.delete(workDir);}
 }
 return {
  use(target,files){return withProject(files,workDir=>workflow.use(target,{request:'build-static-app',workDir}));},
  enqueueInstall:workflow.enqueueInstall,status:workflow.status,drain:workflow.drain,
  replay(id,files){return withProject(files,workDir=>workflow.replay(id,{request:'build-static-app',workDir}));}
 };
}
