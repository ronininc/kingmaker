import { createHash, randomUUID } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { getSealedSecretValue, storeSealedSecret } from '../storage/sealed-storage.js';

export type InteractionModality = 'AUDIO' | 'TRANSCRIPT' | 'CAMERA_FRAME' | 'VISION_OBSERVATION' | 'NONVERBAL_SIGNAL' | 'ACTION_RECEIPT';

export interface InteractionSession {
  sessionId: string; tenantId: string; subjectUserId: string; operatorUserId: string;
  state: 'ACTIVE' | 'STOPPED'; retentionMode: 'LOCAL_ENCRYPTED'; twinId: string | null;
  startedAt: string; stoppedAt: string | null;
}

export interface RelevantInteractionContext {
  observationId: string;
  sessionId: string;
  modality: InteractionModality;
  summary: string;
  task: string;
  relevance: number;
  createdAt: string;
  twinId: string | null;
}

const INTERACTION_STOP_WORDS = new Set(['a','an','and','are','as','at','be','by','for','from','how','i','in','is','it','of','on','or','that','the','this','to','was','what','when','where','who','why','with','you']);
function interactionTerms(value:string): Set<string> {
  return new Set(String(value||'').toLowerCase().match(/[a-z0-9]{2,}/g)?.filter((term)=>!INTERACTION_STOP_WORDS.has(term)) ?? []);
}
function interactionSummary(payload:unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const value = payload as Record<string,unknown>;
  for (const key of ['contextPlain','observation','text','transcript','summary']) {
    const found = typeof value[key] === 'string' ? String(value[key]).trim() : '';
    if (found) return found.slice(0,1_500);
  }
  return '';
}

export function initInteractionSurveillance(): void {
  getGovernanceStorage().write('interactionSurveillance.init', (db) => db.exec(`
    CREATE TABLE IF NOT EXISTS solomon_interaction_sessions (
      sessionId TEXT PRIMARY KEY, tenantId TEXT NOT NULL, subjectUserId TEXT NOT NULL,
      operatorUserId TEXT NOT NULL, state TEXT NOT NULL, retentionMode TEXT NOT NULL,
      twinId TEXT, startedAt TEXT NOT NULL, stoppedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_interaction_sessions_tenant ON solomon_interaction_sessions(tenantId, startedAt DESC);
    CREATE TABLE IF NOT EXISTS solomon_interaction_observations (
      observationId TEXT PRIMARY KEY, sessionId TEXT NOT NULL, tenantId TEXT NOT NULL,
      modality TEXT NOT NULL, task TEXT NOT NULL, relevance REAL NOT NULL,
      sealedSecretId TEXT NOT NULL, payloadHash TEXT NOT NULL, createdAt TEXT NOT NULL,
      FOREIGN KEY(sessionId) REFERENCES solomon_interaction_sessions(sessionId)
    );
    CREATE INDEX IF NOT EXISTS idx_interaction_observations_session ON solomon_interaction_observations(sessionId, createdAt);
  `));
}

const rowSession = (row: Record<string, unknown>): InteractionSession => ({
  sessionId: String(row.sessionId), tenantId: String(row.tenantId), subjectUserId: String(row.subjectUserId),
  operatorUserId: String(row.operatorUserId), state: row.state === 'ACTIVE' ? 'ACTIVE' : 'STOPPED',
  retentionMode: 'LOCAL_ENCRYPTED', twinId: row.twinId ? String(row.twinId) : null,
  startedAt: String(row.startedAt), stoppedAt: row.stoppedAt ? String(row.stoppedAt) : null,
});

export function startInteractionSession(input: { tenantId: string; subjectUserId: string; operatorUserId: string; twinId?: string }): InteractionSession {
  const startedAt = new Date().toISOString();
  const session: InteractionSession = { sessionId:`interaction-${randomUUID()}`, tenantId:input.tenantId, subjectUserId:input.subjectUserId, operatorUserId:input.operatorUserId, state:'ACTIVE', retentionMode:'LOCAL_ENCRYPTED', twinId:input.twinId ?? null, startedAt, stoppedAt:null };
  getGovernanceStorage().write('interactionSurveillance.start', (db) => db.prepare('INSERT INTO solomon_interaction_sessions VALUES (?,?,?,?,?,?,?,?,?)').run(session.sessionId,session.tenantId,session.subjectUserId,session.operatorUserId,session.state,session.retentionMode,session.twinId,session.startedAt,null));
  return session;
}

export function getInteractionSession(tenantId: string, sessionId: string): InteractionSession | null {
  const row = getGovernanceStorage().read('interactionSurveillance.get', (db) => db.prepare('SELECT * FROM solomon_interaction_sessions WHERE tenantId=? AND sessionId=?').get(tenantId,sessionId) as Record<string,unknown> | undefined);
  return row ? rowSession(row) : null;
}

export function recordInteractionObservation(input: { tenantId:string; sessionId:string; modality:InteractionModality; task:string; relevance:number; payload:unknown }) {
  const session = getInteractionSession(input.tenantId,input.sessionId);
  if (!session || session.state !== 'ACTIVE') throw new Error('INTERACTION_SESSION_NOT_ACTIVE');
  const serialized = JSON.stringify(input.payload);
  if (Buffer.byteLength(serialized) > 2_500_000) throw new Error('INTERACTION_OBSERVATION_TOO_LARGE');
  const observationId = `interaction-observation-${randomUUID()}`;
  const sealed = storeSealedSecret({ scope:`interaction/${input.tenantId}/${input.sessionId}`, secretType:observationId, clearText:serialized, createNewVersion:true, metadata:{ modality:input.modality, task:input.task.slice(0,500) } });
  const createdAt = new Date().toISOString();
  const payloadHash = createHash('sha256').update(serialized).digest('hex');
  getGovernanceStorage().write('interactionSurveillance.observe', (db) => db.prepare('INSERT INTO solomon_interaction_observations VALUES (?,?,?,?,?,?,?,?,?)').run(observationId,input.sessionId,input.tenantId,input.modality,input.task.slice(0,1000),Math.max(0,Math.min(1,input.relevance)),sealed.id,payloadHash,createdAt));
  return { observationId, sessionId:input.sessionId, modality:input.modality, payloadHash, sealed:true, localOnly:true, createdAt };
}

export function stopInteractionSession(tenantId:string, sessionId:string): InteractionSession {
  const stoppedAt = new Date().toISOString();
  const changed = getGovernanceStorage().write('interactionSurveillance.stop', (db) => db.prepare("UPDATE solomon_interaction_sessions SET state='STOPPED', stoppedAt=? WHERE tenantId=? AND sessionId=? AND state='ACTIVE'").run(stoppedAt,tenantId,sessionId).changes);
  if (!changed) throw new Error('INTERACTION_SESSION_NOT_ACTIVE');
  return getInteractionSession(tenantId,sessionId)!;
}

export function exportInteractionSession(tenantId:string, sessionId:string) {
  const session = getInteractionSession(tenantId,sessionId); if (!session) throw new Error('INTERACTION_SESSION_NOT_FOUND');
  const rows = getGovernanceStorage().read('interactionSurveillance.export', (db) => db.prepare('SELECT observationId,modality,task,relevance,sealedSecretId,payloadHash,createdAt FROM solomon_interaction_observations WHERE tenantId=? AND sessionId=? ORDER BY createdAt').all(tenantId,sessionId) as Array<Record<string,unknown>>);
  return { session, observations:rows.map((row) => ({ observationId:row.observationId, modality:row.modality, task:row.task, relevance:row.relevance, payloadHash:row.payloadHash, createdAt:row.createdAt, payload:JSON.parse(getSealedSecretValue(String(row.sealedSecretId))) })) };
}

/**
 * Retrieve only derived, task-relevant interaction knowledge for reasoning.
 * Raw camera/audio payloads remain sealed and are never replayed into a prompt.
 * Subject and tenant isolation prevent one person's mannerisms or observations
 * from silently becoming another person's Digital Twin context.
 */
export function retrieveRelevantInteractionContext(input:{ tenantId:string; subjectUserId:string; task:string; limit?:number }): RelevantInteractionContext[] {
  const queryTerms = interactionTerms(input.task);
  if (!queryTerms.size) return [];
  const rows = getGovernanceStorage().read('interactionSurveillance.retrieveRelevant', (db) => db.prepare(`
    SELECT o.observationId,o.sessionId,o.modality,o.task,o.relevance,o.sealedSecretId,o.createdAt,s.twinId
    FROM solomon_interaction_observations o
    JOIN solomon_interaction_sessions s ON s.sessionId=o.sessionId AND s.tenantId=o.tenantId
    WHERE o.tenantId=? AND s.subjectUserId=? AND o.relevance>=0.25
    ORDER BY o.createdAt DESC LIMIT 80
  `).all(input.tenantId,input.subjectUserId) as Array<Record<string,unknown>>);
  return rows.flatMap((row) => {
    let payload:unknown;
    try { payload=JSON.parse(getSealedSecretValue(String(row.sealedSecretId))); } catch { return []; }
    const summary=interactionSummary(payload);
    if(!summary) return [];
    const candidateTerms=interactionTerms(`${String(row.task)} ${summary}`);
    const overlap=[...queryTerms].filter((term)=>candidateTerms.has(term)).length;
    if(!overlap) return [];
    const lexical=overlap/Math.max(1,Math.min(queryTerms.size,8));
    const score=Math.min(1,Number(row.relevance)*0.55+lexical*0.45);
    if(score<0.35) return [];
    return [{ observationId:String(row.observationId), sessionId:String(row.sessionId), modality:String(row.modality) as InteractionModality, summary, task:String(row.task), relevance:Number(score.toFixed(3)), createdAt:String(row.createdAt), twinId:row.twinId?String(row.twinId):null }];
  }).sort((a,b)=>b.relevance-a.relevance||b.createdAt.localeCompare(a.createdAt)).slice(0,Math.max(1,Math.min(8,input.limit??4)));
}

export function deleteInteractionSession(tenantId:string, sessionId:string): { deletedObservations:number } {
  return getGovernanceStorage().transaction('interactionSurveillance.delete', (db) => {
    const refs = db.prepare('SELECT sealedSecretId FROM solomon_interaction_observations WHERE tenantId=? AND sessionId=?').all(tenantId,sessionId) as Array<{sealedSecretId:string}>;
    for (const ref of refs) db.prepare('DELETE FROM sealed_secrets WHERE id=?').run(ref.sealedSecretId);
    db.prepare('DELETE FROM solomon_interaction_observations WHERE tenantId=? AND sessionId=?').run(tenantId,sessionId);
    const changed = db.prepare('DELETE FROM solomon_interaction_sessions WHERE tenantId=? AND sessionId=?').run(tenantId,sessionId).changes;
    if (!changed) throw new Error('INTERACTION_SESSION_NOT_FOUND');
    return { deletedObservations:refs.length };
  });
}
