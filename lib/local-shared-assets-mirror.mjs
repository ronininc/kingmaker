import {mkdir,open,rename,unlink,realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

const LIBRARIES=['ronin-skill-library','kingmaker-brain-library'];
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const MAX_WIRE=512*1024;
export async function createLocalSharedAssetsMirror({directory}={}){
 if(typeof directory!=='string'||await realpath(directory)!==directory)
  throw Error('canonical owner-controlled catalog directory required');
 const marks=join(directory,'refresh-days');
 await mkdir(marks,{mode:0o700,recursive:true});
 if(await realpath(marks)!==marks)throw Error('linked refresh journal refused');
 async function claimDay({day,at}){
  if(typeof day!=='string'||!DAY.test(day)||!Number.isSafeInteger(at))throw Error('invalid daily refresh ticket');
  let file;
  try {file=await open(join(marks,day+'.json'),'wx',0o600);}
  catch(e){if(e.code==='EEXIST')return false;throw e;}
  try{await file.writeFile(JSON.stringify({day,attemptedAtMs:at}));await file.sync();}
  finally{await file.close();}
  return true;
 }
 const deadline=()=>Date.now();
 let lastPass=0;
 async function replaceVerifiedMirror({snapshot,verdict}){
  if(verdict?.ok!==true)throw Error('unverified snapshot');
  const files=[];
  try{
   for(const library of LIBRARIES){
    const bytes=snapshot?.snapshots?.[library];
    if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>MAX_WIRE)throw Error('unexpected snapshot bytes');
    const target=join(directory,library+'.json'), temp=target+'.'+randomUUID()+'.pending';
    const file=await open(temp,'wx',0o600);
    files.push([temp,target]);
    try{await file.writeFile(bytes);await file.sync();}
    finally{await file.close();}
   }
   // Both feeds are signed independently and fail closed if either expires.
   // Finish writing both before making either visible. No package is cached here.
   for(const [temp,target] of files)await rename(temp,target);
   lastPass=deadline();
  }finally{for(const [temp] of files)await unlink(temp).catch(()=>{});}
 }
 return {claimDay,replaceVerifiedMirror,lastRefreshInProcess:()=>lastPass};
}
