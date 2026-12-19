// One signed Studio board grant -> isolated local Docker worker -> durable review-only receipt.
import { spawn } from 'node:child_process';
import { constants, lstatSync, realpathSync, openSync, writeFileSync, closeSync, fsyncSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requireExactBoardJob } from './read-board-job.mjs';
import { checkedGrant, grantBytes, hash, loadJSON, previewReceipt, tenantAuthority } from './protocol.mjs';

const imagePattern=/^[a-z0-9][a-z0-9._:/-]{1,253}@sha256:[a-f0-9]{64}$/;
const uid=process.getuid();
function controlled(path,isKind,opt={}) {
  const p=resolve(path);
  if(realpathSync(p)!==p||!/^[A-Za-z0-9._ /-]+$/.test(p))throw Error('CONTROLLED_PATH_REQUIRED');
  const s=lstatSync(p);
  if(!isKind(s)||![0,uid].includes(s.uid)||(!opt.allowGroupMode&&(s.mode&0o022))||
    (opt.privateMode&&(s.uid!==uid||(s.mode&0o077))))throw Error('CONTROLLED_PATH_REQUIRED');
  return p;
}
function exclusive(path,data) {
  const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try { writeFileSync(fd,data);fsyncSync(fd); }
  finally { closeSync(fd); }
}
function runDocker({cli,socket,image,authorityPath,packet,timeout}) {
  return new Promise((ok,fail)=>{
    const child=spawn(cli,['--host','unix://'+socket,'run','--rm','--interactive','--pull=never',
      '--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
      '--user=65532:65532','--pids-limit=32','--memory=128m','--cpus=0.5',
      '--mount','type=bind,source='+authorityPath+',target=/run/studio-crm/authority.json,readonly',image],
    {shell:false,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'},stdio:['pipe','pipe','ignore']});
    const chunks=[];let n=0;
    const abort=()=>{child.kill('SIGKILL');fail(Error('CRM_CONTAINER_OUTPUT_OR_TIME_LIMIT'));};
    const timer=setTimeout(abort,timeout);
    child.stdout.on('data',chunk=>{
      n+=chunk.length;
      if(n>8192){abort();return;}
      chunks.push(chunk);
    });
    child.stdin.on('error',()=>{});
    child.on('error',err=>{clearTimeout(timer);fail(err);});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0){fail(Error('CRM_CONTAINER_FAILED'));return;}
      try{ok(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch(err){fail(err);}
    });
    child.stdin.end(JSON.stringify(packet)+'\n');
  });
}
try {
  const args=process.argv.slice(2);
  if(args.length!==7)throw Error('Usage: node run-board-job.mjs BOARD AUTHORITY GRANT RECEIPT_DIR DOCKER_CLI DOCKER_SOCKET IMAGE_DIGEST');
  const [board,authorityArg,grantFile,receiptArg,cliArg,socketArg,image]=args;
  if(!imagePattern.test(image)||!image.includes('/'))throw Error('CRM_OCI_IMAGE_DIGEST_REQUIRED');
  const authorityPath=controlled(authorityArg,s=>s.isFile());
  const packet=loadJSON(controlled(grantFile,s=>s.isFile(),{privateMode:true}));
  const g=checkedGrant(packet,tenantAuthority(loadJSON(authorityPath)));
  const receiptDir=controlled(receiptArg,s=>s.isDirectory(),{privateMode:true});
  const cli=controlled(realpathSync(cliArg),s=>s.isFile()&&Boolean(s.mode&0o111));
  const socket=controlled(realpathSync(socketArg),s=>s.isSocket(),{allowGroupMode:true});
  const expected=previewReceipt(g);
  const receiptId=hash(JSON.stringify([g.tenant,g.boardId,g.jobId]));
  const receiptPath=join(receiptDir,receiptId+'.json');
  const idempotencyPath=join(receiptDir,receiptId+'.admitted');
  let existing;
  try{ existing=loadJSON(receiptPath); }catch(err){if(err.code!=='ENOENT')throw err;}
  if(existing) {
    if(existing.grantSha256!==hash(grantBytes(g))||existing.image!==image||
      JSON.stringify(existing.receipt)!==JSON.stringify(expected))throw Error('CRM_BOARD_JOB_ALREADY_USED');
    process.stdout.write(JSON.stringify({alreadyRecorded:true,...existing})+'\n');
  } else {
    requireExactBoardJob(board,g);
    // A failed or interrupted attempt retains its reservation for owner review; no hidden retry.
    exclusive(idempotencyPath,JSON.stringify({tenant:g.tenant,boardId:g.boardId,jobId:g.jobId,
      grantSha256:expected.grantSha256,image,status:'admitted-preview-only',admittedAt:Date.now()})+'\n');
    const remaining=Math.min(20000,g.expiresAt-Date.now());
    if(remaining<1)throw Error('CRM_JOB_APPROVAL_EXPIRED');
    const result=await runDocker({cli,socket,image,authorityPath,packet,timeout:remaining});
    if(JSON.stringify(result)!==JSON.stringify(expected))throw Error('CRM_CONTAINER_RECEIPT_INVALID');
    const durable={grantSha256:expected.grantSha256,image,receipt:result,observedAt:Date.now()};
    const pending=receiptPath+'.pending';
    exclusive(pending,JSON.stringify(durable)+'\n');
    renameSync(pending,receiptPath);
    process.stdout.write(JSON.stringify({alreadyRecorded:false,...durable})+'\n');
  }
} catch(err) {
  console.error(err.message.startsWith('Usage:')?err.message:'CRM board preview refused or unavailable. Inspect the selected receipt directory for any admission record.');
  process.exitCode=1;
}
