// Mapping + readback only: does not call Blender or write deliverables.
import {createHash} from 'node:crypto';
import {lstat,open,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,dirname,isAbsolute,join,sep} from 'node:path';
import {validateWorkflow} from './blender-workflow.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const slug=/^[a-z0-9][a-z0-9-]{0,62}$/;
const fail=code=>{throw Error(code);};
const safe=(v,re)=>typeof v==='string'&&re.test(v);
async function readEvidence(path,max=32*1024*1024){
 if(await realpath(path)!==path)fail('BLENDER_STAGE_PATH');
 const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try {
  const a=await f.stat({bigint:true});
  if(!a.isFile()||a.nlink!==1n||a.size<1n||a.size>BigInt(max))fail('BLENDER_STAGE_FILE');
  const h=createHash('sha256'), buf=Buffer.alloc(65536);
  let position=0;
  for(;;){
   const {bytesRead}=await f.read(buf,0,buf.length,position);
   if(!bytesRead)break;
   position+=bytesRead;if(position>Number(a.size))fail('BLENDER_STAGE_CHANGED');
   h.update(buf.subarray(0,bytesRead));
  }
  const b=await f.stat({bigint:true});
  if(position!==Number(a.size)||['ino','dev','size','mtimeNs','ctimeNs'].some(key=>a[key]!==b[key]))
   fail('BLENDER_STAGE_CHANGED');
  return {bytes:position,sha256:h.digest('hex')};
 }finally{await f.close();}
}
export async function stageBlenderReadback({job,shot,method,methodRef,methodFile,runtimeFile,pins,options,
 workDir,deliveryRoot,result,approveScope}){
 if(![job,shot].every(v=>safe(v,slug)) || methodRef!=='blender-still-render@1.0' ||
    !pins || !['method','scene','runtime'].every(k=>safe(pins[k],hex)) ||
    (pins.checkpoint!==null&&!safe(pins.checkpoint,hex)) || typeof approveScope!=='function')
   fail('BLENDER_STAGE_SCOPE');
 if(!options||Object.keys(options).sort().join(',')!=='device,render'||
    !['AUTO','CPU'].includes(options.device)||typeof options.render!=='boolean')fail('BLENDER_STAGE_OPTIONS');
 const scene=validateWorkflow(method?.workflow??method);
 if(sha(JSON.stringify(scene))!==pins.scene || method?.workflowSha256 && method.workflowSha256!==pins.scene)
   fail('BLENDER_STAGE_SCENE_PIN');
 if(![methodFile,runtimeFile,workDir,deliveryRoot].every(p=>typeof p==='string'&&isAbsolute(p)))fail('BLENDER_STAGE_PATH');
 const scope=Object.freeze({job,shot,methodRef,pins:Object.freeze({...pins}),options:Object.freeze({...options})});
 if(approveScope(scope)!==true)fail('BLENDER_STAGE_APPROVAL');
 if((await readEvidence(methodFile,1024*1024)).sha256!==pins.method ||
    (await readEvidence(runtimeFile,512*1024*1024)).sha256!==pins.runtime)fail('BLENDER_STAGE_INPUT_PIN');
 if(await realpath(workDir)!==workDir || await realpath(deliveryRoot)!==deliveryRoot ||
    workDir===deliveryRoot||workDir.startsWith(deliveryRoot+sep)||deliveryRoot.startsWith(workDir+sep))
   fail('BLENDER_STAGE_ROOTS');
 for (const dir of [workDir,deliveryRoot]) {const s=await lstat(dir);if(!s.isDirectory()||s.uid!==process.geteuid()||(s.mode&0o022))fail('BLENDER_STAGE_OWNER');}
 const scratch=result?.directory;
 if(typeof scratch!=='string'||dirname(scratch)!==workDir||!/^workflow-[a-zA-Z0-9]+$/.test(basename(scratch))||
    await realpath(scratch)!==scratch||result?.handoff?.parentProjectSha256!==pins.checkpoint||
    result?.handoff?.workflowSha256!==pins.scene||result?.status!==(options.render?'rendered':'prepared-not-rendered'))
   fail('BLENDER_STAGE_STALE_HANDOFF');
 const prefix=`jobs/${job}/shots/${shot}`;
 let parent=deliveryRoot;
 for(const seg of prefix.split('/')){
  parent=join(parent,seg);
  try {const s=await lstat(parent);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.geteuid()||(s.mode&0o022)||parent===join(deliveryRoot,prefix))fail('BLENDER_STAGE_COLLISION');}
  catch(e){if(e?.code!=='ENOENT')throw e;}
 }
 const names=['project.blend','state.json',...(options.render?['render.png']:[])];
 if(!Array.isArray(result.artifacts)||result.artifacts.length!==names.length)fail('BLENDER_STAGE_ARTIFACT_SET');
 const artifacts=[];
 for(const name of names){
  const source=join(scratch,name), matches=result.artifacts.filter(a=>a?.path===source);
  const got=await readEvidence(source);
  if(matches.length!==1||got.sha256!==matches[0].sha256||got.bytes!==matches[0].bytes||
     (name==='project.blend'&&got.sha256!==result.handoff.projectSha256))fail('BLENDER_STAGE_STALE_ARTIFACT');
  artifacts.push({path:`${prefix}/${name}`,...got});
 }
 if(pins.checkpoint!==null&&(await readEvidence(join(scratch,'resume-input.blend'))).sha256!==pins.checkpoint)
   fail('BLENDER_STAGE_CHECKPOINT_CHANGED');
 return {schema:'kingmaker.blender-stage/1',scope,artifacts,manifestPath:`${prefix}/manifest.json`,
   staged:false,executed:false,qualityCertified:false,crossMachineBitwiseClaim:false};
}
