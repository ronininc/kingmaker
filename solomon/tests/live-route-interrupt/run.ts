import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main():Promise<void> {
  const dataRoot=mkdtempSync(join(tmpdir(),'solomon-live-route-'));
  process.env.SOLOMON_DATA_DIR=dataRoot;
  const control=await import('../../server/src/runtime/live-task-control.js');
  const routes=await import('../../server/src/runtime/route-dispatch.js');
  const codegen=await import('../../server/src/runtime/codegen-core.js');
  try {
    control.createLiveTaskControl({tenantId:'test',taskId:'research-task',objective:'research the latest news',lane:'evidence'});
    routes.__setResearchEngineForTest((async (...args:unknown[]) => {
      const signal=(args[3] as {signal?:AbortSignal}|undefined)?.signal;
      return await new Promise((resolve,reject)=>{
        if(signal?.aborted) return reject(new Error('aborted'));
        signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
      });
    }) as never);
    const planning=routes.planRoute('research',{tenantId:'test',userId:'operator',conversationId:'conv',liveTaskId:'research-task',transcript:'research the latest news'});
    setTimeout(()=>control.applyLiveDirection({tenantId:'test',taskId:'research-task',instruction:'pause',action:'PAUSE'}),100);
    const research=await planning;
    assert.equal(research.kind,'ANSWER');
    assert.match(research.kind === 'ANSWER' ? research.spoken : '',/paused or stopped/i);

    const stopped=new AbortController(); stopped.abort();
    await assert.rejects(()=>codegen.runGovernedCodeGeneration({tenantId:'test',userId:'operator',prompt:'Build a verified test website',signal:stopped.signal} as never),/LIVE_TASK_INTERRUPTED/);
    console.log('LIVE_ROUTE_INTERRUPT_PASS · operator pause aborts active research and an already-stopped CodeGen request cannot begin');
  } finally {
    routes.__setResearchEngineForTest(null);
    rmSync(dataRoot,{recursive:true,force:true});
  }
}

main().catch((error)=>{console.error(error);process.exitCode=1;});
