// The native desktop asks, executes and publishes through host-trusted hooks.
// A chat message cannot supply a package, method or executable location.
const identity=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const toolId=/^[a-z][a-z0-9-]{0,40}$/;
const version=/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const digest=/^[a-f0-9]{64}$/;
const collect=/^(?:please\s+)?build\s+(?:me\s+)?(?:a\s+)?local app\s*:\s*([^\n]{12,1000})$/i;
const confirm=/^build with\s+([a-z][a-z0-9-]{0,40})(?:\s+and keep the method)?[.!]?$/i;
const keepRequest=/\band keep the method[.!]?$/i;
const cancel=/^cancel (?:the )?(?:local )?app build[.!]?$/i;
const validTool=t=>t?.admitted===true&&toolId.test(t.id??'')&&version.test(t.version??'')&&digest.test(t.releaseBindingSha256??'');

export function createDesktopLocalAppEntry({getApprovedTool,build,publish,openPreview,say,now=()=>Date.now()}={}){
 if([getApprovedTool,build,publish,openPreview,say].some(fn=>typeof fn!=='function'))throw Error('trusted native app entry dependencies required');
 const pending=new Map();
 const busy=new Set();
 return async ({text,conversation,source})=>{
  if(source!=='typed'||!identity.test(conversation??'')||typeof text!=='string')return false;
  const brief=collect.exec(text.trim())?.[1]?.trim(),approval=confirm.exec(text.trim());
  if(!brief&&!approval&&!cancel.test(text.trim()))return false;
  const key=conversation.toLowerCase();
  if(busy.has(key)){await say('A local app build is already running in this chat.');return true;}
  if(cancel.test(text.trim())){
   pending.delete(key);
   await say('Local app build cancelled. Nothing ran.');return true;
  }
  if(brief){
   const tool=await getApprovedTool({conversation:key});
   if(!validTool(tool)){await say('No reviewed local app builder is available in this profile. Nothing ran.');return true;}
   if(pending.size>=16)pending.delete(pending.keys().next().value);
   pending.set(key,{brief,id:tool.id,version:tool.version,release:tool.releaseBindingSha256,expiresAt:now()+600_000});
   await say('Use reviewed '+tool.id+' '+tool.version+' to build offline in an isolated workspace? Reply “Build with '+tool.id+'” or “Build with '+tool.id+' and keep the method”.');
   return true;
  }
  const proposal=pending.get(key);
  if(!proposal||proposal.expiresAt<=now()||proposal.id!==approval[1].toLowerCase()){
   if(proposal?.expiresAt<=now())pending.delete(key);
   await say('No matching current local app build is waiting in this chat. Nothing ran.');return true;
  }
  pending.delete(key);
  const current=await getApprovedTool({conversation:key});
  if(!validTool(current)||current.id!==proposal.id||current.version!==proposal.version||current.releaseBindingSha256!==proposal.release){
   await say('The reviewed builder changed. Make a new request to review it again. Nothing ran.');return true;
  }
  busy.add(key);
  try{
   const run=await build({brief:proposal.brief,tool:proposal.id,keep:keepRequest.test(text.trim())});
   if(run?.state!=='verified'){
    await say('The local app did not pass its independent checks. No app opened.');return true;
   }
   const result=await publish({conversation:key,output:run.output});
   if(!identity.test(result?.id??'')||!digest.test(result?.sha256??''))throw Error('invalid verified preview');
   const opened=await openPreview({id:result.id,sha256:result.sha256});
   const handoff=opened===true?'The app opened in an offline K Browser tab.':'The verified app is ready to open in K Browser.';
   await say('Tests passed. '+handoff+(run.save?.state==='queued'?' Method review is queued.':''));
   return true;
  }catch{
   await say('The app build or preview stopped before verification could be confirmed.');return true;
  }finally{busy.delete(key);}
 };
}
