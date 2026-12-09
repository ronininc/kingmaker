// Materialize a pinned public tool history without running checkout hooks,
// package scripts, submodules, or git credentials. Execution is separate.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

const gitRun=promisify(execFile);
const hash=x=>createHash('sha256').update(x).digest('hex');
const semver=/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const allowedLicenses=new Set(['MIT','Apache-2.0','BSD-2-Clause','BSD-3-Clause','ISC','0BSD']);
const commitId=/^[a-f0-9]{40}$/;
const repoName=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/;
const manifestName=/^(?:packages\/[a-zA-Z0-9_-]{1,60}\/)?package\.json$/;
const licenseName=/^LICEN[CS]E(?:\.[a-zA-Z]{2,12})?$/;

export function reviewedClonePlan(proof,binding) {
 if(proof?.public!==true||proof?.sourceVerified!==true||!repoName.test(proof.owner??'')||
    !repoName.test(proof.repo??'')||!commitId.test(proof.sourceCommit??'')||
    !allowedLicenses.has(proof.license)||!manifestName.test(proof.manifestPath??'')||
    !licenseName.test(proof.licensePath??'')||!semver.test(proof.version??'')||
    !/^[a-f0-9]{64}$/.test(proof.manifestSha256??'')||
    !/^[a-f0-9]{64}$/.test(proof.licenseSha256??'')||
    !/^[a-f0-9]{64}$/.test(proof.readmeSha256??'')||
    !/^[a-f0-9]{64}$/.test(binding??''))throw Error('trusted exact public tool review required');
 const url='https://github.com/'+proof.owner+'/'+proof.repo+'.git';
 return {url,commit:proof.sourceCommit,paths:[proof.licensePath,'README.md',proof.manifestPath]};
}

// Dependency check and user approval are injected from the trusted host,
// never taken from a repo README or a chat attachment.
export async function cloneReviewedToolSource({proof,binding,authorise,exec=gitRun}={}){
 const plan=reviewedClonePlan(proof,binding);
 if(typeof authorise!=='function'||await authorise(binding)!==true)throw Error('exact tool clone approval required');
 const root=await mkdtemp('/private/tmp/km-reviewed-tool-source-');
 const home=join(root,'home'),repo=join(root,'source.git');
 await mkdir(home,{mode:0o700});
 const config=['-c','core.hooksPath=/dev/null','-c','protocol.allow=never','-c','protocol.https.allow=always',
  '-c','http.followRedirects=false','-c','fetch.recurseSubmodules=false','-c','submodule.recurse=false'];
 const env={PATH:'/usr/bin:/bin',HOME:home,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
  GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'/usr/bin/false',GIT_OPTIONAL_LOCKS:'0'};
 async function act(args,{buffer=false,timeout=45_000}={}){
  return (await exec('/usr/bin/git',[...config,...args],{cwd:root,env,encoding:buffer?'buffer':'utf8',
   timeout,maxBuffer:128*1024})).stdout;
 }
 await act(['init','--bare','--quiet',repo]);
 await act(['--git-dir='+repo,'remote','add','origin',plan.url]);
 // A shallow, exact ref clone. Never creates a checkout or executes source.
 await act(['--git-dir='+repo,'fetch','--quiet','--depth=1','--no-tags','--no-recurse-submodules','origin',plan.commit]);
 const actual=(await act(['--git-dir='+repo,'rev-parse','FETCH_HEAD^{commit}'])).trim();
 if(actual!==plan.commit)throw Error('the cloned commit differs from the review');
 const expected=[proof.licenseSha256,proof.readmeSha256,proof.manifestSha256],sourceFiles=[];
 for(const [i,path] of plan.paths.entries()){
  const ref=actual+':'+path;
  const type=(await act(['--git-dir='+repo,'cat-file','-t',ref])).trim();
  const size=Number((await act(['--git-dir='+repo,'cat-file','-s',ref])).trim());
  if(type!=='blob'||!Number.isSafeInteger(size)||size<1||size>65_536)throw Error('unexpected cloned tool source file');
  const bytes=await act(['--git-dir='+repo,'cat-file','blob',ref],{buffer:true});
  if(bytes.length!==size||hash(bytes)!==expected[i])throw Error('cloned bytes differ from the reviewed source');
  sourceFiles.push({path,sha256:hash(bytes),size});
 }
 const receipt={schema:'kingmaker.public-tool-source-clone/1',source:plan.url,commit:actual,
  license:proof.license,version:proof.version,sourceFiles,binding,checkout:false,sourceExecuted:false};
 const path=join(root,'clone-receipt.json');
 await writeFile(path,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
 return {root,repo,path,receipt};
}
