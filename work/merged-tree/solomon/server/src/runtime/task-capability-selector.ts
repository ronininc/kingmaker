import { createHash } from 'node:crypto';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import type { KnowledgeEngineId } from './sovereign-knowledge-base.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { parseOsirisLiveViewIntent } from './osiris-live-view-intent.js';

export const TASK_CAPABILITY_SELECTOR_VERSION = 'solomon-task-capability-selector-v1' as const;

export type TaskVerb = 'ANSWER' | 'RESEARCH' | 'ANALYZE' | 'BUILD' | 'MODIFY' | 'RENDER' | 'SIMULATE' | 'FABRICATE' | 'READ_EXTERNAL' | 'WRITE_EXTERNAL';
export type TaskInputModality = 'TEXT' | 'FILES' | 'IMAGE' | 'AUDIO' | 'LIVE_DATA' | 'REPOSITORY' | 'BUSINESS_DATA' | 'SPATIAL_DATA';
export type TaskOutputModality = 'VOICE' | 'TEXT' | 'EVIDENCE_REPORT' | 'CODE_WORKSPACE' | 'MEDIA_RENDER' | 'INTERACTIVE_MAP' | 'INTERACTIVE_WORLD' | 'PHYSICAL_TWIN' | 'CONNECTOR_RESULT';
export type TaskSideEffectClass = 'NONE' | 'LOCAL_REVERSIBLE' | 'EXTERNAL_WRITE' | 'COMMUNICATION' | 'FINANCIAL';
export type TaskResourceClass = 'LIGHT' | 'STANDARD' | 'HEAVY';

export interface TaskRequirements {
  verbs: TaskVerb[];
  inputs: TaskInputModality[];
  outputs: TaskOutputModality[];
  sideEffect: TaskSideEffectClass;
  resourceClass: TaskResourceClass;
  needsCurrentData: boolean;
  needsIndependentSources: boolean;
  needsRelationshipAnalysis: boolean;
  needsIsolation: boolean;
  requiresConfirmation: boolean;
}

export interface CapabilityMatch {
  id: KnowledgeEngineId;
  role: 'REQUIRED' | 'SUPPORTING';
  score: number;
  reasons: string[];
}

export type TaskToolId = 'google-browser-workspace-read' | 'github-workspace-read' | 'live-weather' | 'live-map' | 'nasa-global-satellite-imagery' | 'osiris-live-intelligence';

export interface ToolMatch {
  id: TaskToolId;
  role: 'REQUIRED' | 'SUPPORTING';
  reason: string;
  readOnly: boolean;
}

export interface TaskSelectionReceipt {
  schemaVersion: typeof TASK_CAPABILITY_SELECTOR_VERSION;
  route: GovernedWorkflowRoute;
  requirements: TaskRequirements;
  selectedEngines: Array<{ id: KnowledgeEngineId; role: 'REQUIRED' | 'SUPPORTING'; reason: string }>;
  selectedTools: ToolMatch[];
  whyNot: Array<{ id: string; reason: string }>;
  digest: string;
}

export interface CloudAssistanceDecision {
  eligible: boolean;
  needSignals: Array<'LOCAL_CONFIDENCE_LOW' | 'LOCAL_CAPACITY_INSUFFICIENT' | 'INDEPENDENT_SOURCES_MISSING'>;
  measuredSignals: number;
  reason: string;
}

const ENGINE_DECLARATIONS: ReadonlyArray<{
  id: KnowledgeEngineId;
  verbs?: TaskVerb[];
  inputs?: TaskInputModality[];
  outputs?: TaskOutputModality[];
  routes?: GovernedWorkflowRoute[];
  supportingOnly?: boolean;
}> = [
  { id:'conductor', routes:['conversation','decision','crm','codegen','fabrication','connector','project','research','question','showcase','create','render','world','introspection','evidence-recall','guarded-mutation','unknown'] },
  { id:'evidence', verbs:['ANSWER','RESEARCH','ANALYZE','READ_EXTERNAL'], inputs:['LIVE_DATA'], outputs:['EVIDENCE_REPORT','CONNECTOR_RESULT'] },
  { id:'codegen', verbs:['BUILD','MODIFY'], outputs:['CODE_WORKSPACE'] },
  { id:'titan', verbs:['RENDER'], outputs:['MEDIA_RENDER','INTERACTIVE_MAP','INTERACTIVE_WORLD'] },
  { id:'fabrication', verbs:['FABRICATE'], outputs:['PHYSICAL_TWIN'] },
  { id:'blender', verbs:['RENDER'], inputs:['SPATIAL_DATA'], outputs:['MEDIA_RENDER'] },
  { id:'godot', verbs:['SIMULATE'], outputs:['INTERACTIVE_WORLD'] },
  { id:'openaleph', verbs:['ANALYZE'], outputs:['EVIDENCE_REPORT'], supportingOnly:true },
  { id:'sandbox', inputs:['FILES','REPOSITORY'], supportingOnly:true },
  { id:'digital-twin', verbs:['SIMULATE','ANALYZE'], outputs:['INTERACTIVE_WORLD','PHYSICAL_TWIN'], supportingOnly:true },
];

const TOOL_IDS: readonly TaskToolId[] = ['google-browser-workspace-read','github-workspace-read','live-weather','live-map','nasa-global-satellite-imagery','osiris-live-intelligence'];

function uniqueSorted<T extends string>(values: T[]): T[] { return [...new Set(values)].sort() as T[]; }
function hasAny<T extends string>(left: readonly T[], right: readonly T[] | undefined): boolean { return Boolean(right?.some(value=>left.includes(value))); }

/** Convert normal operator language into typed work requirements. */
export function deriveTaskRequirements(input: { text:string; route:GovernedWorkflowRoute }): TaskRequirements {
  const text=String(input.text??'').toLowerCase();
  const liveGeographicView = parseOsirisLiveViewIntent(text);
  const verbs:TaskVerb[]=[]; const inputs:TaskInputModality[]=['TEXT']; const outputs:TaskOutputModality[]=[];
  const byRoute:Partial<Record<GovernedWorkflowRoute,{verbs:TaskVerb[];outputs:TaskOutputModality[]}>>={
    conversation:{verbs:['ANSWER'],outputs:['VOICE','TEXT']}, question:{verbs:['ANSWER'],outputs:['VOICE','TEXT']},
    research:{verbs:['RESEARCH','ANALYZE'],outputs:['EVIDENCE_REPORT']}, 'evidence-recall':{verbs:['RESEARCH'],outputs:['EVIDENCE_REPORT']},
    decision:{verbs:['ANALYZE','SIMULATE'],outputs:['EVIDENCE_REPORT']}, project:{verbs:['ANALYZE'],outputs:['TEXT']},
    codegen:{verbs:['BUILD'],outputs:['CODE_WORKSPACE']}, create:{verbs:['BUILD','RENDER'],outputs:['MEDIA_RENDER']},
    render:{verbs:['RENDER'],outputs:['MEDIA_RENDER']}, showcase:{verbs:['RENDER'],outputs:['MEDIA_RENDER']},
    world:{verbs:['SIMULATE','RENDER'],outputs:['INTERACTIVE_WORLD']}, fabrication:{verbs:['FABRICATE','BUILD'],outputs:['PHYSICAL_TWIN']},
    connector:{verbs:['READ_EXTERNAL'],outputs:['CONNECTOR_RESULT']}, crm:{verbs:['READ_EXTERNAL'],outputs:['CONNECTOR_RESULT']},
    'guarded-mutation':{verbs:['WRITE_EXTERNAL'],outputs:['CONNECTOR_RESULT']}, introspection:{verbs:['ANALYZE'],outputs:['TEXT']},
    unknown:{verbs:['ANALYZE'],outputs:['TEXT']},
  };
  const primary=byRoute[input.route]??byRoute.unknown!; verbs.push(...primary.verbs); outputs.push(...primary.outputs);
  const current=/\b(?:current|latest|live|today|now|recent|status|weather|traffic|news|price|schedule)\b/.test(text);
  const externalRead=/\b(?:read|check|inspect|summari[sz]e|research|find|search|look up|list|show)\b/.test(text)&&/\b(?:github|repository|repo|gmail|email|drive|calendar|workspace|account|website|web|online|api|database|discord|youtube|clover)\b/.test(text);
  // Side effects require an operator-shaped outbound verb. Nouns inside a read
  // request ("summarize my email") must never become write authority.
  const imperativePrefix=/^(?:solomon[,\s]+)?(?:please\s+|can you\s+|i (?:want|need) you to\s+)?/i;
  const commandBody=text.replace(imperativePrefix,'');
  const externalWrite=/^(?:send|publish|post|upload|merge|push|deploy|purchase|buy|delete|grant|invite|message|email|transfer|charge|refund|update)\b/.test(commandBody);
  const communication=/^(?:send|publish|post|message|email|reply|invite|advertise|start (?:an? )?campaign)\b/.test(commandBody);
  const financial=/^(?:purchase|buy|sell|charge|refund|transfer|pay|trade)\b/.test(commandBody);
  const build=/\b(?:build|create|make|implement|develop|code|generate|scaffold)\b/.test(text);
  const modify=/\b(?:edit|change|fix|update|refactor|revise|replace|remove|add)\b/.test(text);
  const visual=/\b(?:render|visual|video|image|scene|animation|graphic|3d|model|level|world)\b/.test(text);
  const interactive=/\b(?:interactive|playable|game|physics|simulation|navigate|walkthrough|world)\b/.test(text);
  const geospatial=Boolean(liveGeographicView)||/\b(?:map|location|geospatial|satellite|terrain|earthquake|maritime|ship|port|cctv|road|traffic)\b/.test(text);
  if(externalRead)verbs.push('READ_EXTERNAL'); if(externalWrite)verbs.push('WRITE_EXTERNAL'); if(build)verbs.push('BUILD'); if(modify)verbs.push('MODIFY'); if(visual)verbs.push('RENDER'); if(interactive)verbs.push('SIMULATE');
  if(/\b(?:research|investigate|verify|compare sources?|fact.check)\b/.test(text))verbs.push('RESEARCH');
  if(/\b(?:fabricat|manufactur|cnc|toolpath|3d print|physical part)\w*\b/.test(text))verbs.push('FABRICATE');
  if(current)inputs.push('LIVE_DATA'); if(/\b(?:github|repository|repo|pull request|workflow|source code)\b/.test(text))inputs.push('REPOSITORY');
  if(/\b(?:gmail|email|drive|calendar|workspace|clover|customer|client|crm|business data|account)\b/.test(text))inputs.push('BUSINESS_DATA');
  if(/\b(?:file|document|pdf|spreadsheet|attachment)\b/.test(text))inputs.push('FILES'); if(/\b(?:image|photo|screenshot|picture|camera)\b/.test(text))inputs.push('IMAGE');
  if(/\b(?:voice|audio|microphone|spoken)\b/.test(text))inputs.push('AUDIO'); if(geospatial||visual||interactive)inputs.push('SPATIAL_DATA');
  if(visual&&!outputs.includes('MEDIA_RENDER'))outputs.push('MEDIA_RENDER'); if(interactive)outputs.push('INTERACTIVE_WORLD');
  if(/\b(?:map|satellite|terrain|earthquake|maritime|traffic)\b/.test(text))outputs.push('INTERACTIVE_MAP');
  if(build&&(/\b(?:website|app|api|script|software|code|repo|repository)\b/.test(text)||interactive))outputs.push('CODE_WORKSPACE');
  if((externalRead||externalWrite)&&!outputs.includes('CONNECTOR_RESULT'))outputs.push('CONNECTOR_RESULT');
  if(/\b(?:source|evidence|verify|compare|research|summary|brief|report)\b/.test(text))outputs.push('EVIDENCE_REPORT');
  const sideEffect:TaskSideEffectClass=financial?'FINANCIAL':communication?'COMMUNICATION':externalWrite?'EXTERNAL_WRITE':(build||modify||visual||interactive||verbs.includes('FABRICATE'))?'LOCAL_REVERSIBLE':'NONE';
  const heavy=verbs.includes('FABRICATE')||interactive||/\b(?:4k|photoreal|cinematic|large model|full simulation)\b/.test(text);
  const standard=build||modify||visual||verbs.includes('RESEARCH')||inputs.includes('REPOSITORY');
  const needsIsolation=/\b(?:untrusted|malware|exploit|attack|vulnerability|suspicious|security audit)\b/.test(text);
  const needsIndependentSources=/\b(?:verify|independent|cross.check|compare|trust|prove|evidence)\b/.test(text)||input.route==='research';
  const needsRelationshipAnalysis=/\b(?:investigate|relationship|entity|network|link analysis|ownership graph|connections? between)\b/.test(text);
  return {verbs:uniqueSorted(verbs),inputs:uniqueSorted(inputs),outputs:uniqueSorted(outputs),sideEffect,resourceClass:heavy?'HEAVY':standard?'STANDARD':'LIGHT',needsCurrentData:current,needsIndependentSources,needsRelationshipAnalysis,needsIsolation,requiresConfirmation:['EXTERNAL_WRITE','COMMUNICATION','FINANCIAL'].includes(sideEffect)};
}

export function matchEnginesToTask(requirements:TaskRequirements,route:GovernedWorkflowRoute):CapabilityMatch[]{
  const matches:CapabilityMatch[]=[];
  for(const engine of ENGINE_DECLARATIONS){
    const reasons:string[]=[]; let score=0;
    if(engine.routes?.includes(route)){score+=5;reasons.push(`supports the ${route} route`);} if(hasAny(requirements.verbs,engine.verbs)){score+=4;reasons.push('matches a required task verb');}
    if(hasAny(requirements.inputs,engine.inputs)){score+=2;reasons.push('accepts a required input modality');} if(hasAny(requirements.outputs,engine.outputs)){score+=5;reasons.push('produces a required output modality');}
    if(engine.id==='sandbox'&&requirements.needsIsolation){score+=12;reasons.push('provides required isolation');}
    if(engine.id==='openaleph'&&!requirements.needsRelationshipAnalysis)continue;
    if(engine.id==='openaleph'&&requirements.verbs.includes('ANALYZE')){score+=5;reasons.push('supports required relationship analysis');}
    if(engine.id==='conductor'){matches.push({id:engine.id,role:'REQUIRED',score:100,reasons:['owns selection and governance']});continue;}
    if(score<5)continue;
    matches.push({id:engine.id,role:engine.supportingOnly&&score<10?'SUPPORTING':'REQUIRED',score,reasons});
  }
  return matches.sort((a,b)=>Number(b.role==='REQUIRED')-Number(a.role==='REQUIRED')||b.score-a.score||a.id.localeCompare(b.id));
}

export function selectToolsForTask(requirements:TaskRequirements,textInput:string):ToolMatch[]{
  const text=String(textInput??'').toLowerCase(); const tools:ToolMatch[]=[]; const add=(id:TaskToolId,reason:string,readOnly=true)=>tools.push({id,role:'REQUIRED',reason,readOnly});
  if(requirements.inputs.includes('REPOSITORY')&&requirements.verbs.includes('READ_EXTERNAL'))add('github-workspace-read','The task requires a bounded repository read.');
  if(requirements.inputs.includes('BUSINESS_DATA')&&requirements.verbs.includes('READ_EXTERNAL')&&/\b(?:google|gmail|drive|calendar|workspace)\b/.test(text))add('google-browser-workspace-read','The task requires signed-in Google Workspace data.');
  if(requirements.needsCurrentData&&/\bweather\b/.test(text))add('live-weather','The task requires current weather observations.');
  if(/\b(?:show|open|display|map|directions?|navigate)\b/.test(text)&&/\b(?:map|location|directions?|road|terrain|traffic)\b/.test(text))add('live-map','The task requires an interactive geographic view.');
  if(/\b(?:satellite|nasa|earth imagery|aerial imagery)\b/.test(text))add('nasa-global-satellite-imagery','The task requires dated global satellite imagery.');
  if(requirements.needsCurrentData&&(Boolean(parseOsirisLiveViewIntent(text))||/\b(?:earthquakes?|global incidents?|disasters?|maritime|ships?|ports?|chokepoints?|submarine cables?|undersea cables?|cctv|traffic cameras?|live news)\b/.test(text)))add('osiris-live-intelligence','The task requires current public global-event or infrastructure observations.');
  return tools.sort((a,b)=>a.id.localeCompare(b.id));
}

export function buildTaskSelectionReceipt(input:{text:string;route:GovernedWorkflowRoute;engines:Array<{id:KnowledgeEngineId;role:'REQUIRED'|'SUPPORTING';reason:string}>}):TaskSelectionReceipt{
  const requirements=deriveTaskRequirements({text:input.text,route:input.route}); const selectedTools=selectToolsForTask(requirements,input.text); const selectedIds=new Set<string>([...input.engines.map(engine=>engine.id),...selectedTools.map(tool=>tool.id)]);
  const whyNot=[...ENGINE_DECLARATIONS.filter(item=>!selectedIds.has(item.id)).map(item=>({id:item.id,reason:'Declared capabilities did not match the typed task requirements strongly enough.'})),...TOOL_IDS.filter(id=>!selectedIds.has(id)).map(id=>({id,reason:"The task did not require this tool's data or operation."}))].sort((a,b)=>a.id.localeCompare(b.id));
  const base={schemaVersion:TASK_CAPABILITY_SELECTOR_VERSION,route:input.route,requirements,selectedEngines:input.engines.map(engine=>({id:engine.id,role:engine.role,reason:engine.reason})),selectedTools,whyNot};
  const digest=createHash('sha256').update(canonicalJson(base)).digest('hex'); return {...base,digest};
}

/** Unknown or failed measurements never create permission to send a task away. */
export function decideCloudAssistance(input:{localConfidence:number|null;localCapacitySufficient:boolean|null;independentSourceCount:number|null;independentSourcesRequired:boolean;sensitive:boolean;cloudAvailable:boolean;confidenceFloor?:number}):CloudAssistanceDecision{
  const signals:CloudAssistanceDecision['needSignals']=[]; if(input.localConfidence!==null&&Number.isFinite(input.localConfidence)&&input.localConfidence<(input.confidenceFloor??0.65))signals.push('LOCAL_CONFIDENCE_LOW'); if(input.localCapacitySufficient===false)signals.push('LOCAL_CAPACITY_INSUFFICIENT'); if(input.independentSourcesRequired&&input.independentSourceCount!==null&&input.independentSourceCount<2)signals.push('INDEPENDENT_SOURCES_MISSING');
  if(input.sensitive)return{eligible:false,needSignals:signals,measuredSignals:signals.length,reason:'Sensitive task data is not eligible for automatic cloud egress.'}; if(!input.cloudAvailable)return{eligible:false,needSignals:signals,measuredSignals:signals.length,reason:'No governed cloud helper is available.'}; if(signals.length<2)return{eligible:false,needSignals:signals,measuredSignals:signals.length,reason:'Local-first execution remains authoritative because fewer than two measured need signals support escalation.'}; return{eligible:true,needSignals:signals,measuredSignals:signals.length,reason:'Cloud advice is eligible because at least two measured need signals support it; the result remains advisory until locally checked.'};
}
