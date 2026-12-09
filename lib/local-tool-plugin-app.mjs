// Turn the reviewed clone into a scoped app shell and a reusable method.
// App JavaScript is only a request surface; Kingmaker owns the runner.
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const sha=(x,kind='hex')=>createHash('sha256').update(x).digest(kind);
const digest=/^[a-f0-9]{64}$/;
const name=/^[a-z][a-z0-9-]{0,40}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const gitURL=/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.git$/;
const revision=/^[a-f0-9]{40}$/;
const control='build-static-app';
const relative='app.html';

const shell=(id,tool)=>{
 const script=`const input=document.getElementById('project');
const status=document.getElementById('status');
document.getElementById('build').addEventListener('click',()=>{
 let files;try{files=JSON.parse(input.value);}catch{status.textContent='Enter a JSON object containing the project files.';return;}
 const bridge=window.webkit?.messageHandlers?.kingmakerToolAction;
 if(!bridge){status.textContent='Open this tool app inside Kingmaker to build.';return;}
 bridge.postMessage({id:${JSON.stringify(id)},action:'build-static-app',files});
 status.textContent='Build requested from Kingmaker.';
});`;
 const csp="default-src 'none'; script-src 'sha256-"+sha(script,'base64')+"'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
 return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><title>'+tool+' tool app</title><style>body{font:16px system-ui;margin:1.2rem}label,textarea,button{display:block;margin:.7rem 0}textarea{width:100%;min-height:9rem}button{padding:.65rem 1rem}</style></head><body><h1>'+tool+' tool app</h1><label for="project">Static project files in JSON</label><textarea id="project" spellcheck="false"></textarea><button type="button" id="build">Build static app</button><output id="status" aria-live="polite"></output><script>'+script+'</script></body></html>';
};

async function readExact(path,limit,expected){
 const info=await lstat(path);
 if(!info.isFile()||info.size<1||info.size>limit||await realpath(path)!==path)throw Error('invalid tool-app package');
 const data=await readFile(path);
 if(data.length!==info.size||sha(data)!==expected)throw Error('tool app package changed');
 return data;
}
async function directory(state){
 const dir=join(await realpath(state),'local-tool-apps');
 await mkdir(dir,{recursive:true,mode:0o700});if(await realpath(dir)!==dir)throw Error('not a private tool-app folder');
 return dir;
}
function sourceValid(c){
 return c?.schema==='kingmaker.public-tool-source-clone/1'&&gitURL.test(c.source??'')&&revision.test(c.commit??'')&&
   typeof c.license==='string'&&/^(?:MIT|Apache-2.0|BSD-[23]-Clause|ISC|0BSD)$/.test(c.license)&&
   /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(c.version??'')&&digest.test(c.binding??'')&&
   c.checkout===false&&c.sourceExecuted===false&&Array.isArray(c.sourceFiles)&&c.sourceFiles.length===3&&
   c.sourceFiles.every(x=>typeof x?.path==='string'&&digest.test(x.sha256??''));
}

/** resolveReviewedClone and authorise are private host gates. workflow must
 * independently verify the sandbox output before yielding a receipt. */
export function createLocalToolPluginApp({state,workflow,resolveReviewedClone,authorise,reviewPackage=async()=>false}={}){
 if(typeof resolveReviewedClone!=='function'||typeof authorise!=='function'||typeof reviewPackage!=='function'||
    [workflow?.use,workflow?.enqueueInstall,workflow?.drain,workflow?.status,workflow?.replay].some(x=>typeof x!=='function'))throw Error('trusted local plugin dependencies required');
 async function packageApp({tool,proofProject,binding}={}){
  if(!name.test(tool??'')||!digest.test(binding??''))throw Error('exact reviewed tool and clone binding required');
  const clone=await resolveReviewedClone(binding);
  if(!sourceValid(clone)||clone.binding!==binding||await authorise({tool,binding,action:'package-local-tool-app'})!==true)
   throw Error('reviewed public clone and owner approval required');
  const id=randomUUID(),html=shell(id,tool),htmlSha256=sha(html);
  // This actual run is the app's local action, not merely an HTML render.
  const test=await workflow.use(tool,proofProject);
  if(!digest.test(test?.receipt?.outputSha256??''))throw Error('verified local tool run required');
  const method=await workflow.enqueueInstall(test.receipt);
  await workflow.drain();
  const job=await workflow.status(method.id);
  if(job.state!=='ready'||!uuid.test(method.id??'')||!digest.test(job.skillSha256??''))throw Error('verified method admission required');
  const descriptor={schema:'kingmaker.local-tool-plugin-app/1',id,tool,private:true,
    clone:{source:clone.source,commit:clone.commit,license:clone.license,version:clone.version,binding},
    permissions:{network:false,scope:'isolated-static-project'},action:control,
    app:{file:relative,sha256:htmlSha256},method:{id:method.id,sha256:job.skillSha256},
    proof:{outputSha256:test.receipt.outputSha256}};
  const manifest=JSON.stringify(descriptor,null,2)+'\n',manifestSha256=sha(manifest);
  if(await reviewPackage({manifest,manifestSha256,app:html,appSha256:htmlSha256})!==true)throw Error('tool app package review required');
  const root=join(await directory(state),id);
  await mkdir(root,{mode:0o700});
  await writeFile(join(root,relative),html,{flag:'wx',mode:0o600});
  await writeFile(join(root,'plugin.json'),manifest,{flag:'wx',mode:0o600});
  return {id,manifestSha256,app:join(root,relative),manifest:join(root,'plugin.json'),descriptor,proofOutput:test.output};
 }

 async function invoke({id,manifestSha256,action,files}={}){
  if(!uuid.test(id??'')||action!==control||!digest.test(manifestSha256??''))throw Error('invalid local tool-app action');
  const root=join(await directory(state),id);
  const manifest=await readExact(join(root,'plugin.json'),16_384,manifestSha256);
  const row=JSON.parse(manifest);
  if(row?.schema!=='kingmaker.local-tool-plugin-app/1'||row.id!==id||row.action!==control||row.private!==true||
     row.app?.file!==relative||!digest.test(row.app.sha256??'')||
     !uuid.test(row.method?.id??'')||!digest.test(row.method.sha256??'')||
     !digest.test(row.clone?.binding??'')||!name.test(row.tool??''))throw Error('invalid admitted tool app descriptor');
  await readExact(join(root,relative),128*1024,row.app.sha256);
  if(await authorise({tool:row.tool,binding:row.clone.binding,manifestSha256,action:'invoke-local-tool-app'})!==true)
   throw Error('owner-authorized local app action required');
  const method=await workflow.status(row.method.id);
  if(method.state!=='ready'||method.skillSha256!==row.method.sha256)throw Error('tool app method changed');
  return workflow.replay(row.method.id,files);
 }
 return {packageApp,invoke};
}
