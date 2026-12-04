import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { classifyEvidenceScreenshotUrlSafety, isPrivateResolvedAddress } from './evidence-screenshot-capture.js';
import { assertResearchEgressClean } from './egress-firewall.js';
import { signGovernedPayload } from './key-hierarchy.js';

const IMAGE='archivebox/archivebox@sha256:1a5a37331091d9df865ead2b9c231aa5a892fc26fe0422ce6140d9e2d9532327';

export interface ArchiveBoxReceipt {
  receiptId:string; acceptedEvidenceReceiptId:string; sourceUrl:string; archiveRoot:string;
  archiveDigest:string; engine:'ARCHIVEBOX_0.7.4_PINNED'; containerImage:string;
  extractionProfile:'STATIC_WGET_WARC'; createdAt:string; keyId:string; signature:string;
}

let receiptQueue:Promise<void>=Promise.resolve();
const recentReceipts:ArchiveBoxReceipt[]=[];

function run(args:string[],timeoutMs:number):Promise<{code:number|null;output:string}> {
  return new Promise((resolveResult)=>{
    const child=spawn('docker',args,{env:{PATH:process.env.PATH||'/usr/local/bin:/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],windowsHide:true});
    let output=''; let settled=false;
    const append=(chunk:unknown)=>{output=`${output}${String(chunk)}`.slice(-24_000);}; child.stdout.on('data',append); child.stderr.on('data',append);
    const timer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{/* bounded */}},timeoutMs);
    child.on('error',(error)=>{if(!settled){settled=true;clearTimeout(timer);resolveResult({code:null,output:error.message});}});
    child.on('close',(code)=>{if(!settled){settled=true;clearTimeout(timer);resolveResult({code,output});}});
  });
}

function treeDigest(root:string):string {
  const hash=createHash('sha256');
  const visit=(path:string)=>{for(const name of readdirSync(path).sort()){const item=join(path,name);const stat=statSync(item);if(stat.isDirectory())visit(item);else{hash.update(item.slice(root.length));hash.update(readFileSync(item));}}};
  visit(root); return hash.digest('hex');
}

async function assertPublicSource(sourceUrl:string) {
  const safety=classifyEvidenceScreenshotUrlSafety(sourceUrl); if(!safety.safe) throw new Error(`ARCHIVEBOX_SOURCE_${safety.reason?.toUpperCase()||'BLOCKED'}`);
  const parsed=new URL(sourceUrl); const addresses=await lookup(parsed.hostname,{all:true,verbatim:true});
  if(!addresses.length||addresses.some((item)=>isPrivateResolvedAddress(item.address,item.family))) throw new Error('ARCHIVEBOX_PRIVATE_ADDRESS_BLOCKED');
}

function containerArgs(archiveRoot:string):string[] {
  return ['run','--rm','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','FOWNER','--cap-add','SETUID','--cap-add','SETGID','--security-opt','no-new-privileges:true','--memory','768m','--cpus','1','--pids-limit','256','--tmpfs','/browsers:rw,noexec,nosuid,size=64m,mode=1777','-e','SAVE_ARCHIVE_DOT_ORG=False','-e','SAVE_SCREENSHOT=False','-e','SAVE_PDF=False','-e','SAVE_DOM=False','-e','SAVE_SINGLEFILE=False','-e','SAVE_WGET=True','-e','TIMEOUT=25','-v',`${archiveRoot}:/data`,IMAGE];
}

export async function archiveBoxStatus() {
  const checked=await run(['image','inspect',IMAGE],10_000); return {installed:checked.code===0,image:IMAGE,mode:'ON_DEMAND_CONTAINER',memoryLimitMb:768,authority:'ACCEPTED_EVIDENCE_ONLY'};
}

/** ArchiveBox runs only after I have accepted a governed web observation.
 * The on-demand container receives a single public URL and one empty archive
 * volume; no Solomon data directory, credentials, or Docker socket are mounted. */
export async function createStaticSourceReceipt(input:{sourceUrl:string;acceptedEvidenceReceiptId:string;authorized:boolean;timeoutMs?:number}):Promise<ArchiveBoxReceipt> {
  if(!input.authorized||!input.acceptedEvidenceReceiptId.trim()) throw new Error('ARCHIVEBOX_ACCEPTED_EVIDENCE_AUTHORITY_REQUIRED');
  assertResearchEgressClean('search',input.sourceUrl,{reason:'ArchiveBox static receipt URL'});
  await assertPublicSource(input.sourceUrl);
  const receiptId=`archivebox_${randomUUID()}`; const archiveRoot=join(resolve(process.env.SOLOMON_DATA_DIR||join(process.cwd(),'data')),'evidence-archives',receiptId);
  mkdirSync(archiveRoot,{recursive:true,mode:0o777});
  const init=await run([...containerArgs(archiveRoot),'archivebox','init'],90_000); if(init.code!==0) throw new Error(`ARCHIVEBOX_INIT_FAILED:${init.output.slice(-600)}`);
  const added=await run([...containerArgs(archiveRoot),'archivebox','add',input.sourceUrl],Math.max(30_000,Math.min(5*60_000,input.timeoutMs??2*60_000))); if(added.code!==0) throw new Error(`ARCHIVEBOX_CAPTURE_FAILED:${added.output.slice(-600)}`);
  if(!existsSync(join(archiveRoot,'index.sqlite3'))) throw new Error('ARCHIVEBOX_RECEIPT_INDEX_MISSING');
  const archiveDigest=treeDigest(archiveRoot); const createdAt=new Date().toISOString();
  const segment=JSON.stringify({receiptId,acceptedEvidenceReceiptId:input.acceptedEvidenceReceiptId,sourceUrl:input.sourceUrl,archiveDigest,createdAt});
  const signed=signGovernedPayload('audit_signing/runtime',segment);
  return {receiptId,acceptedEvidenceReceiptId:input.acceptedEvidenceReceiptId,sourceUrl:input.sourceUrl,archiveRoot,archiveDigest,engine:'ARCHIVEBOX_0.7.4_PINNED',containerImage:IMAGE,extractionProfile:'STATIC_WGET_WARC',createdAt,...signed};
}

/** Serial background queue: one 768 MB receipt worker maximum, and the live
 * answer never waits for archival. */
export function queueStaticSourceReceipt(input:{sourceUrl:string;acceptedEvidenceReceiptId:string}) {
  if(process.env.SOLOMON_ARCHIVEBOX_RECEIPTS==='0') return {queued:false,reason:'DISABLED'};
  receiptQueue=receiptQueue.then(async()=>{const receipt=await createStaticSourceReceipt({...input,authorized:true});recentReceipts.unshift(receipt);recentReceipts.splice(20);}).catch(()=>undefined);
  return {queued:true,reason:'SERIAL_ON_DEMAND',acceptedEvidenceReceiptId:input.acceptedEvidenceReceiptId};
}

export function recentStaticSourceReceipts(){return [...recentReceipts];}
