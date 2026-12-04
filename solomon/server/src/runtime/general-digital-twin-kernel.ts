import { createHash, randomUUID } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';

export interface GeneralTwinEntity { entityId: string; entityType: string; label: string; state: Record<string, unknown>; evidenceIds: string[]; }
export interface GeneralTwinRelationship { relationshipId: string; from: string; to: string; kind: string; causal: boolean; confidence: number; evidenceIds: string[]; validFrom?: string; validTo?: string; }
export interface GeneralTwinObservation { observationId: string; entityId: string; observedAt: string; patch: Record<string, unknown>; evidenceIds: string[]; sourceKind: 'EVIDENCE' | 'TELEMETRY' | 'CONNECTOR' | 'VERIFIED_OUTPUT'; }
export interface GeneralTwinScenario { scenarioId: string; label: string; assumptions: Array<{ id: string; statement: string; confirmed: boolean }>; changes: Record<string, unknown>; createdAt: string; }
export interface GeneralTwinProjection { projectionId: string; scenarioId: string; metrics: Record<string, number>; confidence: number; modelReceiptId: string; evidenceIds: string[]; createdAt: string; }
export interface GeneralDigitalTwin {
  twinId: string; tenantId: string; twinType: string; schemaId: string; label: string;
  entities: GeneralTwinEntity[]; relationships: GeneralTwinRelationship[]; observations: GeneralTwinObservation[];
  scenarios: GeneralTwinScenario[]; projections: GeneralTwinProjection[]; evidenceIds: string[]; revision: number; createdAt: string; updatedAt: string;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();

export function initGeneralDigitalTwinKernel(): void {
  getGovernanceStorage().write('generalTwin.init', (db) => db.exec(`CREATE TABLE IF NOT EXISTS general_digital_twins (
    twinId TEXT PRIMARY KEY, tenantId TEXT NOT NULL, twinType TEXT NOT NULL, schemaId TEXT NOT NULL,
    twinJson TEXT NOT NULL, revision INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS idx_general_twins_tenant ON general_digital_twins(tenantId,updatedAt);`));
}

function save(twin: GeneralDigitalTwin): GeneralDigitalTwin {
  twin.updatedAt = now();
  getGovernanceStorage().write('generalTwin.save', (db) => db.prepare('INSERT OR REPLACE INTO general_digital_twins VALUES (?,?,?,?,?,?,?,?)').run(twin.twinId,twin.tenantId,twin.twinType,twin.schemaId,JSON.stringify(twin),twin.revision,twin.createdAt,twin.updatedAt));
  return structuredClone(twin);
}

export function createGeneralTwin(input: { tenantId: string; twinType: string; schemaId: string; label: string; entities?: GeneralTwinEntity[]; relationships?: GeneralTwinRelationship[]; evidenceIds: string[] }): GeneralDigitalTwin {
  if (!input.tenantId.trim() || !input.twinType.trim() || !input.schemaId.trim() || !input.label.trim()) throw new Error('GENERAL_TWIN_IDENTITY_REQUIRED');
  if (!input.evidenceIds.length) throw new Error('GENERAL_TWIN_EVIDENCE_REQUIRED');
  const createdAt = now();
  return save({ twinId: `twin-${randomUUID()}`, tenantId: input.tenantId, twinType: input.twinType, schemaId: input.schemaId, label: input.label, entities: structuredClone(input.entities ?? []), relationships: structuredClone(input.relationships ?? []), observations: [], scenarios: [], projections: [], evidenceIds: [...new Set(input.evidenceIds)].sort(), revision: 1, createdAt, updatedAt: createdAt });
}

export function getGeneralTwin(tenantId: string, twinId: string): GeneralDigitalTwin | null {
  const row = getGovernanceStorage().read('generalTwin.get', (db) => db.prepare('SELECT twinJson FROM general_digital_twins WHERE tenantId = ? AND twinId = ?').get(tenantId,twinId) as { twinJson?: string } | undefined);
  return row?.twinJson ? JSON.parse(row.twinJson) : null;
}

export function recordGeneralTwinObservation(input: { tenantId: string; twinId: string; entityId: string; patch: Record<string, unknown>; evidenceIds: string[]; sourceKind: GeneralTwinObservation['sourceKind']; observedAt?: string }): GeneralDigitalTwin {
  const twin = getGeneralTwin(input.tenantId,input.twinId); if (!twin) throw new Error('GENERAL_TWIN_NOT_FOUND');
  if (!input.evidenceIds.length) throw new Error('GENERAL_TWIN_OBSERVATION_EVIDENCE_REQUIRED');
  const entity = twin.entities.find((entry) => entry.entityId === input.entityId); if (!entity) throw new Error('GENERAL_TWIN_ENTITY_NOT_FOUND');
  const observation: GeneralTwinObservation = { observationId: `observation-${digest([input.twinId,input.entityId,input.patch,input.evidenceIds,input.observedAt ?? now()]).slice(0,20)}`, entityId: input.entityId, observedAt: input.observedAt ?? now(), patch: structuredClone(input.patch), evidenceIds: [...new Set(input.evidenceIds)], sourceKind: input.sourceKind };
  entity.state = { ...entity.state, ...structuredClone(input.patch) }; entity.evidenceIds = [...new Set([...entity.evidenceIds,...input.evidenceIds])];
  twin.observations.push(observation); twin.evidenceIds = [...new Set([...twin.evidenceIds,...input.evidenceIds])]; twin.revision += 1;
  return save(twin);
}

export async function projectGeneralTwinScenario(input: { tenantId: string; twinId: string; label: string; assumptions: GeneralTwinScenario['assumptions']; changes: Record<string, unknown>; evidenceIds: string[] }, projector: (twin: GeneralDigitalTwin, scenario: GeneralTwinScenario) => Promise<{ metrics: Record<string, number>; confidence: number; modelReceiptId: string }>): Promise<GeneralDigitalTwin> {
  const twin = getGeneralTwin(input.tenantId,input.twinId); if (!twin) throw new Error('GENERAL_TWIN_NOT_FOUND');
  if (!input.evidenceIds.length) throw new Error('GENERAL_TWIN_PROJECTION_EVIDENCE_REQUIRED');
  if (input.assumptions.some((entry) => !entry.statement.trim())) throw new Error('GENERAL_TWIN_ASSUMPTION_INVALID');
  const scenario: GeneralTwinScenario = { scenarioId: `scenario-${randomUUID()}`, label: input.label, assumptions: structuredClone(input.assumptions), changes: structuredClone(input.changes), createdAt: now() };
  const result = await projector(structuredClone(twin), scenario);
  if (!result.modelReceiptId.trim() || !Number.isFinite(result.confidence) || result.confidence < 0 || result.confidence > 1 || Object.values(result.metrics).some((value) => !Number.isFinite(value))) throw new Error('GENERAL_TWIN_PROJECTION_RESULT_INVALID');
  twin.scenarios.push(scenario); twin.projections.push({ projectionId: `projection-${randomUUID()}`, scenarioId: scenario.scenarioId, metrics: result.metrics, confidence: result.confidence, modelReceiptId: result.modelReceiptId, evidenceIds: [...new Set(input.evidenceIds)], createdAt: now() }); twin.evidenceIds = [...new Set([...twin.evidenceIds,...input.evidenceIds,result.modelReceiptId])]; twin.revision += 1;
  return save(twin);
}
