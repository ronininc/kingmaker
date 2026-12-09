// Both UI clients can project the same approved plugin records. A public repo
// URL is not install authority, and this feature cannot enroll paid services.
const categories = Object.freeze({
 'ronin-skill-library':'Ronin Skill Library',
 'kingmaker-brain-library':'Kingmaker Brain Library',
});
const code=/^[a-z][a-z0-9-]{0,63}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hex=/^[a-f0-9]{64}$/;
const rev=/^[a-f0-9]{40}$/;
const semver=/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const repo=/^https:\/\/github\.com\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_.-]{1,100}$/;

function safeLine(s,limit) {
 return typeof s==='string'&&s.length>0&&s.length<=limit&&!/[\u0000-\u001f\u007f]/.test(s);
}
const matches=(pattern,value)=>typeof value==='string'&&pattern.test(value);
function project(entry){
 if(entry?.kind!=='local-tool-plugin'||entry.state!=='admitted'||
    typeof entry.library!=='string'||!Object.hasOwn(categories,entry.library)||!matches(code,entry.id)||!matches(semver,entry.version)||
    !matches(repo,entry.repository)||!matches(rev,entry.sourceCommit)||!matches(hex,entry.packageSha256)||
    !safeLine(entry.name,80)||!safeLine(entry.description,450)||entry.action!=='build-static-app')return null;
 return Object.freeze({
  id:entry.id,version:entry.version,name:entry.name,description:entry.description,
  sourceLibrary:entry.library,sourceLabel:categories[entry.library],repository:entry.repository,
  sourceCommit:entry.sourceCommit,packageSha256:entry.packageSha256,action:entry.action,
  kind:'local-tool-plugin',approved:true,verified:true,installRequiresSelection:true,
 });
}
function identity(a,b){
 return a?.id===b?.id&&a?.version===b?.version&&a?.packageSha256===b?.packageSha256&&a?.sourceLibrary===b?.sourceLibrary&&
  a?.sourceCommit===b?.sourceCommit&&a?.repository===b?.repository;
}
function acceptedInstall(receipt,entry){
 return receipt?.state==='installed'&&receipt.signatureVerified===true&&identity(receipt,entry)&&
  matches(uuid,receipt.installationId);
}

// readVerifiedCatalog and resolveVerifiedCatalogEntry authenticate the exact
// library entries, not caller-provided manifests. Launcher owns transport,
// verification and installation. Kingmaker runs only after an exact receipt.
export function createConnectedPluginCatalog({readVerifiedCatalog,resolveVerifiedCatalogEntry,isConnectedRepo,
 requestLauncherInstall,verifyInstalled,drive}={}){
 if([readVerifiedCatalog,resolveVerifiedCatalogEntry,isConnectedRepo,requestLauncherInstall,verifyInstalled,drive].some(f=>typeof f!=='function'))
  throw Error('trusted library, launcher and app driver hooks required');
 const active=new Set();
 async function list(){
  const records=await readVerifiedCatalog();
  if(!Array.isArray(records)||records.length>500)return [];
  const list=[],seen=new Set();
  for(const raw of records){
   const row=project(raw);if(!row)continue;
   const unique=row.sourceLibrary+':'+row.id+':'+row.version;
   if(seen.has(unique)||await isConnectedRepo(row.repository,row.sourceLibrary)!==true)continue;
   seen.add(unique);list.push(row);
  }
  return list;
 }
 async function select({actionSource,conversation,entry:selection,request}={}){
  if(actionSource!=='owner-shared-skills-selection'||!matches(uuid,conversation)||
     typeof selection?.sourceLibrary!=='string'||!Object.hasOwn(categories,selection.sourceLibrary)||!matches(code,selection.id)||
     !matches(semver,selection.version)||!matches(hex,selection.packageSha256)||
     typeof request!=='string'||!request.trim()||Buffer.byteLength(request)>4096)
    return {state:'selection-required'};
  const key=conversation.toLowerCase();if(active.has(key))return {state:'already-working'};
  active.add(key);
  try{
   const raw=await resolveVerifiedCatalogEntry({id:selection.id,version:selection.version,library:selection.sourceLibrary});
   const entry=project(raw);
   if(!entry||!identity(entry,selection)||await isConnectedRepo(entry.repository,entry.sourceLibrary)!==true)
     return {state:'catalog-changed'};
   // Selection authorizes this exact app only; no entitlement checkout.
   const pending=await requestLauncherInstall({entry,conversation:key});
   if(pending?.state!=='installed')return {state:'install-not-confirmed'};
   const installed=await verifyInstalled({record:pending,entry,conversation:key});
   if(!acceptedInstall(installed,entry))return {state:'install-not-verified'};
   const stillApproved=project(await resolveVerifiedCatalogEntry({id:entry.id,version:entry.version,library:entry.sourceLibrary}));
   if(!stillApproved||!identity(stillApproved,entry))return {state:'catalog-changed'};
   const run=await drive({installationId:installed.installationId,entry,action:entry.action,request,conversation:key});
   return run?.verified===true?{state:'driven',output:run.output}:{state:'drive-not-verified'};
  }finally{active.delete(key);}
 }
 return {list,select};
}
