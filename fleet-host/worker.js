// fleet-host/worker.js — the collective's front door (Cloudflare Worker "kingmaker-fleet"; design: docs/community-learning.md).
// Receives only exact release-reviewed generic method packets and signs receipts.
// It never executes content; legacy telemetry and unreviewed redistribution are refused.
//   POST /contribute  {packet}         → a signed receipt (accepted or refused, with reasons; never the content)
//   GET  /bundle?nonce=...              → signed exact reviewed catalog, never executable code
//   POST /learning-bundle {nonce,authorization} → signed closed learning bundle for one install (store: FLEET_BUNDLES R2)
//   scheduled aggregation: reads closed inputs from incoming/<install>/<id>.json in FLEET_BUNDLES and writes bundles/<install>.json
//   POST /forget                       → atomically erases packets, retains revocation tombstone/proof hash
//   GET  /key                          → the public key and keyId installs pin
// One SQLite Durable Object owns each install's hashed proof, rate/replay and
// withdrawal state. No KV/R2 authorization fallback or cross-store packet race.
// First proof binding occurs only after signed current enrollment status and
// fresh CRM consent linkage; this ingress does not itself grant paid benefits.
import {createFleetConsentAuthority,createFleetConsentAuthorityForFixture} from './consent-authority.mjs';
import {validateReusableSkillPacket} from '../lib/reusable-skill-catalog.mjs';
import { TWIN_RETENTION_DOMAIN, validTwinReports, validTwinRetentionRecord } from '../lib/twin-retention-policy.mjs';
import { canonicalJson, validatePacket as validateClosedPacket } from '../vendor/fleet/fleet-packet.mjs';

export const MAX_BODY = 256 * 1024;
export const MAX_LEARNING_BUNDLE_BODY = 32768;
export const LEARNING_BUNDLE_DOMAIN = 'kingmaker.fleet-learning/1';
export const MAX_PACKETS_PER_DAY = 4;
export const RECEIPT_DOMAIN = 'solomon.fleet-receipt.v1';
const INSTALL_RE = /^fi_[a-f0-9]{32}$/;
const PROOF_RE = /^[a-f0-9]{64}$/;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const pemBytes = (pem) => Uint8Array.from(atob(String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

/** Closed contribution shapes only: one artifact validated as a single-artifact packet (same rule as lib/fleet-transport.mjs). */
export function validLearningArtifacts(artifacts) {
  return Array.isArray(artifacts) && artifacts.length <= 64 && artifacts.every(artifact => validateClosedPacket({
    schema: 'solomon.fleet-contribution.v1', packetId: 'fp_' + '0'.repeat(32), installationId: 'fi_' + '0'.repeat(32),
    day: '2026-01-01', runtimeVersion: '0.0.0', deviceClass: 'darwin-arm64-8gb', sanitized: true,
    sanitizerVersion: 'fleet-sanitizer-v1', artifacts: [artifact],
  }).ok);
}

/** Sum closed preference counts across valid submissions; keep other closed artifacts once. Output stays closed. */
export function aggregateLearningArtifacts(submissions) {
  const pref = new Map(), others = new Map();
  for (const artifacts of Array.isArray(submissions) ? submissions : []) {
    if (!validLearningArtifacts(artifacts)) continue;
    for (const a of artifacts) {
      if (a.kind === 'preference_stats') {
        for (const p of a.prefs) {
          const k = `${p.pref}:${p.polarity}`;
          pref.set(k, Math.min(20, (pref.get(k) || 0) + p.n));
        }
      } else {
        const k = canonicalJson(a);
        if (!others.has(k)) others.set(k, a);
      }
    }
  }
  const prefs = [...pref.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, 60)
    .map(([k, n]) => { const i = k.lastIndexOf(':'); return { pref: k.slice(0, i), polarity: k.slice(i + 1), n }; });
  const out = [];
  if (prefs.length) out.push({ kind: 'preference_stats', prefs });
  for (const a of others.values()) if (out.length < 64) out.push(a);
  return validLearningArtifacts(out) ? out : [];
}

const INCOMING_KEY_RE = /^incoming\/(fi_[a-f0-9]{32})\/[a-z0-9_.-]{1,80}$/;

/** Scheduled job: aggregate valid closed inputs from incoming/<install>/<id>.json into bundles/<install>.json. */
export async function runLearningAggregation(env) {
  const bucket = env?.FLEET_BUNDLES;
  if (!bucket || typeof bucket.list !== 'function' || typeof bucket.put !== 'function') return { ok: false, reason: 'learning bundle store unavailable' };
  const objects = []; let cursor;
  for (let page = 0; page < 10; page++) {
    const listed = await bucket.list({ prefix: 'incoming/', limit: 1000, ...(cursor ? { cursor } : {}) });
    objects.push(...(Array.isArray(listed?.objects) ? listed.objects : []));
    if (!listed?.truncated || !listed?.cursor) break;
    cursor = listed.cursor;
  }
  objects.length = Math.min(objects.length, 1000);
  const byInstall = new Map();
  for (const obj of objects) {
    const key = String(obj?.key || ''), m = INCOMING_KEY_RE.exec(key);
    if (!m || Number(obj?.size || 0) > MAX_LEARNING_BUNDLE_BODY) continue;
    if (!bucket.get) continue;
    let artifacts;
    try {
      const stored = await bucket.get(key);
      if (!stored || typeof stored.text !== 'function') continue;
      const text = await stored.text();
      if (typeof text !== 'string' || text.length > MAX_LEARNING_BUNDLE_BODY) continue;
      artifacts = JSON.parse(text);
    } catch { continue; }
    if (!validLearningArtifacts(artifacts)) continue;
    const list = byInstall.get(m[1]) || [];
    if (list.length < 200) list.push(artifacts);
    byInstall.set(m[1], list);
  }
  let written = 0;
  for (const [install, submissions] of byInstall) {
    await bucket.put(`bundles/${install}.json`, JSON.stringify(aggregateLearningArtifacts(submissions)));
    written++;
  }
  return { ok: true, incoming: objects.length, bundles: written };
}

/** keyId exactly as the engine computes it (its keyIdOf): km_ + the first 16 hex of sha256(public key PEM). */
export async function keyIdOf(publicKeyPem) { return `km_${(await sha256(String(publicKeyPem).trim())).slice(0, 16)}`; }

/** Sign `value` in `domain` the way the engine verifies it: Ed25519 over "<domain>:<canonical JSON>", base64. */
export async function signFleet(privateKeyPem, domain, value) {
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(privateKeyPem), { name: 'Ed25519' }, false, ['sign']);
  return b64(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(`${domain}:${canonicalJson(value)}`)));
}

async function receipt(env, installationId, packetId, accepted, reasons, now) {
  const unsigned = { packetId, installationId, accepted, reasons, day: now.toISOString().slice(0, 10), keyId: await keyIdOf(env.FLEET_PUBLIC_KEY) };
  return { ...unsigned, signature: await signFleet(env.FLEET_SIGNING_KEY, RECEIPT_DOMAIN, unsigned) };
}

async function readBoundedJson(request,max){
 const reader=request.body?.getReader();if(!reader)throw Error('invalid');const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max)throw Error('too large');chunks.push(value);}}finally{await reader.cancel();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
}
async function coordinate(env,install,proof,operation,packet,authority={},extra={}){
 if(!INSTALL_RE.test(install)||!PROOF_RE.test(proof))return {status:403,error:'bad proof'};
 if(!env.FLEET_COORDINATOR)return {status:503,error:'strongly consistent fleet coordinator unavailable'};
 return env.FLEET_COORDINATOR.getByName(install).operate({install,proofHash:await sha256(proof),operation,packet,authorizationExpiresAt:authority.expiresAt,nonce:authority.nonce,certDigest:authority.certDigest,...extra});
}
export function createFleetWorkerForFixture(certKeyPem){return makeWorker(createFleetConsentAuthorityForFixture(certKeyPem));}
export default makeWorker(createFleetConsentAuthority());
function makeWorker(authorize){return {
  async fetch(request, env, ctx, now = new Date()) {
    const url = new URL(request.url);
    const install = request.headers.get('x-fleet-install') || '', proof = request.headers.get('x-fleet-proof') || '';
    try {
      if (request.method === 'GET' && url.pathname === '/key') return json(200, { keyId: await keyIdOf(env.FLEET_PUBLIC_KEY), publicKeyPem: env.FLEET_PUBLIC_KEY });

      if(request.method==='POST'&&url.pathname==='/challenge'){
        let body;try{body=await readBoundedJson(request,2048);}catch(e){return json(e.message==='too large'?413:400,{error:'invalid challenge body'});}
        if(Object.keys(body).sort().join(',')!=='certDigest,operation,requestHash'||!['contribute','bundle','twin-retain','twin-readback'].includes(body.operation)||![body.requestHash,body.certDigest].every(v=>/^[a-f0-9]{64}$/.test(v||'')))return json(400,{error:'bad challenge'});
        const targetKey=await sha256(String(env.FLEET_PUBLIC_KEY).trim()),nonce=hex(crypto.getRandomValues(new Uint8Array(32)));
        const decision=await coordinate(env,install,proof,'challenge',undefined,{}, {challenge:{...body,targetKey,nonce}});
        return decision.status===200?json(200,{schema:'kingmaker.fleet-challenge/1',audience:'kingmaker.fleet-ingress/1',fleetInstallId:install,...body,targetKey,nonce,expiresAt:decision.expiresAt}):json(decision.status,{error:decision.error});
      }
      if (request.method === 'POST' && url.pathname === '/contribute') {
        const len = Number(request.headers.get('content-length') || 0);
        if (len > MAX_BODY) return json(413, { error: 'too large' });
        const reader=request.body?.getReader();if(!reader)return json(400,{error:'body required'});
        const chunks=[];let size=0;
        try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BODY)return json(413,{error:'too large'});chunks.push(value);}}finally{await reader.cancel();}
        const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}const raw=new TextDecoder().decode(bytes);
        let body; try { body = JSON.parse(raw); } catch { return json(400, { error: 'not json' }); }
        const packet = body?.packet;
        // The proof binds the install: a stranger can't contribute under (or erase) someone else's id.
        if (packet?.installationId !== install) return json(400, { error: 'install mismatch' });
        const verdict=validateReusableSkillPacket(packet);
        if(Object.keys(body||{}).sort().join(',')!=='authorization,packet'||!verdict.ok){
          if(!INSTALL_RE.test(install)||!PROOF_RE.test(proof))return json(403,{error:'bad proof'});
          const packetId=/^fp_[a-f0-9]{32}$/.test(packet?.packetId||'')?packet.packetId:'invalid';
          return json(200,{receipt:await receipt(env,install,packetId,false,['reviewed reusable skill required'],now)});
        }
        let authority;try{authority=await authorize({env,authorization:body.authorization,fleetInstallId:install,proof});}catch{return json(403,{error:'current bound fleet consent required'});}
        const decision=await coordinate(env,install,proof,'contribute',packet,authority,{requestHash:await sha256(canonicalJson(packet)),targetKey:await sha256(String(env.FLEET_PUBLIC_KEY).trim())});
        if(decision.status!==200)return json(decision.status,{error:decision.error});
        return json(200,{receipt:await receipt(env,install,packet.packetId,true,[],now)});
      }
      if(request.method==='POST'&&url.pathname==='/bundle'){
        let body;try{body=await readBoundedJson(request,32768);}catch(e){return json(e.message==='too large'?413:400,{error:'invalid bundle body'});}
        if(Object.keys(body).sort().join(',')!=='authorization,nonce')return json(400,{error:'bad request'});
        const nonce=body.nonce;if(!/^[a-f0-9]{64}$/.test(nonce||''))return json(400,{error:'fresh nonce required'});
        let authority;try{authority=await authorize({env,authorization:body.authorization,fleetInstallId:install,proof});}catch{return json(403,{error:'current bound fleet consent required'});}
        const decision=await coordinate(env,install,proof,'bundle',undefined,authority,{requestHash:await sha256(canonicalJson({nonce})),targetKey:await sha256(String(env.FLEET_PUBLIC_KEY).trim())});if(decision.status!==200)return json(decision.status,{error:decision.error});
        const issuedAt=Date.now(),methods=decision.methods;
        const doc={schema:'kingmaker.fleet-bundle/1',installationId:install,nonce,issuedAt,expiresAt:issuedAt+60000,catalogHash:await sha256(canonicalJson(methods)),methods};
        return json(200,{doc,signature:await signFleet(env.FLEET_SIGNING_KEY,'kingmaker.fleet-bundle/1',doc)});
      }
      if(request.method==='POST'&&url.pathname==='/learning-bundle'){
        if(!env.FLEET_BUNDLES)return json(503,{error:'learning bundle store unavailable'});
        let body;try{body=await readBoundedJson(request,MAX_LEARNING_BUNDLE_BODY);}catch(e){return json(e.message==='too large'?413:400,{error:'invalid learning bundle body'});}
        if(Object.keys(body||{}).sort().join(',')!=='authorization,nonce')return json(400,{error:'bad request'});
        const nonce=body.nonce;if(!/^[a-f0-9]{64}$/.test(nonce||''))return json(400,{error:'fresh nonce required'});
        let authority;try{authority=await authorize({env,authorization:body.authorization,fleetInstallId:install,proof});}catch{return json(403,{error:'current bound fleet consent required'});}
        const decision=await coordinate(env,install,proof,'bundle',undefined,authority,{requestHash:await sha256(canonicalJson({nonce})),targetKey:await sha256(String(env.FLEET_PUBLIC_KEY).trim())});if(decision.status!==200)return json(decision.status,{error:decision.error});
        let artifacts;try{const object=await env.FLEET_BUNDLES.get(`bundles/${install}.json`);if(!object||typeof object.text!=='function')return json(503,{error:'learning bundle unavailable'});const text=await object.text();if(typeof text!=='string'||text.length>MAX_LEARNING_BUNDLE_BODY)return json(503,{error:'learning bundle unavailable'});artifacts=JSON.parse(text);}catch{return json(503,{error:'learning bundle unavailable'});}
        if(!validLearningArtifacts(artifacts))return json(503,{error:'learning bundle unavailable'});
        const issuedAt=Date.now(),doc={schema:LEARNING_BUNDLE_DOMAIN,installationId:install,nonce,issuedAt,expiresAt:issuedAt+60000,bundleHash:await sha256(canonicalJson(artifacts)),artifacts};
        return json(200,{doc,signature:await signFleet(env.FLEET_SIGNING_KEY,LEARNING_BUNDLE_DOMAIN,doc)});
      }
      if (request.method === 'POST' && ['/twin-retain', '/twin-readback'].includes(url.pathname)) {
        const operation = url.pathname.slice(1);
        let body;
        try { body = await readBoundedJson(request, 16384); }
        catch { return json(400, { error: 'invalid twin retention body' }); }
        if (Object.keys(body ?? {}).sort().join(',') !== 'authorization,payload') {
          return json(400, { error: 'invalid twin retention fields' });
        }
        const payload = body.payload;
        const retaining = operation === 'twin-retain';
        if (retaining ? (!validTwinReports(payload)) : (!payload || Object.keys(payload).join(',') !== 'nonce' || !PROOF_RE.test(payload.nonce ?? ''))) {
          return json(400, { error: 'invalid twin retention payload' });
        }
        let authority;
        try { authority = await authorize({ env, authorization: body.authorization, fleetInstallId: install, proof }); }
        catch { return json(403, { error: 'current bound fleet consent required' }); }
        const records = [];
        if (retaining) {
          if (!env.FLEET_MESH?.acceptTwinEgress) return json(503, { error: 'trusted mesh egress authority unavailable' });
          for (const report of payload) {
            const reportSha256 = await sha256(canonicalJson(report));
            const accepted = await env.FLEET_MESH.acceptTwinEgress({ install, report, reportSha256 });
            const item = { report, reportSha256, meshReceipt: accepted?.receiptId };
            if (accepted?.accepted !== true || accepted.reportSha256 !== reportSha256 || !validTwinRetentionRecord(item)) {
              return json(422, { error: 'mesh egress acceptance required', method: report.method });
            }
            records.push(item);
          }
        }
        const decision = await coordinate(env, install, proof, operation, records, authority, {
          requestHash: await sha256(canonicalJson(payload)), targetKey: await sha256(String(env.FLEET_PUBLIC_KEY).trim()),
        });
        if (decision.status !== 200) return json(decision.status, { error: decision.error });
        const doc = { schema: TWIN_RETENTION_DOMAIN, installationId: install, nonce: authority.nonce,
          records: decision.records };
        return json(200, { doc, signature: await signFleet(env.FLEET_SIGNING_KEY, TWIN_RETENTION_DOMAIN, doc) });
      }
      if(request.method==='POST'&&url.pathname==='/forget'){
        const decision=await coordinate(env,install,proof,'forget');
        if(decision.status===200&&env.FLEET_BUNDLES){try{await env.FLEET_BUNDLES.delete(`bundles/${install}.json`);const list=await env.FLEET_BUNDLES.list?.({prefix:`incoming/${install}/`,limit:1000});for(const o of list?.objects||[])await env.FLEET_BUNDLES.delete(o.key);}catch{/* the coordinator erase already succeeded */}}
        return decision.status===200?json(200,{forgotten:true,packets:decision.packets}):json(decision.status,{error:decision.error});
      }

      return json(404, { error: 'not found' });
    } catch (e) {
      return json(500, { error: 'server error' }); // never echo what was sent
    }
  },
  async scheduled(event, env, ctx) { return runLearningAggregation(env); },
};}
