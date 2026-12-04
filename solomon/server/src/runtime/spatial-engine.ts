import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from './tenant-context.js';

export type SpatialEngineStatus =
  | 'SPATIAL_SCAFFOLD_READY'
  | 'HAND_SENSOR_UNSUPPORTED'
  | 'HOLOGRAPHIC_PREVIEW_UNSUPPORTED'
  | 'PROJECTION_DEVICE_MISSING';

export interface SpatialObjectState {
  id: string;
  tenantId: string;
  sessionId: string;
  sourceType: 'fabrication_preview' | 'cad_artifact' | 'manual_concept';
  sourceId: string;
  status: SpatialEngineStatus[];
  state: {
    label: string;
    transform: { x: number; y: number; z: number; rotationY: number; scale: number };
    previewPath: string | null;
    precision: 'ESTIMATED_CONCEPT_ONLY' | 'CAD_LINKED_UNVALIDATED' | 'CAD_VALIDATED';
    interaction: 'INTERACTIVE_PREVIEW_SCAFFOLD';
    voiceLoop: 'VOICE_LOOP_READY';
    handSensor: 'HAND_SENSOR_UNSUPPORTED';
    projectionDevice: 'PROJECTION_DEVICE_MISSING';
  };
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
}

interface RawSpatialRow extends Omit<SpatialObjectState, 'state' | 'status'> {
  stateJson: string;
  status: string;
}

function hydrate(row: RawSpatialRow): SpatialObjectState {
  return {
    ...row,
    status: row.status.split(',').filter(Boolean) as SpatialEngineStatus[],
    state: JSON.parse(row.stateJson || '{}') as SpatialObjectState['state'],
  };
}

export function registerEstimatedSpatialObject(params: {
  tenantId: string;
  userId: string;
  sessionId: string;
  sourceId: string;
  label: string;
  previewPath?: string | null;
}): SpatialObjectState {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const record: SpatialObjectState = {
    id: generateId('spc'),
    tenantId,
    sessionId: params.sessionId || 'default',
    sourceType: 'fabrication_preview',
    sourceId: params.sourceId,
    status: [
      'SPATIAL_SCAFFOLD_READY',
      'HAND_SENSOR_UNSUPPORTED',
      'HOLOGRAPHIC_PREVIEW_UNSUPPORTED',
      'PROJECTION_DEVICE_MISSING',
    ],
    state: {
      label: params.label,
      transform: { x: 0, y: 0, z: 0, rotationY: 0, scale: 1 },
      previewPath: params.previewPath || null,
      precision: 'ESTIMATED_CONCEPT_ONLY',
      interaction: 'INTERACTIVE_PREVIEW_SCAFFOLD',
      voiceLoop: 'VOICE_LOOP_READY',
      handSensor: 'HAND_SENSOR_UNSUPPORTED',
      projectionDevice: 'PROJECTION_DEVICE_MISSING',
    },
    createdAt: now,
    updatedAt: now,
    auditEventId: '',
  };

  const ledger = appendLedger({
    tenantId: record.tenantId,
    userId: params.userId || 'spatial-runtime',
    requestPayload: {
      action: 'spatial.object.register',
      sourceType: record.sourceType,
      sourceId: record.sourceId,
    },
    responsePayload: {
      spatialObjectId: record.id,
      status: record.status,
      precision: record.state.precision,
    },
    recordType: 'ACTION',
  });
  record.auditEventId = ledger.hash;

  getGovernanceStorage().write('registerEstimatedSpatialObject', (db) => {
    db.prepare(`
      INSERT INTO spatial_objects
        (id, tenantId, sessionId, sourceType, sourceId, stateJson, status, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.sessionId,
      record.sourceType,
      record.sourceId,
      JSON.stringify(record.state),
      record.status.join(','),
      record.createdAt,
      record.updatedAt,
      record.auditEventId,
    );
  });

  return record;
}

export function listSpatialObjects(tenantIdInput: string, sessionId?: string): SpatialObjectState[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const rows = getGovernanceStorage().read('listSpatialObjects', (db) => {
    if (sessionId) {
      return db.prepare(`
        SELECT * FROM spatial_objects
        WHERE tenantId = ? AND sessionId = ?
        ORDER BY updatedAt DESC
        LIMIT 100
      `).all(tenantId, sessionId) as unknown as RawSpatialRow[];
    }
    return db.prepare(`
      SELECT * FROM spatial_objects
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 100
    `).all(tenantId) as unknown as RawSpatialRow[];
  });
  return rows.map(hydrate);
}

export function getSpatialEngineReadiness(): {
  statuses: SpatialEngineStatus[];
  disclosure: string;
} {
  return {
    statuses: [
      'SPATIAL_SCAFFOLD_READY',
      'HAND_SENSOR_UNSUPPORTED',
      'HOLOGRAPHIC_PREVIEW_UNSUPPORTED',
      'PROJECTION_DEVICE_MISSING',
    ],
    disclosure: 'Spatial engine is a scaffold for estimated concept objects only. No hologram, hand tracking, projection device, or CAD manipulation is claimed.',
  };
}
