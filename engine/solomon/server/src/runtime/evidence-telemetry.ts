import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getGovernanceStorage, withGovernedMutation } from '../storage/db.js';

export const EVIDENCE_TELEMETRY_VERSION = 'solomon-otel-evidence-v1' as const;

export interface EvidenceTraceContext {
  enabled: boolean;
  traceId: string | null;
  spanId: string | null;
  state: 'RECORDED' | 'RUNTIME_UNAVAILABLE';
}

export interface EvidenceSpanRecord {
  id: string;
  tenantId: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  engine: string;
  evidencePacketId: string | null;
  statusCode: number;
  statusMessage: string | null;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
}

type OTelRuntime = {
  api: { SpanStatusCode: { OK:number; ERROR:number } };
  provider: { getTracer(name:string,version:string): { startSpan(name:string,options:{attributes:Record<string,string|number|boolean>}): any }; forceFlush():Promise<void> };
};

let runtime: OTelRuntime | null | undefined;
let schemaReady = false;

function evaluationRoots(): string[] {
  const resources = String(process.env.SOLOMON_RESOURCES_PATH ?? '').trim();
  return [
    process.env.SOLOMON_EVALUATION_RUNTIME_ROOT,
    resources && join(resources,'evaluation-runtime'),
    resolve(process.cwd(),'desktop/build/evaluation-runtime'),
    resolve(process.cwd(),'../desktop/build/evaluation-runtime'),
  ].map(String).filter(Boolean);
}

export function evaluationRuntimeRoot(): string | null {
  return evaluationRoots().find((root) => existsSync(join(root,'solomon-evaluation-runtime.json')) && existsSync(join(root,'node_modules'))) ?? null;
}

function scalarAttributes(attributes: Record<string, unknown>): Record<string,string|number|boolean> {
  const result: Record<string,string|number|boolean> = {};
  for (const [key,value] of Object.entries(attributes)) {
    if (!/^(?:solomon|engine|evidence|browser|website)\.[a-z0-9_.-]{1,80}$/i.test(key)) continue;
    if (typeof value === 'string') result[key]=value.slice(0,500);
    else if (typeof value === 'number' && Number.isFinite(value)) result[key]=value;
    else if (typeof value === 'boolean') result[key]=value;
  }
  return result;
}

function isoFromHrTime(value: [number,number]): string {
  return new Date(value[0]*1000+Math.floor(value[1]/1_000_000)).toISOString();
}

function ensureSchema(): void {
  if (schemaReady) return;
  withGovernedMutation({tenantId:'system',userId:'evidence-telemetry',mutationType:'evidenceTelemetry.initialize',entityType:'evidence_telemetry_schema',entityId:EVIDENCE_TELEMETRY_VERSION,operation:'evidenceTelemetry.initialize',payload:{schemaVersion:EVIDENCE_TELEMETRY_VERSION}},(db)=>db.exec(`
    CREATE TABLE IF NOT EXISTS evidence_trace_spans (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, traceId TEXT NOT NULL, spanId TEXT NOT NULL,
      parentSpanId TEXT, name TEXT NOT NULL, engine TEXT NOT NULL, evidencePacketId TEXT,
      statusCode INTEGER NOT NULL, statusMessage TEXT, startedAt TEXT NOT NULL, endedAt TEXT NOT NULL,
      durationMs REAL NOT NULL, attributesJson TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_evidence_trace_tenant_trace ON evidence_trace_spans(tenantId,traceId,startedAt);
    CREATE INDEX IF NOT EXISTS idx_evidence_trace_packet ON evidence_trace_spans(tenantId,evidencePacketId,startedAt);
  `));
  schemaReady=true;
}

function persistReadableSpans(spans:any[]): void {
  const normalized=spans.flatMap((span):EvidenceSpanRecord[]=>{
    const attributes=scalarAttributes(span.attributes ?? {});
    const tenantId=String(attributes['solomon.tenant_id']??'').trim();
    if(!tenantId) return [];
    const context=span.spanContext();
    const durationMs=Number(span.duration?.[0]??0)*1000+Number(span.duration?.[1]??0)/1_000_000;
    return [{
      id:`otel:${context.traceId}:${context.spanId}`,tenantId,traceId:String(context.traceId),spanId:String(context.spanId),
      parentSpanId:span.parentSpanContext?.spanId?String(span.parentSpanContext.spanId):null,
      name:String(span.name).slice(0,240),engine:String(attributes['engine.id']??'conductor').slice(0,120),
      evidencePacketId:attributes['evidence.packet_id']?String(attributes['evidence.packet_id']):null,
      statusCode:Number(span.status?.code??0),statusMessage:span.status?.message?String(span.status.message).slice(0,500):null,
      startedAt:isoFromHrTime(span.startTime),endedAt:isoFromHrTime(span.endTime),durationMs:Number(durationMs.toFixed(3)),attributes,
    }];
  });
  if(!normalized.length) return;
  ensureSchema();
  for(const record of normalized) withGovernedMutation({tenantId:record.tenantId,userId:'evidence-telemetry',mutationType:'evidenceTelemetry.persistSpan',entityType:'evidence_trace_span',entityId:record.id,operation:'evidenceTelemetry.persistSpan',payload:{traceId:record.traceId,spanId:record.spanId,name:record.name,engine:record.engine,evidencePacketId:record.evidencePacketId}},(db)=>db.prepare(`
    INSERT OR REPLACE INTO evidence_trace_spans
    (id,tenantId,traceId,spanId,parentSpanId,name,engine,evidencePacketId,statusCode,statusMessage,startedAt,endedAt,durationMs,attributesJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(record.id,record.tenantId,record.traceId,record.spanId,record.parentSpanId,record.name,record.engine,record.evidencePacketId,record.statusCode,record.statusMessage,record.startedAt,record.endedAt,record.durationMs,JSON.stringify(record.attributes),new Date().toISOString()));
}

function loadRuntime(): OTelRuntime | null {
  if(runtime!==undefined) return runtime;
  const root=evaluationRuntimeRoot();
  if(!root){runtime=null;return null;}
  try{
    const require=createRequire(join(root,'package.json'));
    const api=require('@opentelemetry/api');
    const sdk=require('@opentelemetry/sdk-trace-base');
    const exporter={export:(spans:any[],done:(result:{code:number})=>void)=>{try{persistReadableSpans(spans);done({code:0});}catch{done({code:1});}},shutdown:async()=>{},forceFlush:async()=>{}};
    const processor=new sdk.SimpleSpanProcessor(exporter);
    const provider=new sdk.BasicTracerProvider({spanProcessors:[processor]});
    runtime={api,provider};
    return runtime;
  }catch{runtime=null;return null;}
}

export function evidenceTelemetryStatus(): { state:'AVAILABLE'|'UNAVAILABLE'; root:string|null; exporter:'SOLOMON_EVIDENCE_PACKET_STORE'; remoteCollector:false } {
  const root=evaluationRuntimeRoot();
  return {state:root&&loadRuntime()?'AVAILABLE':'UNAVAILABLE',root,exporter:'SOLOMON_EVIDENCE_PACKET_STORE',remoteCollector:false};
}

export async function withEvidenceSpan<T>(input:{tenantId:string;name:string;engine:string;attributes?:Record<string,unknown>},operation:(trace:EvidenceTraceContext)=>Promise<T>):Promise<T>{
  const loaded=loadRuntime();
  if(!loaded) return operation({enabled:false,traceId:null,spanId:null,state:'RUNTIME_UNAVAILABLE'});
  const tracer=loaded.provider.getTracer('solomon-evidence',EVIDENCE_TELEMETRY_VERSION);
  const span=tracer.startSpan(input.name,{attributes:scalarAttributes({'solomon.tenant_id':input.tenantId,'engine.id':input.engine,...input.attributes})});
  const context=span.spanContext();
  const trace:EvidenceTraceContext={enabled:true,traceId:context.traceId,spanId:context.spanId,state:'RECORDED'};
  try{
    const result=await operation(trace);
    if(result&&typeof result==='object'){
      const packet=(result as Record<string,unknown>).evidencePacketId??(result as Record<string,unknown>).conclusion_id;
      if(packet) span.setAttribute('evidence.packet_id',String(packet).slice(0,500));
    }
    span.setStatus({code:loaded.api.SpanStatusCode.OK});
    return result;
  }catch(error){span.setStatus({code:loaded.api.SpanStatusCode.ERROR,message:error instanceof Error?error.message.slice(0,500):String(error).slice(0,500)});throw error;}
  finally{span.end();await loaded.provider.forceFlush();}
}

export function listEvidenceTraceSpans(tenantId:string,traceId?:string,limit=100):EvidenceSpanRecord[]{
  ensureSchema();
  const bounded=Math.max(1,Math.min(500,Math.trunc(limit)));
  const rows=getGovernanceStorage().read('evidenceTelemetry.list',(db)=>traceId
    ? db.prepare('SELECT * FROM evidence_trace_spans WHERE tenantId=? AND traceId=? ORDER BY startedAt LIMIT ?').all(tenantId,traceId,bounded)
    : db.prepare('SELECT * FROM evidence_trace_spans WHERE tenantId=? ORDER BY startedAt DESC LIMIT ?').all(tenantId,bounded)) as Array<Record<string,unknown>>;
  return rows.map((row)=>({id:String(row.id),tenantId:String(row.tenantId),traceId:String(row.traceId),spanId:String(row.spanId),parentSpanId:row.parentSpanId?String(row.parentSpanId):null,name:String(row.name),engine:String(row.engine),evidencePacketId:row.evidencePacketId?String(row.evidencePacketId):null,statusCode:Number(row.statusCode),statusMessage:row.statusMessage?String(row.statusMessage):null,startedAt:String(row.startedAt),endedAt:String(row.endedAt),durationMs:Number(row.durationMs),attributes:JSON.parse(String(row.attributesJson||'{}'))}));
}
