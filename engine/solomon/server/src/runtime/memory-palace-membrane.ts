import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import type { EngineInteractionContext } from './engine-knowledge-router.js';
import type { KnowledgeEngineId } from './sovereign-knowledge-base.js';

export const MEMORY_PALACE_DRAWERS = ['conductor','evidence','codegen','titan','fabrication','blender','godot','openaleph','sandbox','digital-twin'] as const satisfies readonly KnowledgeEngineId[];
export type MemoryPalaceDomain = 'SOFTWARE'|'PHYSICAL'|'VISUAL'|'COMMERCE'|'INVESTIGATION'|'LIVE_WORLD'|'GENERAL';

export interface MemoryPalaceMembrane {
  schemaVersion: 'solomon-memory-palace-membrane-v1';
  wing: string;
  room: string;
  domain: MemoryPalaceDomain;
  knowledgeDrawers: KnowledgeEngineId[];
  executionDrawers: KnowledgeEngineId[];
  presentationDrawer: 'titan';
  truthEnvelopeRequired: true;
  evidenceEnvelopeRequired: boolean;
  retrievalTier: 'NONE'|'FOCUSED'|'COMPOSED';
  retrievalBudget: { maxKnowledgeDrawers: number; maxHitsPerDrawer: number; maxPalaceEntries: number; semanticRecall: boolean };
  membranes: Array<'TENANT'|'PROJECT'|'TASK_DOMAIN'|'ENGINE'|'EVIDENCE'|'TRUTH'>;
  excludedDrawers: KnowledgeEngineId[];
  /** Ingested-source rooms (e.g. source:google) also recalled, conductor drawer only, for this question. */
  sourceRooms: string[];
  reason: string;
}

// Ingested sources live in their own rooms so they never crowd a domain room. Each is admitted only
// when the question is about what that source holds. Add a row per ingested source — no other change.
export const MEMORY_PALACE_SOURCE_ROOMS: ReadonlyArray<{ room: string; asks: RegExp }> = [
  {
    room: 'source:google',
    asks: /\b(?:e-?mail(?:s|ed)?|inbox|mail|gmail|messages?|wrote|sent (?:me|us|over)|repl(?:y|ied|ies)|thread|meeting|meet(?:ing)? with|calendar|appointments?|schedul(?:e|ed)|events?|invites?|call with|drive|google doc|docs?|documents?|files?|spreadsheets?|sheets?|shared (?:a |the )?(?:file|doc))\b/,
  },
];

function cleanSegment(value: unknown): string {
  return String(value??'').trim().replace(/[^A-Za-z0-9._:-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,180);
}

export function buildMemoryPalaceMembrane(input:{tenantId:string;query:string;conversationId:string;context?:EngineInteractionContext;directToolResolved?:boolean}):MemoryPalaceMembrane{
  const q=String(input.query??'').toLowerCase();
  const context=input.context??{};
  const software=/\b(?:code|coding|app|software|website|web app|api|script|program|repository|repo|debug|database|cloudflare|frontend|backend|typescript|javascript|python|automation|algorithm|binary search|distributed system|multi[- ]agent)\b/.test(q)
    || /\b(?:write|implement|refactor|test)\s+(?:a\s+|an\s+|the\s+)?(?:function|component|module|service|algorithm)\b/.test(q);
  // A surrounding industry/domain noun is context, not an engine instruction.
  // Prefer the artifact the operator actually asked Solomon to produce. A
  // software artifact stays in the software room unless the request also names
  // a concrete physical deliverable or is solely a physical-process task.
  const physicalProcess=/\b(?:fabricat\w*|manufactur\w*|cad|cnc|toolpath|3d print|material|tolerance|machin\w*)\b/.test(q);
  const physicalDeliverable=/\b(?:fabricat\w*|manufactur\w*|machin\w*|3d print|design|build|create|make)\s+(?:a\s+|an\s+|the\s+)?(?:physical\s+)?(?:part|object|product|assembly|bracket|housing|airframe|device|hardware|prototype)\b/.test(q)
    || /\b(?:cad|toolpath|tolerance|material)\s+(?:for|of|on)\s+(?:a\s+|an\s+|the\s+)?(?:machined\s+|physical\s+|mechanical\s+)?(?:part|assembly|bracket|housing|device|prototype)\b/.test(q);
  const physical=physicalDeliverable||(physicalProcess&&!software);
  const liveWorld=/\b(?:weather|map|directions?|location|nearby|traffic|satellite|terrain|time|date)\b/.test(q);
  const investigation=/\b(?:investigat\w*|relationship|entity|network|case|documents?|sources?|verify|evidence|research|latest|current|news)\b/.test(q);
  const commerce=/\b(?:clover|merchant|pos|inventory|orders?|menu|sales|customer|google sheets?|drive sheet)\b/.test(q);
  const visual=/\b(?:show|display|render|visual|image|video|scene|interactive|dashboard|report|map|animation|game|simulation|3d)\b/.test(q);
  const visualKnowledge=/\b(?:render|visual design|image|video|scene|animation|game|simulation|3d)\b/.test(q);
  const activeKind=String(context.activeSurfaceKind??'').toLowerCase();
  const explicitDomain=software||physical||liveWorld||investigation||commerce||visual;
  const activeMatchesDomain=(software&&/code|app|web|repo/.test(activeKind))
    ||(physical&&/fabric|cad|physical/.test(activeKind))
    ||(liveWorld&&/map|weather|location|time/.test(activeKind))
    ||(investigation&&/evidence|research|investig/.test(activeKind))
    ||(commerce&&/clover|merchant|commerce|sheet/.test(activeKind));
  const continuation=Boolean(context.activeSurfaceKind||context.activeArtifactId)
    && /\b(?:this|that|it|there|here|continue|change|select|zoom|close|done|make it|update it)\b/.test(q)
    && (!explicitDomain||activeMatchesDomain);
  const domain:MemoryPalaceDomain=physical?'PHYSICAL':software?'SOFTWARE':commerce?'COMMERCE':liveWorld?'LIVE_WORLD':investigation?'INVESTIGATION':visual?'VISUAL':'GENERAL';
  const explicitRoom=cleanSegment(context.projectId||context.activeArtifactId||context.projectType);
  const room=explicitRoom?`project:${explicitRoom}`:`domain:${domain.toLowerCase()}`;
  const knowledge=new Set<KnowledgeEngineId>(['conductor']);
  const execution=new Set<KnowledgeEngineId>(['conductor']);
  const evidenceNeeded=/\?|\b(?:who|what|when|where|why|how|which|research|search|verify|current|latest|weather|map|source|evidence)\b/.test(q);
  const sourceRetrievalNeeded=/\b(?:research|search|verify|current|latest|weather|map|source|evidence|news|online|internet)\b/.test(q)||investigation||liveWorld;
  if(evidenceNeeded||investigation||liveWorld) execution.add('evidence');
  if(sourceRetrievalNeeded) knowledge.add('evidence');
  if(software){knowledge.add('codegen');execution.add('codegen');execution.add('sandbox');}
  if(physical){knowledge.add('fabrication');execution.add('fabrication');execution.add('codegen');execution.add('sandbox');}
  if(/\b(?:attack|malware|exploit|vulnerability|untrusted|suspicious|sandbox|security)\b/.test(q)) knowledge.add('sandbox');
  if(investigation){knowledge.add('openaleph');execution.add('openaleph');}
  if(commerce){knowledge.add('digital-twin');execution.add('digital-twin');}
  if(/\b(?:twin|projection|forecast|scenario|what if|simulate)\b/.test(q)){knowledge.add('digital-twin');execution.add('digital-twin');}
  if(visual){execution.add('titan');if(visualKnowledge&&!liveWorld)knowledge.add('titan');}
  if(/\b(?:blender|mesh|rig|procedural geometry|3d model|material shader)\b/.test(q)){knowledge.add('blender');execution.add('blender');}
  if(/\b(?:godot|game|playable|physics|interactive world|simulation)\b/.test(q)){knowledge.add('godot');execution.add('godot');}
  // Active engines may continue only when the utterance actually refers to the
  // active result. This prevents stale UI state from leaking another project's
  // drawers into a fresh question.
  // A referential command may manipulate the active surface through Titan, but
  // that does not itself grant Titan permission to contribute knowledge.
  if(continuation&&context.activeSurfaceKind) execution.add('titan');
  if(continuation) for(const id of context.activeEngineIds??[]) if((MEMORY_PALACE_DRAWERS as readonly string[]).includes(id)){knowledge.add(id as KnowledgeEngineId);execution.add(id as KnowledgeEngineId);}
  const knowledgeDrawers=[...knowledge];
  const executionDrawers=[...execution];
  const excludedDrawers=MEMORY_PALACE_DRAWERS.filter((id)=>!knowledge.has(id));
  const composed=/\b(?:deep research|multi[- ]agent|end[- ]to[- ]end|architecture|migration|migrate|refactor|investigat\w*|compare|whole system|entire system|across (?:the|multiple)|multiple (?:services|engines|systems))\b/.test(q)||q.length>320;
  const retrievalTier=input.directToolResolved?'NONE':composed?'COMPOSED':'FOCUSED';
  const retrievalBudget=retrievalTier==='NONE'
    ? {maxKnowledgeDrawers:0,maxHitsPerDrawer:0,maxPalaceEntries:0,semanticRecall:false}
    : retrievalTier==='COMPOSED'
      ? {maxKnowledgeDrawers:4,maxHitsPerDrawer:2,maxPalaceEntries:8,semanticRecall:true}
      : {maxKnowledgeDrawers:2,maxHitsPerDrawer:1,maxPalaceEntries:3,semanticRecall:true};
  const sourceRooms=retrievalTier==='NONE'?[]:MEMORY_PALACE_SOURCE_ROOMS.filter((s)=>s.asks.test(q)).map((s)=>s.room);
  return {
    schemaVersion:'solomon-memory-palace-membrane-v1',wing:cleanSegment(input.tenantId),room,domain,sourceRooms,
    knowledgeDrawers,executionDrawers,presentationDrawer:'titan',truthEnvelopeRequired:true,evidenceEnvelopeRequired:evidenceNeeded||investigation||liveWorld,
    retrievalTier,retrievalBudget,
    membranes:['TENANT','PROJECT','TASK_DOMAIN','ENGINE','EVIDENCE','TRUTH'],excludedDrawers,
    reason:`The ${domain.toLowerCase()} room admitted ${knowledgeDrawers.join(', ')} knowledge, excluded ${excludedDrawers.join(', ')||'none'}, and assigned a ${retrievalTier.toLowerCase()} retrieval budget before retrieval. Titan remains the shared presentation drawer without automatically reading unrelated visual knowledge.`,
  };
}

export function routeAllowedByPalace(route:GovernedWorkflowRoute,membrane:MemoryPalaceMembrane):boolean{
  const required:Partial<Record<GovernedWorkflowRoute,KnowledgeEngineId>>={codegen:'codegen',fabrication:'fabrication',showcase:'titan',research:'evidence',question:'evidence',decision:'digital-twin',project:'digital-twin'};
  const drawer=required[route];
  // Conversation/connector/CRM are conductor-owned and may proceed without a
  // specialist knowledge drawer. High-contamination routes require admission.
  return !drawer||membrane.executionDrawers.includes(drawer);
}
