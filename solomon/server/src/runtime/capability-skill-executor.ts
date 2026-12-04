import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getNetworkPolicyMode } from './network-policy.js';
import { pinnedFetchAcrossAddresses } from './pinned-http.js';
import { getGovernanceStorage } from '../storage/db.js';
import { readManagedSecret } from './control-plane/secrets-layer.js';
import { sharedConnectorPermissionGrantRuntime } from './connector-permission-grants.js';
import { getCapabilitySkill, type CapabilitySkillManifest, type SkillOperation } from './capability-skill-registry.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';

type CredentialRow={credentialReference:string;scopesJson:string;status:string};
type TransportResult={status:number;body:unknown;headers?:Record<string,string>};
type Transport=(request:{url:string;method:string;headers:Record<string,string>;body?:string;signal:AbortSignal})=>Promise<TransportResult>;
const SUPPORTED_PROTOCOLS=new Set(['rest','graphql','custom-http']);
const now=()=>new Date().toISOString();

function secretParts(reference:string){const match=/^sealed:(.+):([^:]+)$/.exec(reference);if(!match)throw new Error('INVALID_SEALED_CREDENTIAL_REFERENCE');return {scope:match[1],secretType:match[2]};}
function operation(manifest:CapabilitySkillManifest,id:string){const found=manifest.operations.find(op=>op.operationId===id);if(!found)throw new Error('OPERATION_NOT_FOUND');return found;}
function renderPath(template:string,params:Record<string,unknown>){return template.replace(/\{([A-Za-z0-9_]+)\}/g,(_,key)=>{if(params[key]===undefined)throw new Error(`PATH_PARAMETER_REQUIRED:${key}`);return encodeURIComponent(String(params[key]));});}
// Every capability request identifies itself. GitHub's REST API answers 403 ("Please make sure your request
// has a User-Agent header") to a request without one, which made every GitHub read fail — the public-repo
// read of paperclipai/paperclip returned HTTP 403 while the identical request with a User-Agent returned 200.
export const CAPABILITY_SKILL_USER_AGENT = 'Solomon-Capability-Skill/1.0';
function authHeaders(manifest:CapabilitySkillManifest,clearText:string){const headers:Record<string,string>={'accept':'application/json','user-agent':CAPABILITY_SKILL_USER_AGENT};if(manifest.auth.type==='none')return headers;if(manifest.auth.type==='oauth2'||manifest.auth.type==='bearer')headers.authorization=`Bearer ${clearText}`;else if(manifest.auth.type==='basic')headers.authorization=`Basic ${Buffer.from(clearText).toString('base64')}`;else if(manifest.auth.type==='api-key')headers[manifest.auth.headerName??'x-api-key']=clearText;else throw new Error(`TRANSPORT_AUTH_DRIVER_UNAVAILABLE:${manifest.auth.type}`);return headers;}
function privateAddress(address:string){if(isIP(address)===4){const [a,b]=address.split('.').map(Number);return a===10||a===127||a===0||(a===169&&b===254)||(a===192&&b===168)||(a===172&&b>=16&&b<=31);}const value=address.toLowerCase();return value==='::1'||value==='::'||value.startsWith('fc')||value.startsWith('fd')||value.startsWith('fe8')||value.startsWith('fe9')||value.startsWith('fea')||value.startsWith('feb');}
// Audit A4: the old path resolved+screened the hostname, then called fetch(hostname), which lets
// undici RE-RESOLVE DNS with no socket pin — a rebind between the check and the connect (TOCTOU)
// could deliver this request, WITH its provider credential attached, to an internal target.
// Fix: screen EVERY resolved address (fail closed on the whole name), then hand the validated
// addresses to the shared pinned-http core, which connects ONLY to a pinned address, uses a fresh
// single-use agent, checks TLS against the real hostname, and never follows a redirect.
//
// Reliability (2026-09-07): a single pinned Cloudflare anycast IP occasionally accepts TLS, takes
// the request in full, then never returns the HTTP response (an intermittent, per-endpoint TTFB
// stall); with no timeout of its own the old transport hung until the caller's 15s AbortController
// fired as a bare "ABORTED". pinnedFetchAcrossAddresses gives each edge a short TTFB timeout and
// fails over to the next screened edge on a pre-response stall (the last edge keeps the whole
// remaining budget so a legitimately slow endpoint still completes). Retrying is safe: a pre-header
// stall almost certainly never reached origin, and writes carry a mandatory idempotency key, so a
// re-send cannot double-apply. See pinned-http.ts.
export const ATTEMPT_TIMEOUT_MS = 6_000;
// Just under invokeCapabilitySkill's 15s AbortController so the transport surfaces its own
// diagnostic DEADLINE_EXCEEDED/TTFB_TIMEOUT before the outer abort fires as a bare cancellation.
const TRANSPORT_TOTAL_BUDGET_MS = 14_000;
export async function nativeTransport(req: Parameters<Transport>[0]): Promise<TransportResult> {
  const target = new URL(req.url);
  // Offline / restricted-network mode blocks ALL provider egress (preserved from the osiris branch — #203's
  // shared transport does not itself check policy, and native-web-fetch enforces it in its own lane).
  if (getNetworkPolicyMode() !== 'STANDARD') throw new Error('EXTERNAL_NETWORK_DISABLED');
  const resolved = await lookup(target.hostname, { all: true, verbatim: true });
  if (!resolved.length || resolved.some((item) => privateAddress(item.address))) throw new Error('PRIVATE_NETWORK_TARGET_BLOCKED');
  const result = await pinnedFetchAcrossAddresses({
    addresses: resolved.map((a) => ({ address: a.address, family: a.family })),
    url: target,
    method: req.method,
    headers: { ...req.headers },
    body: req.body,
    signal: req.signal,
    maxBytes: 2_000_000,
    shortIdleMs: ATTEMPT_TIMEOUT_MS,
    totalDeadlineMs: TRANSPORT_TOTAL_BUDGET_MS,
  });
  if (result.truncated) throw new Error('PROVIDER_RESPONSE_TOO_LARGE');
  const text = result.bodyBuffer.toString('utf8');
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* non-JSON body stays text */ }
  return { status: result.status, body, headers: { 'content-type': String(result.headers['content-type'] ?? '') } };
}

export function bindCapabilitySkillCredential(input:{tenantId:string;skillId:string;credentialReference:string;scopes:string[];operatorConfirmed:boolean}){
  if(!input.operatorConfirmed)throw new Error('OPERATOR_CONFIRMATION_REQUIRED');const skill=getCapabilitySkill(input.tenantId,input.skillId);if(!skill||skill.status!=='REGISTERED')throw new Error('REGISTERED_SKILL_REQUIRED');if(skill.manifest.auth.credentialReference!==input.credentialReference)throw new Error('CREDENTIAL_REFERENCE_MISMATCH');const parts=secretParts(input.credentialReference);readManagedSecret({...parts,actorId:'capability-skill-bind-proof'});const timestamp=now();
  return getGovernanceStorage().write('capabilitySkill.bindCredential',db=>{db.prepare(`INSERT INTO capability_skill_credentials (id,tenantId,skillId,credentialReference,scopesJson,status,verifiedAt,updatedAt) VALUES (?,?,?,?,?,'VERIFIED',?,?) ON CONFLICT(tenantId,skillId) DO UPDATE SET credentialReference=excluded.credentialReference,scopesJson=excluded.scopesJson,status='VERIFIED',verifiedAt=excluded.verifiedAt,updatedAt=excluded.updatedAt`).run(randomUUID(),input.tenantId,input.skillId,input.credentialReference,canonicalJson([...new Set(input.scopes)]),timestamp,timestamp);return {skillId:input.skillId,status:'VERIFIED',scopes:[...new Set(input.scopes)],secretReturned:false,externalActionTaken:false};});
}

export async function invokeCapabilitySkill(input:{tenantId:string;skillId:string;operationId:string;pathParams?:Record<string,unknown>;query?:Record<string,string|number|boolean>;body?:unknown;idempotencyKey?:string;operatorConfirmed?:boolean},transport:Transport=nativeTransport){
  const skill=getCapabilitySkill(input.tenantId,input.skillId);if(!skill||skill.status!=='REGISTERED'||!skill.integrityValid)throw new Error('REGISTERED_INTEGRITY_VALID_SKILL_REQUIRED');const manifest=skill.manifest;const op=operation(manifest,input.operationId);if(!SUPPORTED_PROTOCOLS.has(manifest.protocol))throw new Error(`TRANSPORT_DRIVER_UNAVAILABLE:${manifest.protocol}`);if(op.mode==='write'&&!input.operatorConfirmed)throw new Error('WRITE_OPERATOR_CONFIRMATION_REQUIRED');if(op.mode==='write'&&!input.idempotencyKey)throw new Error('WRITE_IDEMPOTENCY_KEY_REQUIRED');if(manifest.environment==='production'&&(op.financialEffect??'none')!=='none')throw new Error('PRODUCTION_FINANCIAL_AUTHORITY_NOT_PROVEN');
  const suppliedIdempotencyKey=input.idempotencyKey;if(suppliedIdempotencyKey){const duplicate=getGovernanceStorage().read('capabilitySkill.idempotencyCheck',db=>db.prepare('SELECT id,state FROM capability_skill_invocations WHERE tenantId=? AND skillId=? AND operationId=? AND idempotencyKey=?').get(input.tenantId,input.skillId,input.operationId,suppliedIdempotencyKey));if(duplicate)throw new Error('IDEMPOTENCY_KEY_ALREADY_USED');}
  // KEYLESS READ: a manifest that declares auth type 'none' has no secret to bind — its
  // credentialReference is a placeholder (`…:unused`) that bindCapabilitySkillCredential can
  // never verify, so requiring a binding made every public read (NASA GIBS, OSIRIS feeds)
  // unreachable. Exempt ONLY an unscoped READ on a keyless manifest; a write, or any op that
  // declares scopes, still needs a VERIFIED binding. Every other gate below still applies.
  const keylessRead=manifest.auth.type==='none'&&op.mode==='read'&&op.requiredScopes.length===0;
  const binding=keylessRead?null:getGovernanceStorage().read('capabilitySkill.credential',db=>db.prepare("SELECT credentialReference,scopesJson,status FROM capability_skill_credentials WHERE tenantId=? AND skillId=?").get(input.tenantId,input.skillId) as unknown as CredentialRow|undefined);if(!keylessRead){if(!binding||binding.status!=='VERIFIED')throw new Error('VERIFIED_CREDENTIAL_BINDING_REQUIRED');const scopes=JSON.parse(binding.scopesJson) as string[];const missing=op.requiredScopes.filter(scope=>!scopes.includes(scope));if(missing.length)throw new Error(`CREDENTIAL_SCOPE_MISSING:${missing.join(',')}`);}
  const grant=sharedConnectorPermissionGrantRuntime.check({tenantId:input.tenantId,connectorId:manifest.name,requestedScope:op.mode==='write'?'connector_write':'connector_read',consume:true});if(!grant.granted&&grant.status!=='none')throw new Error(`CONNECTOR_PERMISSION_${grant.status.toUpperCase()}`);
  const secret=binding?readManagedSecret({...secretParts(binding.credentialReference),actorId:`capability-skill:${manifest.name}:${op.operationId}`}):{clearText:''};const path=renderPath(op.pathTemplate,input.pathParams??{});const url=new URL(path,manifest.baseUrl.endsWith('/')?manifest.baseUrl:`${manifest.baseUrl}/`);for(const [key,value] of Object.entries(input.query??{}))url.searchParams.set(key,String(value));const headers=authHeaders(manifest,secret.clearText);let body=input.body===undefined?undefined:canonicalJson(input.body);if(body)headers['content-type']='application/json';if(op.mode==='write'&&op.idempotency){if(op.idempotency.location==='header')headers[op.idempotency.field]=input.idempotencyKey!;else{const parsed=(input.body&&typeof input.body==='object'?input.body:{}) as Record<string,unknown>;body=canonicalJson({...parsed,[op.idempotency.field]:input.idempotencyKey});headers['content-type']='application/json';}}
  const id=randomUUID(),created=now(),requestDigest=sha256({skillId:input.skillId,operationId:input.operationId,url:url.toString(),body:body??null,idempotencyKey:input.idempotencyKey??null});getGovernanceStorage().write('capabilitySkill.invoke.start',(db)=>{db.prepare(`INSERT INTO capability_skill_invocations (id,tenantId,skillId,operationId,state,requestDigest,responseDigest,httpStatus,idempotencyKey,externalActionTaken,summary,createdAt,updatedAt,externalActionStatus) VALUES (?,?,?,?,? ,?,NULL,NULL,?,0,?,?,?,'NOT_ATTEMPTED')`).run(id,input.tenantId,input.skillId,input.operationId,'EXECUTING',requestDigest,input.idempotencyKey??null,'Invocation admitted; transport pending.',created,created);});
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15_000);try{const result=await transport({url:url.toString(),method:op.method,headers,body,signal:controller.signal});const success=result.status>=200&&result.status<300;const updated=now(),responseDigest=sha256(result.body);getGovernanceStorage().write('capabilitySkill.invoke.finish',(db)=>{db.prepare("UPDATE capability_skill_invocations SET state=?,responseDigest=?,httpStatus=?,externalActionTaken=1,externalActionStatus='ATTEMPTED_CONFIRMED',summary=?,updatedAt=? WHERE id=? AND tenantId=?").run(success?'SUCCEEDED':'PROVIDER_REJECTED',responseDigest,result.status,success?'Provider accepted invocation.':'Provider rejected invocation.',updated,id,input.tenantId);});return {invocationId:id,state:success?'SUCCEEDED':'PROVIDER_REJECTED',httpStatus:result.status,response:result.body,externalActionTaken:true,externalActionStatus:'ATTEMPTED_CONFIRMED',responseDigest,secretReturned:false};}catch(error){const updated=now();getGovernanceStorage().write('capabilitySkill.invoke.fail',(db)=>{db.prepare("UPDATE capability_skill_invocations SET state='TRANSPORT_OUTCOME_UNKNOWN',externalActionStatus='OUTCOME_UNKNOWN',summary=?,updatedAt=? WHERE id=? AND tenantId=?").run(error instanceof Error?error.message:'TRANSPORT_FAILED',updated,id,input.tenantId);});throw error;}finally{clearTimeout(timer);}
}

export function listCapabilitySkillInvocations(tenantId:string,skillId?:string){return getGovernanceStorage().read('capabilitySkill.invocations',db=>(skillId?db.prepare('SELECT * FROM capability_skill_invocations WHERE tenantId=? AND skillId=? ORDER BY createdAt DESC').all(tenantId,skillId):db.prepare('SELECT * FROM capability_skill_invocations WHERE tenantId=? ORDER BY createdAt DESC').all(tenantId)));}
