import { readGoogleBrowserPages } from './google-browser-bridge.js';
import { parseGithubRead, readGithubWorkspace } from './github-workspace-read.js';
import { acquireSatelliteImagery } from './nasa-satellite-imagery.js';
import { executeDelegationRequest } from './delegation-execute.js';
import { appendLedger } from '../storage/ledger.js';
import { openEngineReporter } from './engine-pane-reporter.js';

export function parseConnectorWorkflow(text: string) {
  // This bounded operations brief is selected only by an explicit read-only request.
  // It does not turn connector content or helper replies into follow-up commands.
  if (!/\bread.only\s+operations\s+brief\b/i.test(text)) return null;
  const github = parseGithubRead(text);
  const google = /\bGoogle Workspace\b/i.test(text);
  const satellite = /\b(?:NASA|satellite imagery)\b/i.test(text);
  const brains = ([['claude',/\bClaude\b/i],['openai',/\bChat\s?GPT\b/i]] as const).filter(([,re])=>re.test(text)).map(([id])=>id);
  if (/\b(delete|merge|push|deploy|create|edit|grant|purchase)\b/i.test(text)) return null;
  return google || github || satellite ? {google,github,satellite,brains} : null;
}
const busy = new Set<string>();
export async function runConnectorWorkflow(tenantId: string,userId:string,plan:NonNullable<ReturnType<typeof parseConnectorWorkflow>>) {
  if (busy.has(tenantId)) throw new Error('OPERATIONS_BRIEF_ALREADY_RUNNING');
  busy.add(tenantId);
  const started = Date.now();
  const reporter = openEngineReporter({engine:'RESEARCH',title:'Read-only operations brief',suffix:String(started)});
  const sections:string[]=[], receipts:string[]=[], status:Record<string,string>={};
  let githubCounts:Record<string,number>={};
  const step = async (name:string,run:()=>Promise<void>)=>{
    reporter.frame(`Reading ${name}. Each result is checked locally; no writes.`);
    try { await run(); } catch { status[name]='FAILED'; sections.push(`${name}: failed; no result assumed.`); }
  };
  try {
    if (plan.google) await step('Google Workspace',async()=>{
      const result=await readGoogleBrowserPages(tenantId,userId,{services:['gmail','drive','calendar'],query:''});
      status.google=result.ok?'READ':'PARTIAL_OR_BLOCKED'; sections.push(result.summary); if(result.receiptId)receipts.push(result.receiptId);
    });
    if(plan.github) await step('GitHub',async()=>{
      const result=await readGithubWorkspace(tenantId,{...plan.github!,detailed:true});
      status.github=result.ok?'READ':'PARTIAL_OR_BLOCKED'; githubCounts=result.counts; sections.push(result.summary); receipts.push(...result.receipts);
    });
    if(plan.satellite) await step('NASA imagery',async()=>{
      const result=await acquireSatelliteImagery({tenantId}); status.satellite=result.cached?'CACHED':'READ'; receipts.push(result.invocationId);
      sections.push(`NASA imagery: ${result.imageryDate}. ${result.cached?'Cached verified image.':'New image acquired.'}\n${result.notice}\nImage: ${result.imageUrl}\nReceipt: ${result.invocationId}`);
    });
    // Only locally constructed enum statuses and numeric counts leave the machine.
    // Private previews, repo text, URLs, names and previous helper outputs are excluded.
    const helperContext = JSON.stringify({connectorStatus:status,repositoryPageCounts:githubCounts});
    for (const brain of plan.brains) await step(brain,async()=>{
      const run=await executeDelegationRequest({tenantId,brain,plan:{
        goal:'Given the connector status and sampled counts below, suggest three read-only follow-up checks. Do not claim account completeness or completed business actions.',
        context:helperContext,acceptanceCriteria:['under 200 words'],constraints:['Advisory only; use no external tools.'],outputContract:'plain text, three short suggestions',escalation:'ABORT',deadlineMs:90000,
      }});
      status[brain]=run.result.output?'REPLY_RECEIVED_ADVISORY':run.result.status;
      if(run.receiptId)receipts.push(run.receiptId);
      sections.push(`${brain==='claude'?'Claude':'ChatGPT'} advisory (not independently fact-checked):\n${run.result.output || run.result.reason}\nLocal checks: ${run.result.status}. Receipt: ${run.receiptId ?? 'none'}.`);
    });
    const ok=Object.values(status).every(s=>['READ','CACHED','REPLY_RECEIVED_ADVISORY'].includes(s));
    const receipt=appendLedger({tenantId,userId,recordType:'ACTION',requestPayload:{action:'connector.operations.brief',selected:{google:plan.google,github:Boolean(plan.github),satellite:plan.satellite,brains:plan.brains}},responsePayload:{ok,status,receipts,elapsedMs:Date.now()-started,privateContentForwarded:false,businessWrites:false}});
    reporter.settle(ok,ok?'Requested reads and helper responses returned. Review the receipts and advisory limits.':'Some requested steps failed. See the partial result and receipts.');
    return {ok,summary:`Read-only operations brief — ${ok?'completed':'partial / failed steps'}.\n\n${sections.join('\n\n')}\n\nOnly connector status and sampled counts were sent to helpers. No business writes. Workflow receipt: ${receipt.id}.`,receiptId:receipt.id,status};
  } finally { busy.delete(tenantId); }
}
