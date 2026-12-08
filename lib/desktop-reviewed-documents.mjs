import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {copyFile,lstat,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {downloadReleaseAsset} from './github-release-asset.mjs';
import {createToolWorkflow} from './tool-workflow.mjs';
import {scanLearningMethod} from './learning-armor-scan.mjs';

const exec=promisify(execFile);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const artifact={owner:'jgm',repo:'pandoc',release:'3.14',name:'pandoc-3.14-arm64-macOS.zip',
  expectedSha256:'58d6593884fec9d4424b641b92503c316d9c36decb2891ff8d73ae74dd3b6304',expectedSize:43712865};
const env={PATH:'/usr/bin:/bin',LANG:'C',TMPDIR:tmpdir()};

async function officialPandoc(root) {
  const {dest}=await downloadReleaseAsset({...artifact,maxAttempts:1,signal:AbortSignal.timeout(90_000)},join(root,'pandoc.zip'));
  const {stdout}=await exec('/usr/bin/unzip',['-Z1',dest],{timeout:15_000,maxBuffer:1024*1024,env});
  const members=stdout.split(/\r?\n/).filter(p=>/^(?:\.\/)?(?:pandoc-[0-9.]+(?:-arm64)?(?:-macOS)?\/bin\/)?pandoc$/.test(p));
  if(members.length!==1) throw Error('Unexpected Pandoc archive layout');
  const target=join(root,'pandoc');
  const child=spawn('/usr/bin/unzip',['-p',dest,members[0]],{env,stdio:['ignore','pipe','ignore'],timeout:20_000});
  const done=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',code=>code===0?resolve():reject(Error('Pandoc unpack failed')));
  });
  try { await Promise.all([done,pipeline(child.stdout,createWriteStream(target,{flags:'wx',mode:0o700}))]); }
  catch(error) { child.kill(); throw error; }
  return target;
}

export function createReviewedDocumentWorkflow({state,record, supported=process.platform==='darwin'&&process.arch==='arm64', acquire=officialPandoc, scan=scanLearningMethod}={}) {
  const operations=['docx','pptx'].map(id=>({
    id,effect:'workspace-output',description:'Convert attached Markdown to '+id,
    validate: (input)=>{if(input!==undefined) throw Error('Unexpected arguments');},
    async invoke(_,{workDir}) {
      const target=await acquire(workDir);
      const out=join(workDir,'document.'+id);
      await exec(target,['--sandbox','--from=markdown','--to='+id,'--output='+out,join(workDir,'input.md')],{cwd:workDir,env,timeout:30_000,maxBuffer:256*1024});
      return out;
    },
    async verify(out) {
      const part=id==='docx'?'word/document.xml':'ppt/slides/slide1.xml';
      const {stdout}=await exec('/usr/bin/unzip',['-p',out,part],{timeout:10_000,maxBuffer:8*1024*1024,env});
      const {size}=await lstat(out);
      return {ok:size>0&&size<=16*1024*1024&&new RegExp(id==='docx'?'<w:document\\b':'<p:sld\\b').test(stdout),
        outputSha256:sha(await readFile(out))};
    },
  }));
  const api=createToolWorkflow({state,record,scan,
    resolve:async id=>supported&&id==='pandoc'?{id,reviewed:true,sourceSha256:artifact.expectedSha256,operations}:null,
    plan:async({request,operations})=>operations.some(op=>op.id===request)?{operation:request}:null});
  const withInput=async (attachment,fn)=>{
    const stat=await lstat(attachment);
    if(!stat.isFile()||stat.size<1||stat.size>1024*1024) throw Error('Attach a Markdown file under 1 MB.');
    const root=await mkdtemp(join(tmpdir(),'kingmaker-doc-'));
    try {await copyFile(attachment,join(root,'input.md'));return await fn(root);}
    finally {await rm(root,{recursive:true,force:true});}
  };
  return {api,supported,withInput};
}
