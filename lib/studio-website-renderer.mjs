import { createHash, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { lstatSync, chmodSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, isAbsolute } from 'node:path';
import { renderedWebsiteEvidenceBytes } from './studio-website-observer.mjs';

const hash = x => createHash('sha256').update(x).digest('hex');
const sha = x => /^[a-f0-9]{64}$/.test(x ?? '');
const id = x => /^[A-Za-z0-9_-]{8,80}$/.test(x ?? '');
const tags = new Set(['main','header','footer','article','section','div','h1','h2','h3','p','strong','em','ul','ol','li','blockquote','br']);
const represented = new Map([['a','span'], ['nav','div'], ['body','main']]);
const esc = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

// This is a deliberately restrictive preview projection, not the full draft.
// Never send the original HTML, its attributes, URLs, CSS, or scripts to WebKit.
export function inertWebsitePreview(draft) {
  if (typeof draft!=='string' || !draft.trim() || Buffer.byteLength(draft)>12000)
    throw Error('RENDERER_DRAFT_LIMIT');
  const source=draft.replace(/^\s*\`\`\`(?:html)?\s*\n/i,'').replace(/\n\s*\`\`\`\s*$/,'');
  const dom=[]; const text=[]; const stack=[];
  let suppressed=0, amount=0;
  for (const token of source.match(/<!--[\s\S]*?-->|<[^>]*>|[^<]+|</g) ?? []) {
    const tag = /^<\s*(\/?)\s*([a-z][a-z0-9-]*)\b/i.exec(token);
    if (tag) {
      const [,end,n] = tag; const name=n.toLowerCase();
      if (['head','script','style','template','iframe','object','svg','math','noscript'].includes(name)) {
        suppressed = Math.max(0,suppressed + (end ? -1 : 1));
        continue;
      }
      if (suppressed) continue;
      const allowed = tags.has(name) ? name : represented.get(name);
      if (!allowed) continue;
      if (end) {if (stack.at(-1)===allowed) dom.push('</'+stack.pop()+'>');}
      else if (allowed==='br') dom.push('<br>');
      else if (stack.length < 12) {dom.push('<'+allowed+'>');stack.push(allowed);}
    } else if (!suppressed && !token.startsWith('<')) {
      const t=token.replaceAll(/\s+/g,' ').slice(0,640-amount);
      if (t) {dom.push(esc(t));text.push(t);amount+=t.length;}
      if (amount===640) break;
    }
    if (dom.length>=100) break;
  }
  const renderedText=text.join(' ').trim();
  if (!renderedText) throw Error('RENDERER_NO_VISIBLE_TEXT');
  while (stack.length) dom.push('</'+stack.pop()+'>');
  const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<style>body{background:#fff;color:#202124;font:16px/1.3 system-ui;padding:24px;margin:0}h1,h2,h3,p,li,blockquote{margin:3px 0;overflow-wrap:anywhere}</style><body>'+dom.join('')+'</body>';
  return {html,renderedText};
}

function capture(helper, html, signal) {
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/sandbox-exec',['-p','(version 1)(allow default)(deny network*)(deny file-write*)(deny file-read-data (subpath "/Users") (subpath "/Volumes"))(allow file-read-data (literal '+JSON.stringify(helper)+'))',helper],
      {env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'},cwd:'/var/empty',signal,stdio:['pipe','pipe','ignore']});
    const out=[]; let size=0;
    const timeout=setTimeout(()=>child.kill('SIGKILL'),4500);
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>4*1024*1024){child.kill('SIGKILL');return;}out.push(chunk);});
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',status=>{
      clearTimeout(timeout);const png=Buffer.concat(out);
      if (status!==0||size>4*1024*1024||png.length<32||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
          png.toString('ascii',12,16)!=='IHDR') {reject(Error('RENDERER_CAPTURE_FAILED'));return;}
      resolve(png);
    });
    child.stdin.end(html);
  });
}

// Renderer-only credentials and artifact writer are supplied by its owner.
// The observer and its separate receipt-signing process receive only facts.
export function createStudioWebsiteRenderer({ directory, helper, helperSha256, rendererPublicKey, signCapture, storeCapture }) {
  if (!isAbsolute(helper)||!sha(helperSha256)||rendererPublicKey?.type!=='public'||
      rendererPublicKey.asymmetricKeyType!=='ed25519'||typeof signCapture!=='function'||typeof storeCapture!=='function')
    throw Error('RENDERER_TRUSTED_CONFIGURATION_REQUIRED');
  let busy=false;
  const server=createServer(async (req,res)=>{
    const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
    if (req.method!=='POST'||req.url!=='/v1/render-website-draft'||req.headers.origin){send(404,{error:'NOT_FOUND'});return;}
    if(busy){send(409,{error:'RENDERER_BUSY'});return;}
    busy=true;
    try {
      let size=0;const parts=[];
      for await (const part of req) {size+=part.length;if(size>24000)throw Error('RENDERER_REQUEST_LIMIT');parts.push(part);}
      const {receipt,draft}=JSON.parse(Buffer.concat(parts));
      if (![receipt?.instanceId,receipt?.tenantId,receipt?.orderId].every(id)||
          receipt.jobId!=='kmh_'+hash(JSON.stringify([receipt.instanceId,receipt.tenantId,receipt.orderId])).slice(0,40)||
          !sha(receipt.outputSha256)||typeof draft!=='string'||hash(draft)!==receipt.outputSha256)
        throw Error('RENDERER_RECEIPT_SCOPE');
      const actual=await realpath(helper);
      if(actual!==helper||hash(await readFile(actual))!==helperSha256)throw Error('RENDERER_CAPTURE_HELPER_CHANGED');
      const {html,renderedText}=inertWebsitePreview(draft);
      const png=await capture(actual,html,AbortSignal.timeout(5000));
      const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
      if(width<128||width>4096||height<128||height>4096)throw Error('RENDERER_CAPTURE_DIMENSIONS');
      const facts={instanceId:receipt.instanceId,tenantId:receipt.tenantId,orderId:receipt.orderId,jobId:receipt.jobId,
        outputSha256:receipt.outputSha256,previewSha256:hash(html),captureSha256:hash(png),
        visibleTextSha256:hash(renderedText),width,height,networkRequests:0,scriptExecutions:0,observedAt:Date.now()};
      await storeCapture({facts:{...facts},html,png}); // private artifact retention, no customer writes
      const body=renderedWebsiteEvidenceBytes(facts);
      const signature=await signCapture(body);
      if(typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature)||
          !verify(null,body,rendererPublicKey,Buffer.from(signature,'base64url'))) throw Error('RENDERER_SIGNATURE_MISMATCH');
      send(200,{...facts,signature});
    } catch {if(!res.destroyed&&!res.headersSent)send(403,{error:'RENDERER_CAPTURE_UNAVAILABLE'});}
    finally {busy=false;}
  });
  server.requestTimeout=5000;server.headersTimeout=3000;server.maxConnections=2;
  return {
    async start() {
      const stat=lstatSync(directory);
      if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('RENDERER_PRIVATE_DIRECTORY_REQUIRED');
      const path=join(directory,'renderer.sock');
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
      chmodSync(path,0o600);
    },
    stop(){return new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));},
  };
}
