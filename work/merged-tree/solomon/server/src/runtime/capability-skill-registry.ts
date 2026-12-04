import { githubReadManifest } from './github-workspace-read.js';
import { randomUUID } from 'node:crypto';
import { nasaImageryManifest } from './nasa-imagery-manifest.js';
import { osirisLiveIntelligenceManifest } from './osiris-live-intelligence-manifest.js';
import { getGovernanceStorage } from '../storage/db.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';

// Open strings are intentional: the registry has no provider, protocol, auth,
// or operation allowlist. A transport driver still has to prove support before
// execution, so extensibility never becomes fake readiness.
export type SkillProtocol = string;
export type SkillAuth = string;
export interface SkillOperation { operationId:string; method:string; pathTemplate:string; mode:'read'|'write'; requiredScopes:string[]; idempotency?:{required:boolean; location:'header'|'body'; field:string}; financialEffect?:'none'|'authorize'|'capture'|'refund'|'void'|'settle'; }
export interface CapabilitySkillManifest {
  schemaVersion:'solomon-capability-skill-v1'; name:string; version:string; description:string;
  provider:string; protocol:SkillProtocol; environment:'sandbox'|'production'; baseUrl:string;
  auth:{type:SkillAuth; credentialReference:string; tokenRefreshRequired:boolean; headerName?:string};
  operations:SkillOperation[]; references:Array<{title:string;url:string;authority:'official'|'operator-supplied'}>;
}
export interface SkillValidation { valid:boolean; blockers:string[]; warnings:string[]; }
type Row={id:string;tenantId:string;manifestJson:string;manifestDigest:string;status:string;validationJson:string;createdAt:string;updatedAt:string;registeredAt:string|null};

const METHODS = new Set(['GET','POST','PUT','PATCH','DELETE']);
const PRIVATE_HOST = /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|.*\.local)$/i;

export function validateCapabilitySkill(manifest: CapabilitySkillManifest): SkillValidation {
  const blockers:string[]=[]; const warnings:string[]=[];
  if (manifest.schemaVersion !== 'solomon-capability-skill-v1') blockers.push('SCHEMA_VERSION_UNSUPPORTED');
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(manifest.name)) blockers.push('INVALID_NAME');
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) blockers.push('INVALID_VERSION');
  if (!/^[a-z][a-z0-9+.-]{1,40}$/i.test(manifest.protocol)) blockers.push('PROTOCOL_INVALID');
  if (!/^[a-z][a-z0-9+._-]{1,40}$/i.test(manifest.auth?.type ?? '')) blockers.push('AUTH_INVALID');
  if (!manifest.auth?.credentialReference?.startsWith('sealed:') && manifest.auth?.type !== 'none') blockers.push('SEALED_CREDENTIAL_REFERENCE_REQUIRED');
  try { const url=new URL(manifest.baseUrl); if(url.protocol!=='https:') blockers.push('HTTPS_REQUIRED'); if(url.username||url.password) blockers.push('INLINE_CREDENTIAL_FORBIDDEN'); if(PRIVATE_HOST.test(url.hostname)) blockers.push('PRIVATE_NETWORK_TARGET_REQUIRES_SEPARATE_HOST_GRANT'); } catch { blockers.push('INVALID_BASE_URL'); }
  const ids=new Set<string>();
  for (const op of manifest.operations ?? []) {
    if (!op.operationId || ids.has(op.operationId)) blockers.push('OPERATION_ID_INVALID_OR_DUPLICATE'); ids.add(op.operationId);
    if (!METHODS.has(op.method)) blockers.push(`METHOD_UNSUPPORTED:${op.operationId}`);
    if (!op.pathTemplate.startsWith('/') || op.pathTemplate.includes('://') || op.pathTemplate.includes('..')) blockers.push(`UNSAFE_PATH:${op.operationId}`);
    if (op.mode==='write' && !op.idempotency?.required) blockers.push(`WRITE_IDEMPOTENCY_REQUIRED:${op.operationId}`);
    if ((op.financialEffect??'none')!=='none' && op.mode!=='write') blockers.push(`FINANCIAL_OPERATION_MUST_BE_WRITE:${op.operationId}`);
  }
  if (!(manifest.operations?.length>0)) blockers.push('OPERATIONS_REQUIRED');
  if (manifest.auth?.type==='none' && manifest.operations?.some(op=>op.mode==='write')) blockers.push('AUTH_REQUIRED_FOR_WRITE');
  if (!(manifest.references?.length>0)) warnings.push('NO_PROVIDER_REFERENCE_ATTACHED');
  return {valid:blockers.length===0,blockers:[...new Set(blockers)],warnings:[...new Set(warnings)]};
}

export function capabilitySkillTemplates(tenantId:string):CapabilitySkillManifest[]{ return [githubReadManifest(tenantId),
  {schemaVersion:'solomon-capability-skill-v1',name:'clover-merchant',version:'1.0.0',description:'Clover merchant data and governed payment operations',provider:'clover',protocol:'rest',environment:'sandbox',baseUrl:'https://apisandbox.dev.clover.com/v3',auth:{type:'oauth2',credentialReference:`sealed:connector/${tenantId}/clover:credential`,tokenRefreshRequired:true},operations:[{operationId:'list-items',method:'GET',pathTemplate:'/merchants/{merchantId}/items',mode:'read',requiredScopes:[]}],references:[{title:'Clover REST API calls',url:'https://docs.clover.com/dev/docs/making-rest-api-calls',authority:'official'},{title:'Clover OAuth',url:'https://docs.clover.com/dev/docs/use-oauth',authority:'official'}]},
  {schemaVersion:'solomon-capability-skill-v1',name:'square-payments',version:'1.0.0',description:'Square data and governed idempotent payment operations',provider:'square',protocol:'rest',environment:'sandbox',baseUrl:'https://connect.squareupsandbox.com/v2',auth:{type:'oauth2',credentialReference:`sealed:connector/${tenantId}/square:credential`,tokenRefreshRequired:true},operations:[{operationId:'list-payments',method:'GET',pathTemplate:'/payments',mode:'read',requiredScopes:['PAYMENTS_READ']},{operationId:'create-payment',method:'POST',pathTemplate:'/payments',mode:'write',requiredScopes:['PAYMENTS_WRITE'],idempotency:{required:true,location:'body',field:'idempotency_key'},financialEffect:'capture'}],references:[{title:'Square REST API',url:'https://developer.squareup.com/docs/build-basics/general-considerations/using-rest-api',authority:'official'},{title:'Square idempotency',url:'https://developer.squareup.com/docs/build-basics/common-api-patterns/idempotency',authority:'official'}]},
  nasaImageryManifest(tenantId),
  osirisLiveIntelligenceManifest(tenantId)
]}

export function generateCapabilitySkill(tenantId:string, input:Partial<CapabilitySkillManifest>&{template?:'clover'|'square'}) {
  const template=input.template ? capabilitySkillTemplates(tenantId).find(x=>x.provider===input.template) : undefined;
  const manifest={...template,...input,auth:{...(template?.auth??{}),...(input.auth??{})},schemaVersion:'solomon-capability-skill-v1'} as CapabilitySkillManifest;
  const validation=validateCapabilitySkill(manifest); const now=new Date().toISOString(); const id=randomUUID(); const digest=sha256(JSON.parse(canonicalJson(manifest)));
  getGovernanceStorage().write('capabilitySkill.generate', (db) => {
    db.prepare('INSERT INTO capability_skills (id,tenantId,name,version,provider,manifestJson,manifestDigest,status,validationJson,createdAt,updatedAt,registeredAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)')
      .run(id,tenantId,manifest.name,manifest.version,manifest.provider,canonicalJson(manifest),digest,'QUARANTINED',canonicalJson(validation),now,now);
  });
  return {
    id,tenantId,manifest,digest,status:'QUARANTINED',validation,
    engineInvocations: [],
    generationMechanism: 'DETERMINISTIC_MANIFEST_ASSEMBLY',
    generatedCodeExecuted:false,
    externalActionTaken:false,
    truthBoundary:'The registry assembled and validated a manifest deterministically. Titan, CodeGen, and Truth Envelope were not invoked.',
  };
}
function expose(row:Row){const manifest=JSON.parse(row.manifestJson) as CapabilitySkillManifest; const digest=sha256(JSON.parse(canonicalJson(manifest))); return {...row,manifest,validation:JSON.parse(row.validationJson),integrityValid:digest===row.manifestDigest,executionEnabled:false,manifestJson:undefined,validationJson:undefined};}
export function getCapabilitySkill(tenantId:string,id:string){return getGovernanceStorage().read('capabilitySkill.get',db=>{const row=db.prepare('SELECT * FROM capability_skills WHERE id=? AND tenantId=?').get(id,tenantId) as unknown as Row|undefined;return row?expose(row):null;});}
export function listCapabilitySkills(tenantId:string){return getGovernanceStorage().read('capabilitySkill.list',db=>(db.prepare('SELECT * FROM capability_skills WHERE tenantId=? ORDER BY updatedAt DESC').all(tenantId) as unknown as Row[]).map(expose));}
export function registerCapabilitySkill(tenantId:string,id:string,operatorConfirmed:boolean){
  if(!operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  return getGovernanceStorage().write('capabilitySkill.register',db=>{const row=db.prepare('SELECT * FROM capability_skills WHERE id=? AND tenantId=?').get(id,tenantId) as unknown as Row|undefined;if(!row)throw new Error('SKILL_NOT_FOUND');const item=expose(row);if(!item.integrityValid)throw new Error('MANIFEST_INTEGRITY_FAILED');const validation=validateCapabilitySkill(item.manifest);if(!validation.valid)throw new Error(`SKILL_VALIDATION_FAILED:${validation.blockers.join(',')}`);const now=new Date().toISOString();db.prepare("UPDATE capability_skills SET status='REGISTERED',validationJson=?,updatedAt=?,registeredAt=? WHERE id=? AND tenantId=?").run(canonicalJson(validation),now,now,id,tenantId);return {...item,status:'REGISTERED',registeredAt:now,validation,executionEnabled:false,executionBoundary:'Registration makes the skill discoverable; each invocation still requires credential, scope, policy, approval, and audit checks.'};});
}
