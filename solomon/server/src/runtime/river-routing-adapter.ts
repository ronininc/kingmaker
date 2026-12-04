import { existsSync } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { listAcceptedRoutingLearning } from '../storage/meta-governance.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';

const MIN_EXAMPLES=24;
type Reply={id:string;ok:boolean;state:string;route?:GovernedWorkflowRoute;probability?:number;margin?:number;validationAccuracy?:number;examples?:number};
type Pending={resolve:(reply:Reply|null)=>void;timer:NodeJS.Timeout};
let child:ChildProcessWithoutNullStreams|null=null; let lines:Interface|null=null; const pending=new Map<string,Pending>(); const readyTenants=new Map<string,{accuracy:number;examples:number}>();

function paths(){const resources=String(process.env.SOLOMON_RESOURCE_ROOT||'').trim();return{
  python:[process.env.SOLOMON_KNOWLEDGE_PYTHON,resources&&join(resources,'knowledge-runtime','venv','bin','python'),resolve(process.cwd(),'desktop/build/knowledge-runtime/venv/bin/python')].map(String).find(existsSync),
  worker:[process.env.SOLOMON_RIVER_WORKER,resolve(process.cwd(),'server/voice-sidecar/river_routing_worker.py'),resolve(process.cwd(),'voice-sidecar/river_routing_worker.py')].map(String).find(existsSync),
};}
function reset(){try{lines?.close();}catch{/*closed*/}try{child?.kill('SIGKILL');}catch{/*closed*/}child=null;lines=null;readyTenants.clear();for(const [id,item] of pending){clearTimeout(item.timer);item.resolve(null);pending.delete(id);}}
function ensure(){if(child&&!child.killed)return child;const available=paths();if(!available.python||!available.worker)return null;const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)));child=spawn(available.python,[available.worker],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});lines=createInterface({input:child.stdout});lines.on('line',(line)=>{try{const reply=JSON.parse(line) as Reply;const item=pending.get(reply.id);if(!item)return;pending.delete(reply.id);clearTimeout(item.timer);item.resolve(reply);}catch{/*bounded timeout*/}});child.once('close',reset);child.once('error',reset);return child;}
function request(message:Record<string,unknown>,timeoutMs:number):Promise<Reply|null>{const process=ensure();if(!process)return Promise.resolve(null);const id=randomUUID();return new Promise((resolveResult)=>{const timer=setTimeout(()=>{pending.delete(id);resolveResult(null);},timeoutMs);pending.set(id,{resolve:resolveResult,timer});try{process.stdin.write(`${JSON.stringify({...message,id})}\n`);}catch{clearTimeout(timer);pending.delete(id);resolveResult(null);}});}
function examples(tenantId:string){return listAcceptedRoutingLearning(tenantId,500).reverse().flatMap((record)=>{try{const value=JSON.parse(record.payloadJson||'{}') as {transcript?:string;route?:GovernedWorkflowRoute};return value.transcript&&value.route?[{text:value.transcript,route:value.route}]:[];}catch{return[];}});}

export function riverRoutingStatus(tenantId?:string){const available=paths();return{installed:Boolean(available.python&&available.worker),minimumVerifiedExamples:MIN_EXAMPLES,tenant:tenantId?readyTenants.get(tenantId)??null:null,authority:'OBSERVATION_ONLY',hotPathStartsWorker:false};}

/** Refresh happens after a verified turn and is never awaited by that turn. */
export async function refreshRiverRoutingChallenger(tenantId:string){const rows=examples(tenantId);const routeCount=new Set(rows.map((row)=>row.route)).size;if(rows.length<MIN_EXAMPLES||routeCount<3)return{state:'TELEMETRY_INSUFFICIENT',examples:rows.length,routeCount};const reply=await request({kind:'refresh',tenantId,examples:rows},30_000);if(reply?.state==='READY')readyTenants.set(tenantId,{accuracy:Number(reply.validationAccuracy||0),examples:Number(reply.examples||rows.length)});else readyTenants.delete(tenantId);return reply??{state:'UNAVAILABLE'};}

/** A cached, held-out-validated challenger may nominate a route. It cannot
 * authorize, execute, or override deterministic tools and policy. */
export async function predictRiverRoute(tenantId:string,text:string){if(!readyTenants.has(tenantId)||!child)return null;const reply=await request({kind:'predict',tenantId,text},150);if(!reply||reply.state!=='PREDICTED'||Number(reply.probability||0)<0.5||Number(reply.margin||0)<0.15)return null;return{route:reply.route!,subject:'GENERAL' as const,confidence:Math.min(0.9,Number(reply.probability)),modelId:'river-online-logistic-routing-v1',validationReceipt:`receipt:river-routing-v1:heldout=${Number(reply.validationAccuracy||0).toFixed(3)}:examples=${reply.examples}`};}

export function stopRiverRoutingWorkerForTests(){reset();}
