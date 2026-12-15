import { createHash, createPublicKey, verify } from 'node:crypto';
import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const id = x => typeof x==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(x);
const sha = x => typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const cents = n => Number.isSafeInteger(n) && n>=0 && n<=100_000_000;
const exact = (o,k) => o!==null && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).sort().join(',')===[...k].sort().join(',');
const fields = ['tenant','boardId','jobId','rowSha256','kind','quoteId','subtotalCents','taxCents','totalCents','expiresAt'];
export const grantBytes = g => Buffer.from(JSON.stringify(['studio-crm-board-intake/1',...fields.map(k=>g[k])]));
export const rowHash = r => hash(JSON.stringify(['studio-job-board-row/1',r.id,r.project,r.scope,r.bucket,r.state]));

export function loadJSON(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd);
    if(!s.isFile()||s.size>8192||(s.mode&0o022))throw Error('UNTRUSTED_INPUT_FILE');
    return JSON.parse(readFileSync(fd,'utf8'));
  } finally { closeSync(fd); }
}
export function tenantAuthority(cfg) {
  if(!exact(cfg,['tenant','boardId','authorityPublicKey'])||!id(cfg.tenant)||!id(cfg.boardId))
    throw Error('CRM_TENANT_AUTHORITY_REQUIRED');
  const key=createPublicKey(cfg.authorityPublicKey);
  if(key.asymmetricKeyType!=='ed25519')throw Error('CRM_TENANT_ED25519_REQUIRED');
  return Object.freeze({tenant:cfg.tenant,boardId:cfg.boardId,key});
}
export function checkedGrant(packet, authority) {
  const now=Date.now();
  const g=packet?.grant, sig=packet?.signature;
  if(!exact(packet,['grant','signature'])||!exact(g,fields)||
    g.tenant!==authority.tenant||g.boardId!==authority.boardId||!id(g.jobId)||
    !sha(g.rowSha256)||g.kind!=='crm.quote-check.v1'||!/^QT-[0-9]{1,10}$/.test(g.quoteId??'')||
    ![g.subtotalCents,g.taxCents,g.totalCents].every(cents)||!Number.isSafeInteger(g.expiresAt)||
    g.expiresAt<=now||g.expiresAt-now>300_000||typeof sig!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(sig)||
    !verify(null,grantBytes(g),authority.key,Buffer.from(sig,'base64url'))) throw Error('CRM_OWNER_GRANT_REQUIRED');
  return g;
}
export async function stdinJSON() {
  const chunks=[];let n=0;
  for await(const chunk of process.stdin) {
    n+=chunk.length;
    if(n>16384)throw Error('CRM_INPUT_LIMIT');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Shared deterministic receipt shape. No credentials or actual board contents.
export function previewReceipt(g) {
  return {schema:'studio-crm-preview/1',dryRun:true,tenant:g.tenant,boardId:g.boardId,
    jobId:g.jobId,operation:g.kind,quoteId:g.quoteId,grantSha256:hash(grantBytes(g)),
    result:g.subtotalCents+g.taxCents===g.totalCents?'quote-total-matches':'quote-total-mismatch',
    writes:0,reviewRequired:true};
}
