// No app-specific generator template. An owner-selected workflow and a
// separately supplied independent checker define when a build may be kept.
import {generateLocalAppFiles} from './local-app-project-plan.mjs';

const why = {
 'plan-rejected':'The last plan was not valid static source. Return complete per-file code, no placeholders, and keep HTML out of main.js.',
 'build-or-check-rejected':'The last project did not pass build and behavior checks. Build a fresh minimal implementation that fulfills every stated requirement. Prefer direct event listeners and read values fresh when handling an action.',
};
export function createLocalAppBuildSession({workflow,model,generate=generateLocalAppFiles,record=()=>{}}={}){
 if(typeof workflow?.use!=='function'||typeof workflow?.enqueueInstall!=='function'||typeof model!=='string'||typeof generate!=='function')throw Error('local app builder and explicitly configured model required');
 let inFlight=false;
 return async function build({brief,tool,keep=false}={}) {
  if(inFlight)throw Error('a local app build is already running');
  if(typeof brief!=='string'||brief.trim().length<12||Buffer.byteLength(brief)>1050||
     !/^[a-z][a-z0-9-]{0,40}$/.test(tool??''))throw Error('bounded app brief and selected tool required');
  inFlight=true;
  let reason=null;
  try {
   for(let attempt=1;attempt<=2;attempt++){
    let files;
    const task=reason?brief+'\n'+why[reason]:brief;
    try {files=await generate({brief:task,model});}
    catch {reason='plan-rejected';record({attempt,state:reason});continue;}
    let output;
    try {output=await workflow.use(tool,files);}
    catch {reason='build-or-check-rejected';record({attempt,state:reason});continue;}
    // No retry after a successful side effect. A failed Keep must not re-run.
    const save=keep?await workflow.enqueueInstall(output.receipt):null;
    return {state:'verified',attempt,output:output.output,receipt:output.receipt,save};
   }
   return {state:'not-verified',attempts:2,reason};
  } finally { inFlight=false; }
 };
}
