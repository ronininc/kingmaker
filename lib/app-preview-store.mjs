// Only trusted local build code may stage a verified app. Chat gets a
// conversation-scoped, digest-checked read command, never an input file path.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,lstat,realpath,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {exportOfflineAppPreview} from './local-static-app-preview.mjs';
import {verifyLauncherPortableInstall} from './verify-launcher-portable-install.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const size=1024*1024;
const command=/^(?:please\s+)?(?:open|show)\s+(?:the |my )?(?:latest\s+)?(?:verified (?:local )?app|verified calculator)(?:\s+in k browser)?[.!]?$/i;
const key=conversation=>sha(conversation.toLowerCase());

async function readBounded(path,limit){
 const info=await lstat(path);
 if(!info.isFile()||info.size<1||info.size>limit||await realpath(path)!==path)throw Error('invalid preview store item');
 const content=await readFile(path);if(content.length!==info.size)throw Error('preview store item changed');
 return content;
}
async function folder(state){
 const root=await realpath(state);
 const dir=join(root,'app-previews');await mkdir(dir,{mode:0o700,recursive:true});
 if(await realpath(dir)!==dir)throw Error('preview store must not be linked');
 return dir;
}
export async function stageVerifiedAppPreview({state,conversation,output}){
 if(!uuid.test(conversation??''))throw Error('native chat identity required');
 const preview=await exportOfflineAppPreview(output);
 const html=await readBounded(preview.path,size);
 if(sha(html)!==preview.sha256)throw Error('preview changed after export');
 return stageCheckedBytes({state,conversation,html,sha256:preview.sha256,sourceOutputSha256:preview.sourceOutputSha256});
}
// Trusted native broker only. Signed receipt verification happens again at
// promotion, and chat never supplies this receipt or an installation path.
export async function stageVerifiedLauncherPreview({state,conversation,expected,...transport}){
 if(typeof conversation!=='string'||!uuid.test(conversation)||expected?.conversation!==conversation)
  throw Error('active native chat identity required');
 const installed=await verifyLauncherPortableInstall({...transport,expected});
 const html=await readBounded(installed.path,size);
 if(sha(html)!==installed.packageSha256)throw Error('Launcher installed app changed');
 return stageCheckedBytes({state,conversation,html,sha256:installed.packageSha256,sourceOutputSha256:installed.packageSha256,
  origin:'launcher-portable-install'});
}
async function stageCheckedBytes({state,conversation,html,sha256,sourceOutputSha256,origin}){
 const dir=await folder(state),id=randomUUID();
 const record={schema:'kingmaker.offline-preview/1',id,sha256,sourceOutputSha256,...(origin?{origin}:{})};
 await writeFile(join(dir,id+'.html'),html,{flag:'wx',mode:0o600});
 const temp=join(dir,id+'.binding.tmp');
 await writeFile(temp,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});
 await rename(temp,join(dir,'latest-'+key(conversation)+'.json'));
 return record;
}
export async function openVerifiedAppPreview({state,conversation,text,source}){
 if(source!=='typed'||!uuid.test(conversation??'')||typeof text!=='string'||!command.test(text.trim()))return null;
 try{
  const dir=await folder(state);
  const record=JSON.parse(await readBounded(join(dir,'latest-'+key(conversation)+'.json'),4096));
  if(record?.schema!=='kingmaker.offline-preview/1'||!uuid.test(record.id??'')||
     !hex.test(record.sha256??'')||!hex.test(record.sourceOutputSha256??''))throw Error('invalid app preview record');
  if(sha(await readBounded(join(dir,record.id+'.html'),size))!==record.sha256)throw Error('app preview bytes changed');
  return {handled:true,preview:{id:record.id,sha256:record.sha256}};
 }catch{return {handled:true,preview:null};}
}
