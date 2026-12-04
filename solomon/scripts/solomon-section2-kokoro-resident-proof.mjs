import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createKokoroRunner, readWavToFloat32 } from '../desktop/packaged-speech-runners.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const out=resolve(process.env.SOLOMON_PROOF_DIR || join(root,'.test-runtime/section2-pass2-20260913'));
mkdirSync(out,{recursive:true});
const report={startedAt:new Date().toISOString(),scope:'Actual Kokoro executable through source resident adapter. File synthesis and cancellation only; no microphone, speaker or audible-content proof.',budgets:{coldLoadMs:120000,warmSynthesisMs:5000,cancelMs:500},events:[],turns:[],children:[]};
const sourceMode=process.env.SOLOMON_PROOF_TTS_BACKEND==='source';
const executable=sourceMode?join(root,'.solomon-upstreams/venv-kokoro-onnx/bin/python'):join(root,'desktop/build/voice-runtime/tts/solomon-kokoro-tts/solomon-kokoro-tts');
const entry=join(root,'server/voice-sidecar/kokoro_onnx_tts.py');
report.backend={mode:sourceMode?'source-python':'existing-frozen-executable',executable,args:sourceMode?[entry]:[]};
const save=()=>writeFileSync(join(out,'kokoro-resident.json'),JSON.stringify(report,null,2));
const at=Date.now(); const workers=[];
const runner=createKokoroRunner({
  ttsExecutable:executable,
  ttsModel:join(root,'desktop/build/voice-runtime/models/tts/kokoro-v1.0.onnx'),
  ttsVoices:join(root,'desktop/build/voice-runtime/models/tts/voices-v1.0.bin'),outDir:out,
  loadTimeoutMs:120000,synthTimeoutMs:30000,
  log:(_,event)=>{report.events.push({elapsedMs:Date.now()-at,...event});save();},
  spawn:(file,args,options)=>{
    const proc=spawn(file,sourceMode?[entry,...args]:args,options);workers.push(proc);
    const row={pid:proc.pid};report.children.push(row);save();
    let stderr='';proc.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-16000);writeFileSync(join(out,'kokoro-worker.stderr.log'),stderr);});
    proc.once('exit',(code,signal)=>{Object.assign(row,{exitCode:code,signal,exitedAt:new Date().toISOString()});save();});return proc;
  }
});
const request=(cueId,text)=>({cueId,text,responseId:'resident-proof',sequence:1,voiceAssetId:'af_heart'});
try {
  report.pressureBefore=execFileSync('/usr/sbin/sysctl',['kern.memorystatus_vm_pressure_level','vm.swapusage'],{encoding:'utf8'}).trim();
  let start=Date.now();const warm=await runner.warm();report.coldLoad={...warm,elapsedMs:Date.now()-start};save();
  if(!warm.ok) throw new Error('Kokoro did not become ready within the declared cold-load budget.');
  for(const [i,text] of ['The saved job is ready for review.','The earlier result is retained. The remaining stage needs a check.','I have three records for this project.'].entries()) {
    start=Date.now();const result=await runner.synthesize({request:request(`resident-${i}`,text),generation:1});
    const row={text,ok:result.ok,reason:result.reason,elapsedMs:Date.now()-start,artifact:result.wavPath,timing:result.result?.timing};
    if(result.ok) {
      const wav=readWavToFloat32(result.wavPath);
      const samples=wav.pcm;let squares=0;for(const value of samples)squares+=value*value;
      Object.assign(row,{sampleRate:wav.sampleRate,samples:samples.length,rms:Math.sqrt(squares/samples.length),sha256:createHash('sha256').update(readFileSync(result.wavPath)).digest('hex')});
      row.verified=Number.isFinite(row.rms)&&row.rms>0.001&&samples.length>0;
    }
    row.withinBudget=row.elapsedMs<=report.budgets.warmSynthesisMs;
    report.turns.push(row);save();console.log(`turn ${i}: ${row.ok}, ${row.elapsedMs}ms`);
  }
  const cancelled=runner.synthesize({request:request('cancelled-long','This utterance will be cancelled before completion. '.repeat(12)),generation:1});
  await new Promise(r=>setTimeout(r,150));start=Date.now();runner.cancel(2);
  const cancelledResult=await cancelled;report.cancellation={ok:!cancelledResult.ok,reason:cancelledResult.reason,elapsedMs:Date.now()-start};save();
  const replacementWarmStart=Date.now();const replacementWarm=await runner.warm();
  report.replacementLoad={...replacementWarm,elapsedMs:Date.now()-replacementWarmStart};save();
  if(replacementWarm.ok) {
    start=Date.now();const result=await runner.synthesize({request:request('replacement','The replacement answer is now active.'),generation:2});
    report.replacement={ok:result.ok,reason:result.reason,elapsedMs:Date.now()-start,artifact:result.wavPath};save();
  }
} catch(error) {report.error=String(error);save();}
finally {
  runner.dispose();
  await Promise.all(workers.map(proc=>proc.exitCode!==null||proc.signalCode!==null?Promise.resolve():new Promise(resolve=>{const timer=setTimeout(resolve,5000);proc.once('exit',()=>{clearTimeout(timer);resolve();});})));
  report.childrenExited=report.children.every(row=>row.exitedAt);
  const workerGroups=new Set(report.children.map(row=>row.pid));
  report.remainingWorkerProcesses=execFileSync('/bin/ps',['-axo','pid=,pgid='],{encoding:'utf8'}).trim().split('\n')
    .map(line=>line.trim().split(/\s+/).map(Number)).filter(([pid,group])=>workerGroups.has(group));
  report.status=!report.error&&report.turns.length===3&&report.turns.every(row=>row.ok&&row.verified&&row.withinBudget)&&report.cancellation?.ok&&report.cancellation.elapsedMs<=500&&report.replacement?.ok&&report.childrenExited&&report.remainingWorkerProcesses.length===0?'PASS':'PARTIAL_OR_FAIL';
  report.finishedAt=new Date().toISOString();save();console.log(report.status);
  if(report.status!=='PASS')process.exitCode=1;
}
