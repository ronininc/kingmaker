import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir, platform } from 'node:os';
import { signGovernedPayload } from './key-hierarchy.js';

export interface DoclingExtractionReceipt {
  receiptId:string; promotionReceiptId:string; sourceSha256:string; outputSha256:string;
  outputPath:string; engine:'DOCLING_LOCAL'; networkDenied:true; remoteServices:false;
  isolation:'MACOS_SANDBOX_EXEC'|'TRUSTED_DERIVATIVE_PROCESS_BOUNDARY'; createdAt:string;
  keyId:string; signature:string;
}

function cliPath(): string | null {
  const resources=String(process.env.SOLOMON_RESOURCE_ROOT||'').trim();
  return [process.env.SOLOMON_DOCLING_CLI,resources&&join(resources,'knowledge-runtime','venv','bin','docling'),resolve(process.cwd(),'desktop/build/knowledge-runtime/venv/bin/docling')].map(String).find(existsSync) ?? null;
}

function artifactsPath(): string | null {
  const resources=String(process.env.SOLOMON_RESOURCE_ROOT||'').trim();
  return [process.env.SOLOMON_DOCLING_ARTIFACTS,resources&&join(resources,'knowledge-runtime','models','docling'),resolve(process.cwd(),'desktop/build/knowledge-runtime/models/docling')].map(String).find(existsSync) ?? null;
}

function sourceAllowed(path:string): boolean {
  const source=realpathSync(path);
  const root=realpathSync(resolve(process.env.SOLOMON_DATA_DIR||join(process.cwd(),'data')));
  return source===root||source.startsWith(`${root}${sep}`);
}

function collectMarkdown(root:string): string | null {
  for (const name of readdirSync(root)) {
    const path=join(root,name); const stat=statSync(path);
    if (stat.isDirectory()) { const nested=collectMarkdown(path); if (nested) return nested; }
    else if (/\.md$/i.test(name)) return path;
  }
  return null;
}

function run(command:string,args:string[],cwd:string,timeoutMs:number,envExtras:Record<string,string>={}):Promise<{code:number|null;stderr:string}> {
  return new Promise((resolveResult)=>{
    const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)));
    safeEnv.HF_HUB_OFFLINE='1'; safeEnv.TRANSFORMERS_OFFLINE='1'; safeEnv.TMPDIR=cwd; safeEnv.XDG_CACHE_HOME=join(cwd,'.cache'); safeEnv.HF_HOME=join(cwd,'.cache','huggingface'); safeEnv.KMP_USE_SHM='0'; safeEnv.OMP_NUM_THREADS='1'; safeEnv.MKL_NUM_THREADS='1';
    Object.assign(safeEnv,envExtras);
    const child=spawn(command,args,{cwd,env:safeEnv,stdio:['ignore','ignore','pipe'],windowsHide:true});
    let stderr=''; let settled=false;
    child.stderr.on('data',(chunk)=>{stderr=`${stderr}${String(chunk)}`.slice(-16_000);});
    const timer=setTimeout(()=>{ try{child.kill('SIGKILL');}catch{/* bounded */} },timeoutMs);
    child.on('error',(error)=>{if(!settled){settled=true;clearTimeout(timer);resolveResult({code:null,stderr:error.message});}});
    child.on('close',(code)=>{if(!settled){settled=true;clearTimeout(timer);resolveResult({code,stderr});}});
  });
}

export function doclingLocalStatus() {
  const cli=cliPath(); return {installed:Boolean(cli),cli,remoteServices:false,networkPolicy:'DENY',authority:'PROMOTED_DERIVATIVE_ONLY'};
}

/** Extracts structure only from a derivative already admitted by the signed
 * quarantine pipeline. This worker cannot fetch URLs and its output remains
 * source-bound evidence, never an accepted claim by itself. */
export async function extractPromotedDocument(input:{sourcePath:string;promotionReceiptId:string;timeoutMs?:number}):Promise<DoclingExtractionReceipt> {
  const cli=cliPath(); if(!cli) throw new Error('DOCLING_LOCAL_NOT_INSTALLED');
  if(!input.promotionReceiptId.trim()) throw new Error('DOCLING_PROMOTION_RECEIPT_REQUIRED');
  if(!existsSync(input.sourcePath)||!sourceAllowed(input.sourcePath)) throw new Error('DOCLING_SOURCE_OUTSIDE_GOVERNED_DATA_ROOT');
  const source=realpathSync(input.sourcePath);
  const sourceSha256=createHash('sha256').update(readFileSync(source)).digest('hex');
  const receiptId=`docling_${randomUUID()}`;
  const outputRoot=join(resolve(process.env.SOLOMON_DATA_DIR||join(process.cwd(),'data')),'knowledge-extractions',receiptId);
  mkdirSync(outputRoot,{recursive:true,mode:0o700});
  let command=cli; let args=['convert',source,'--to','md','--output',outputRoot,'--no-enable-remote-services','--no-enrich-code','--no-enrich-formula','--no-enrich-picture-classes','--no-enrich-picture-description'];
  let envExtras:Record<string,string>={};
  const artifacts=artifactsPath(); if(artifacts) args.push('--artifacts-path',artifacts);
  let isolation:DoclingExtractionReceipt['isolation']='TRUSTED_DERIVATIVE_PROCESS_BOUNDARY';
  if(platform()==='darwin'&&existsSync('/usr/bin/sandbox-exec')) {
    const runtimeRoot=dirname(dirname(realpathSync(cli)));
    const pythonCommand=join(dirname(cli),'python');
    const pythonExecutable=realpathSync(pythonCommand);
    const pythonRuntimeRoot=dirname(dirname(pythonExecutable));
    const quote=(value:string)=>JSON.stringify(value);
    const policy=['(version 1)','(allow default)','(deny network*)','(deny file-write*)',`(deny file-read* (subpath ${quote(realpathSync(homedir()))}))`,`(allow file-read* (subpath ${quote(runtimeRoot)}))`,`(allow file-read* (subpath ${quote(pythonRuntimeRoot)}))`,`(allow process-exec (literal ${quote(realpathSync(cli))}))`,`(allow process-exec (literal ${quote(pythonCommand)}))`,`(allow process-exec (literal ${quote(pythonExecutable)}))`,...(artifacts?[`(allow file-read* (subpath ${quote(realpathSync(artifacts))}))`]:[]),`(allow file-read* (literal ${quote(source)}))`,`(allow file-read* file-write* (literal "/dev/null"))`,`(allow file-read* file-write* (subpath ${quote(realpathSync(outputRoot))}))`,'(allow file-write* (subpath "/private/tmp"))'].join('\n');
    const pythonLib=readdirSync(join(runtimeRoot,'lib')).find((name)=>/^python\d/.test(name));
    if(!pythonLib) throw new Error('DOCLING_VENV_SITE_PACKAGES_MISSING');
    envExtras={VIRTUAL_ENV:runtimeRoot,PYTHONPATH:join(runtimeRoot,'lib',pythonLib,'site-packages')};
    command='/usr/bin/sandbox-exec'; args=['-p',policy,pythonExecutable,cli,...args]; isolation='MACOS_SANDBOX_EXEC';
  }
  const completed=await run(command,args,outputRoot,Math.max(10_000,Math.min(10*60_000,input.timeoutMs??3*60_000)),envExtras);
  if(completed.code!==0) throw new Error(`DOCLING_EXTRACTION_FAILED:${completed.stderr.slice(0,10000)}`);
  const outputPath=collectMarkdown(outputRoot); if(!outputPath) throw new Error('DOCLING_OUTPUT_MISSING');
  const outputSha256=createHash('sha256').update(readFileSync(outputPath)).digest('hex');
  const createdAt=new Date().toISOString();
  const segment=JSON.stringify({receiptId,promotionReceiptId:input.promotionReceiptId,sourceSha256,outputSha256,outputPath:basename(outputPath),createdAt});
  const signed=signGovernedPayload('audit_signing/runtime',segment);
  return {receiptId,promotionReceiptId:input.promotionReceiptId,sourceSha256,outputSha256,outputPath,engine:'DOCLING_LOCAL',networkDenied:true,remoteServices:false,isolation,createdAt,...signed};
}
