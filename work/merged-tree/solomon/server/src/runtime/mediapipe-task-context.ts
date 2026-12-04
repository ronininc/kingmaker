import { existsSync } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline';

export interface CommunicationCues {
  faceDetected:boolean; poseDetected:boolean; handCount:number;
  handsRaised:{left:boolean;right:boolean};
  speakerGeometry:Record<string,unknown>; expressionCues:Record<string,number>;
  identityInferred:false; rawLandmarksReturned:false;
}

export interface MediaPipeTaskContext {
  available:boolean; state:'ANALYZED'|'NO_PERSON_VISIBLE'|'UNAVAILABLE'|'TIMEOUT';
  cues?:CommunicationCues; engine:'MEDIAPIPE_HOLISTIC_LOCAL'; retained:false;
}

type Pending = { resolve:(result:MediaPipeTaskContext)=>void; timer:NodeJS.Timeout };
let child:ChildProcessWithoutNullStreams | null = null;
let lines:Interface | null = null;
const pending = new Map<string,Pending>();

function resourceRoot(): string {
  return String(process.env.SOLOMON_RESOURCE_ROOT || '').trim();
}

function executablePaths() {
  const resources = resourceRoot();
  return {
    python:[process.env.SOLOMON_KNOWLEDGE_PYTHON, resources && join(resources,'knowledge-runtime','venv','bin','python'), resolve(process.cwd(),'desktop/build/knowledge-runtime/venv/bin/python')].map(String).find(existsSync),
    worker:[process.env.SOLOMON_MEDIAPIPE_WORKER, resolve(process.cwd(),'server/voice-sidecar/mediapipe_task_context.py'), resolve(process.cwd(),'voice-sidecar/mediapipe_task_context.py')].map(String).find(existsSync),
    model:[process.env.SOLOMON_MEDIAPIPE_MODEL, resources && join(resources,'knowledge-runtime','models','holistic_landmarker.task'), resolve(process.cwd(),'desktop/build/knowledge-runtime/models/holistic_landmarker.task')].map(String).find(existsSync),
  };
}

function stopWorker() {
  try { lines?.close(); } catch { /* closed */ }
  try { child?.kill('SIGKILL'); } catch { /* closed */ }
  child=null; lines=null;
  for (const [id,item] of pending) { clearTimeout(item.timer); item.resolve({ available:false,state:'UNAVAILABLE',engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false }); pending.delete(id); }
}

function ensureWorker(): ChildProcessWithoutNullStreams | null {
  if (child && !child.killed) return child;
  const paths=executablePaths(); if (!paths.python || !paths.worker || !paths.model) return null;
  const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)));
  safeEnv.SOLOMON_MEDIAPIPE_MODEL=paths.model;
  child=spawn(paths.python,[paths.worker],{env:safeEnv,stdio:['pipe','pipe','pipe'],windowsHide:true});
  lines=createInterface({input:child.stdout});
  lines.on('line',(line)=>{
    try {
      const message=JSON.parse(line) as {id?:string;ok?:boolean;cues?:CommunicationCues};
      const item=message.id ? pending.get(message.id) : undefined; if (!item) return;
      pending.delete(message.id!); clearTimeout(item.timer);
      const cues=message.ok ? message.cues : undefined;
      item.resolve(cues ? {available:true,state:cues.faceDetected||cues.poseDetected?'ANALYZED':'NO_PERSON_VISIBLE',cues,engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false} : {available:false,state:'UNAVAILABLE',engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false});
    } catch { /* invalid worker output is ignored until the bounded timeout */ }
  });
  child.once('error',stopWorker); child.once('close',stopWorker);
  return child;
}

export function mediaPipeStatus() {
  const paths=executablePaths();
  return {installed:Boolean(paths.python&&paths.worker&&paths.model),...paths,mode:'TASK_SCOPED_IN_MEMORY',identityInference:false};
}

export function analyzeCommunicationCues(imageBase64:string, timeoutMs=8_000): Promise<MediaPipeTaskContext> {
  const worker=ensureWorker();
  if (!worker) return Promise.resolve({available:false,state:'UNAVAILABLE',engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false});
  const id=randomUUID();
  return new Promise((resolveResult)=>{
    const timer=setTimeout(()=>{ pending.delete(id); resolveResult({available:false,state:'TIMEOUT',engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false}); },Math.max(1_000,Math.min(15_000,timeoutMs)));
    pending.set(id,{resolve:resolveResult,timer});
    try { worker.stdin.write(`${JSON.stringify({id,imageBase64})}\n`); }
    catch { clearTimeout(timer); pending.delete(id); resolveResult({available:false,state:'UNAVAILABLE',engine:'MEDIAPIPE_HOLISTIC_LOCAL',retained:false}); }
  });
}

export function stopMediaPipeTaskWorkerForTests() { stopWorker(); }
