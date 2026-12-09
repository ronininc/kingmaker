// Trusted-host primitive, not an install path. Callers must independently
// admit the exact package tree and owner-approved method before invoking it.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,realpath,stat} from 'node:fs/promises';
import {dirname,isAbsolute,sep} from 'node:path';
import {promisify} from 'node:util';

const processRun=promisify(execFile);
const sha=/^[a-f0-9]{64}$/;
const inside=(root,file)=>file.startsWith(root+sep);
const policy=`(version 1)
(deny default)
(import "system.sb")
(deny network*)
(deny process-fork)
(allow file-read-metadata (subpath "/opt/homebrew/opt") (subpath "/usr/local/opt"))
(allow sysctl-read)
(allow process-exec (literal (param "NODE")))
(allow file-read*
 (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share")
 (subpath "/private/var/db/timezone")
 (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
 (subpath (param "WORK")) (subpath (param "PACKAGE"))
 (subpath (param "NODE_ROOT")))
(allow file-write* (subpath (param "WORK")) (literal "/dev/null"))
`;

function ancestors(path) {
  const dirs=[];let at=dirname(path);
  for (;;) {
    dirs.push(at);
    const next=dirname(at);if(next===at)break;
    at=next;
  }
  return dirs;
}

// runner and platform dependency roots are selected by the host, never
// sourced from a repository, package script, draft, or chat.
export function makeMacAppToolInvocation({node,nodeRoot,dependencyRoots=[],workDir,packageDir,entryPath,operation}) {
  for(const p of [node,nodeRoot,workDir,packageDir,entryPath,...dependencyRoots]) {
    if(typeof p!=='string'||!isAbsolute(p)||!/^[/a-zA-Z0-9._@+ -]{2,360}$/.test(p)||
       p.split('/').includes('..')||p.split('/').includes('.'))throw Error('invalid host sandbox path');
  }
  const scratch=/^\/private\/tmp\/km-[A-Za-z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
  const safeNode=/^\/(?:opt\/homebrew|usr\/local)\/Cellar\/node(?:@\d+)?\/[0-9][A-Za-z0-9._-]{1,32}$/;
  if(!safeNode.test(nodeRoot)||node!==nodeRoot+'/bin/node'||!scratch.test(workDir)||!scratch.test(packageDir)||
     workDir===packageDir||inside(workDir,packageDir)||inside(packageDir,workDir)||
     !inside(packageDir,entryPath)||!(/\.[cm]?js$/.test(entryPath))||
     dependencyRoots.length>48)throw Error('app tool needs distinct bounded scratch paths');
  if(!dependencyRoots.every(p=>/^\/opt\/homebrew\/Cellar\/[^/]+\/[^/]+$/.test(p)||
      /^\/usr\/local\/Cellar\/[^/]+\/[^/]+$/.test(p)))throw Error('invalid host dependency root');
  const params={NODE:node,NODE_ROOT:nodeRoot,WORK:workDir,PACKAGE:packageDir};
  const metadata=[...new Set([...ancestors(workDir),...ancestors(packageDir),...ancestors(node),...dependencyRoots.flatMap(ancestors)])];
  let profile=policy;
  for(const [i,path] of metadata.entries()){
    const name='META'+i;params[name]=path;
    profile+=`(allow file-read-metadata (literal (param "${name}")))\n`;
  }
  for(const [i,path] of dependencyRoots.entries()){
    const name='LIB'+i;params[name]=path;
    profile+=`(allow file-read* (subpath (param "${name}")))\n`;
  }
  let args;
  if(operation==='version')args=['--version'];
  else if(operation==='build')args=['build','--outDir','dist','--emptyOutDir'];
  else throw Error('unsupported local app tool action');
  return {executable:'/usr/bin/sandbox-exec',
    args:[...Object.entries(params).flatMap(([k,v])=>['-D',k+'='+v]),'-p',profile,node,entryPath,...args],
    options:{cwd:workDir,env:{PATH:'/usr/bin:/bin',HOME:workDir,OPENSSL_CONF:'/dev/null',LANG:'C',TMPDIR:workDir},
      timeout:30_000,maxBuffer:256*1024}};
}

export async function runMacAppTool(spec) {
  if(process.platform!=='darwin')throw Error('macOS app-tool sandbox required');
  if(!sha.test(spec.entrySha256??''))throw Error('pinned app tool entry required');
  const invocation=makeMacAppToolInvocation(spec);
  for(const path of [spec.node,spec.nodeRoot,spec.workDir,spec.packageDir,spec.entryPath,...(spec.dependencyRoots??[])]) {
    if(await realpath(path)!==path)throw Error('sandbox input is not its canonical path');
  }
  const entry=await stat(spec.entryPath);
  if(!entry.isFile()||entry.size<1||entry.size>512*1024||
     createHash('sha256').update(await readFile(spec.entryPath)).digest('hex')!==spec.entrySha256) {
    throw Error('app tool entry bytes differ from admitted digest');
  }
  const result=await processRun(invocation.executable,invocation.args,invocation.options);
  return {stdout:result.stdout,stderr:result.stderr,entrySha256:spec.entrySha256,operation:spec.operation};
}
