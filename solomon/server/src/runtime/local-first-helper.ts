import { createHash } from 'node:crypto';
import { appendLedger } from '../storage/ledger.js';
import { runOllamaLocalReasoning, getOllamaLocalProviderStatus, pickBestGeneralModel } from './ollama-local-provider.js';
import type { ComposeTaskPacketInput } from './external-brain-delegation.js';

export interface ScheduledJob { id:string; duration:number; dependencies:string[] }
export function scheduleJobs(jobs:ScheduledJob[]) {
  if (!jobs.length || jobs.length > 64) throw new Error('SCHEDULE_SIZE_INVALID');
  const byId = new Map(jobs.map(j=>[j.id,j]));
  if (byId.size !== jobs.length) throw new Error('SCHEDULE_DUPLICATE_JOB');
  const visiting = new Set<string>();
  const times = new Map<string,{id:string;start:number;finish:number;path:string[]}>();
  const visit = (id:string):{id:string;start:number;finish:number;path:string[]} => {
    if (visiting.has(id)) throw new Error('SCHEDULE_CYCLE');
    if (times.has(id)) return times.get(id)!;
    const job = byId.get(id);
    if (!job || !Number.isFinite(job.duration) || job.duration < 0) throw new Error('SCHEDULE_INVALID_JOB');
    visiting.add(id);
    const parents = job.dependencies.map(visit).sort((a,b)=>b.finish-a.finish);
    const start = parents[0]?.finish ?? 0;
    const result = {id,start,finish:start+job.duration,path:[...(parents[0]?.path ?? []),id]};
    visiting.delete(id); times.set(id,result); return result;
  };
  const rows = jobs.map(j=>visit(j.id));
  const last = [...rows].sort((a,b)=>b.finish-a.finish)[0];
  return {jobs:rows.map(({path,...row})=>row),completion:last.finish,criticalPath:last.path};
}

// Deliberately narrow grammar: no implied resource caps, release times or mixed units.
// Unsupported scheduling language goes to local reasoning, never a fabricated exact schedule.
export function parseSchedule(text:string):ScheduledJob[] | null {
  if (!/unlimited parallel workers/i.test(text) || !/minutes/i.test(text) || /\b(hours|seconds|deadline|release|lag|resource limit|at most|not before)\b/i.test(text)) return null;
  const matches = [...text.matchAll(/\b([A-Z][A-Z0-9_]*) takes (\d+(?:\.\d+)?)(?: minutes)?(?:\s*(?:;|,)?\s*(?:and )?depends on ([A-Z][A-Z0-9_]*(?:(?:,\s*| and )[A-Z][A-Z0-9_]*)*))?/g)];
  if (!matches.length || matches.length !== [...text.matchAll(/\btakes\b/g)].length) return null;
  return matches.map(m=>({id:m[1],duration:Number(m[2]),dependencies:m[3]?.split(/,\s*| and /).filter(Boolean) ?? []}));
}
export interface LocalHelperWork {
  engine:string; status:'VERIFIED'|'DRAFT'|'PARTIAL'|'UNAVAILABLE'; output:string; error?:string;
  receiptId?:string; elapsedMs:number; expectedSchedule?:ReturnType<typeof scheduleJobs>;
  timing?: { loadMs:number; promptMs:number; generationMs:number; tokens:number };
}
/** Reject template-shaped text before it can be presented as completed local work. */
export function localOutputContainsPlaceholders(output:string):boolean {
  const text=String(output ?? '');
  return /\[(?:lead(?:\s+\d+)?|source|name|company|url|website|email|phone|address|insert[^\]]*|your[^\]]*)\]/i.test(text)
    || /\{\{[^{}]{1,80}\}\}/.test(text)
    || /<(?:insert[^>]*|name|company|url|website|email|phone|address)>/i.test(text)
    || /\b(?:TODO|TBD)\b/.test(text);
}
export function localWorkHasCompleteOutput(work?:LocalHelperWork):boolean {
  return Boolean(work?.output.trim()) && !localOutputContainsPlaceholders(work!.output)
    && (work?.status==='VERIFIED' || work?.status==='DRAFT');
}
export async function prepareLocalHelperWork(tenantId:string|undefined, plan:ComposeTaskPacketInput,
  reasoner = runOllamaLocalReasoning):Promise<LocalHelperWork> {
  const start=Date.now();
  let work:LocalHelperWork;
  const parsed = !plan.context?.trim() ? parseSchedule(plan.goal) : null;
  if (parsed) {
    try {
      const schedule=scheduleJobs(parsed);
      work={engine:'local-dependency-scheduler',status:'VERIFIED',output:`Earliest schedule (minutes):\n${schedule.jobs.map(j=>`${j.id}: start ${j.start}, finish ${j.finish}`).join('\n')}\nTotal completion: ${schedule.completion} minutes.\nOne critical path: ${schedule.criticalPath.join(' → ')}.`,elapsedMs:Date.now()-start,expectedSchedule:schedule};
    } catch(error) { work={engine:'local-dependency-scheduler',status:'UNAVAILABLE',output:'',error:String(error),elapsedMs:Date.now()-start}; }
  } else {
    try {
      const installed=await getOllamaLocalProviderStatus({timeoutMs:1500});
      const model=pickBestGeneralModel(installed.models,{sizes:installed.modelSizes});
      if(!model) throw new Error('NO_LOCAL_MODEL_FITS_HOST');
      const local = await reasoner(`Answer the task concisely. Honor the requested format. State missing facts instead of inventing them.\n${JSON.stringify({task:plan.goal,context:plan.context ?? '',constraints:plan.constraints ?? []})}`, {model,timeoutMs:10000,maxTokens:128});
      const hasPlaceholders=localOutputContainsPlaceholders(local.response);
      const status = !local.response.trim() ? 'UNAVAILABLE' : local.ok && local.completion==='complete' && !hasPlaceholders ? 'DRAFT' : 'PARTIAL';
      work={engine:local.model,status,output:local.response,error:local.error ?? (hasPlaceholders?'Local output contains unresolved template placeholders; retain as incomplete.':status==='PARTIAL'?'Local completion was not confirmed; retain as an incomplete draft.':undefined),elapsedMs:Date.now()-start,timing:local.timing};
    } catch(error) { work={engine:'local-reasoning',status:'UNAVAILABLE',output:'',error:error instanceof Error?error.message:String(error),elapsedMs:Date.now()-start}; }
  }
  if (tenantId) work.receiptId=appendLedger({tenantId,userId:'solomon-local-selector',recordType:'ACTION',requestPayload:{action:'local.reasoning.attempt',goalHash:createHash('sha256').update(plan.goal).digest('hex')},responsePayload:{engine:work.engine,status:work.status,elapsedMs:work.elapsedMs,timing:work.timing,outputHash:createHash('sha256').update(work.output).digest('hex'),error:work.error ?? null,cloudCalls:0}}).id;
  return work;
}

/** Cloud answers to supported numerical tasks must match every locally computed field. */
export function verifyScheduleReply(expected:ReturnType<typeof scheduleJobs>, output:string):boolean {
  try {
    const json=JSON.parse(output);
    return json.completion===expected.completion && Array.isArray(json.jobs) && json.jobs.length===expected.jobs.length &&
      expected.jobs.every(row=>json.jobs.some((j:any)=>j.id===row.id && j.start===row.start && j.finish===row.finish)) &&
      JSON.stringify(json.criticalPath)===JSON.stringify(expected.criticalPath);
  } catch {return false;}
}
