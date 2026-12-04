import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from './tenant-context.js';

export type SolomonDeviceType = 'vehicle' | 'phone' | 'laptop' | 'wearable' | 'sensor' | 'room' | 'edge_node' | 'payment_terminal' | 'fabrication_machine' | 'automation';
export type HardwareSupportState = 'UNSUPPORTED' | 'PROFILE_ONLY' | 'LOCAL_OFFLINE_ONLY' | 'SYNC_UNPROVEN';

export interface SolomonDeviceProfile {
  deviceId: string;
  tenantId: string;
  deviceType: SolomonDeviceType;
  displayName: string;
  hardwareState: HardwareSupportState[];
  profile: {
    localOfflineMode: boolean;
    memorySyncConfigured: boolean;
    fabricationLinkedConceptIds: string[];
    spatialRoomLinked: boolean;
    batteryMetadataSupported: boolean;
    machineControlAllowed: false;
    safetySummary: string;
  };
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
}

interface RawDeviceRow extends Omit<SolomonDeviceProfile, 'profile' | 'hardwareState'> {
  profileJson: string;
  hardwareState: string;
}

function hydrate(row: RawDeviceRow): SolomonDeviceProfile {
  return {
    ...row,
    hardwareState: row.hardwareState.split(',').filter(Boolean) as HardwareSupportState[],
    profile: JSON.parse(row.profileJson || '{}') as SolomonDeviceProfile['profile'],
  };
}

export function createDeviceProfile(params: {
  tenantId?: string;
  userId?: string;
  deviceType: SolomonDeviceType;
  displayName?: string;
  fabricationLinkedConceptIds?: string[];
  spatialRoomLinked?: boolean;
}): SolomonDeviceProfile {
  const now = new Date().toISOString();
  const tenantId = normalizeTenantId(params.tenantId);
  const record: SolomonDeviceProfile = {
    deviceId: generateId('dev'),
    tenantId,
    deviceType: params.deviceType,
    displayName: params.displayName || `Solomon ${params.deviceType} profile`,
    hardwareState: ['PROFILE_ONLY', 'UNSUPPORTED', 'SYNC_UNPROVEN'],
    profile: {
      localOfflineMode: true,
      memorySyncConfigured: false,
      fabricationLinkedConceptIds: params.fabricationLinkedConceptIds || [],
      spatialRoomLinked: params.spatialRoomLinked === true,
      batteryMetadataSupported: ['phone', 'laptop', 'wearable', 'vehicle', 'payment_terminal'].includes(params.deviceType),
      machineControlAllowed: false,
      safetySummary: 'Profile is a non-control scaffold. No vehicle, machine, phone, wearable, or sensor control is enabled.',
    },
    createdAt: now,
    updatedAt: now,
    auditEventId: '',
  };

  const ledger = appendLedger({
    tenantId: record.tenantId,
    userId: params.userId || 'device-runtime',
    requestPayload: {
      action: 'device.profile.create',
      deviceType: record.deviceType,
    },
    responsePayload: {
      deviceId: record.deviceId,
      hardwareState: record.hardwareState,
      machineControlAllowed: false,
    },
    recordType: 'ACTION',
  });
  record.auditEventId = ledger.hash;

  getGovernanceStorage().write('createDeviceProfile', (db) => {
    db.prepare(`
      INSERT INTO solomon_device_profiles
        (deviceId, tenantId, deviceType, displayName, hardwareState, profileJson, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.deviceId,
      record.tenantId,
      record.deviceType,
      record.displayName,
      record.hardwareState.join(','),
      JSON.stringify(record.profile),
      record.createdAt,
      record.updatedAt,
      record.auditEventId,
    );
  });

  return record;
}

export function listDeviceProfiles(tenantIdInput: string): SolomonDeviceProfile[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const rows = getGovernanceStorage().read('listDeviceProfiles', (db) => db.prepare(`
    SELECT * FROM solomon_device_profiles
    WHERE tenantId = ?
    ORDER BY updatedAt DESC
    LIMIT 100
  `).all(tenantId) as unknown as RawDeviceRow[]);
  return rows.map(hydrate);
}

export function getDeviceEcosystemStatus(): {
  supportedProfiles: SolomonDeviceType[];
  hardwareState: HardwareSupportState[];
  disclosure: string;
} {
  return {
    supportedProfiles: ['vehicle', 'phone', 'laptop', 'wearable', 'sensor', 'room', 'edge_node', 'payment_terminal', 'fabrication_machine', 'automation'],
    hardwareState: ['PROFILE_ONLY', 'UNSUPPORTED', 'SYNC_UNPROVEN'],
    disclosure: 'Device ecosystem is profile-only. No hardware sync, vehicle control, sensor control, or unsafe machine control is implemented.',
  };
}
