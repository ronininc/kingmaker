import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from './tenant-context.js';

export type DistributedReadinessState =
  | 'SINGLE_NODE_ONLY'
  | 'DISTRIBUTED_SCAFFOLD_READY'
  | 'NODE_SYNC_UNPROVEN'
  | 'CLUSTER_UNAVAILABLE';

export interface SolomonNodeRecord {
  nodeId: string;
  tenantId: string;
  nodeType: 'local_desktop' | 'edge_runtime' | 'cloud_runtime' | 'device_runtime';
  trustState: 'LOCAL_TRUSTED' | 'UNVERIFIED' | 'REVOKED';
  status: DistributedReadinessState[];
  profile: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
}

interface RawNodeRow extends Omit<SolomonNodeRecord, 'profile' | 'status'> {
  profileJson: string;
  status: string;
}

function hydrate(row: RawNodeRow): SolomonNodeRecord {
  return {
    ...row,
    status: row.status.split(',').filter(Boolean) as DistributedReadinessState[],
    profile: JSON.parse(row.profileJson || '{}') as Record<string, unknown>,
  };
}

export function ensureLocalNodeIdentity(params: {
  tenantId?: string;
  userId?: string;
  machineLabel?: string;
} = {}): SolomonNodeRecord {
  const tenantId = normalizeTenantId(params.tenantId);
  const existing = getGovernanceStorage().read('ensureLocalNodeIdentity.read', (db) => db.prepare(`
    SELECT * FROM solomon_node_registry
    WHERE tenantId = ? AND nodeType = 'local_desktop'
    ORDER BY createdAt ASC
    LIMIT 1
  `).get(tenantId) as RawNodeRow | undefined);

  if (existing) return hydrate(existing);

  const now = new Date().toISOString();
  const record: SolomonNodeRecord = {
    nodeId: generateId('node'),
    tenantId,
    nodeType: 'local_desktop',
    trustState: 'LOCAL_TRUSTED',
    status: ['SINGLE_NODE_ONLY', 'DISTRIBUTED_SCAFFOLD_READY', 'NODE_SYNC_UNPROVEN', 'CLUSTER_UNAVAILABLE'],
    profile: {
      machineLabel: params.machineLabel || 'local-dev-next',
      syncConfigured: false,
      distributedInferenceConfigured: false,
      rollbackPropagationConfigured: false,
      quorumValidationConfigured: false,
    },
    createdAt: now,
    updatedAt: now,
    auditEventId: '',
  };

  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'distributed-runtime',
    requestPayload: {
      action: 'distributed.local_node.ensure',
      nodeType: record.nodeType,
    },
    responsePayload: {
      nodeId: record.nodeId,
      status: record.status,
    },
    recordType: 'ACTION',
  });
  record.auditEventId = ledger.hash;

  getGovernanceStorage().write('ensureLocalNodeIdentity.write', (db) => {
    db.prepare(`
      INSERT INTO solomon_node_registry
        (nodeId, tenantId, nodeType, trustState, status, profileJson, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.nodeId,
      record.tenantId,
      record.nodeType,
      record.trustState,
      record.status.join(','),
      JSON.stringify(record.profile),
      record.createdAt,
      record.updatedAt,
      record.auditEventId,
    );
  });

  return record;
}

export function getDistributedInfrastructureStatus(tenantIdInput: string): {
  states: DistributedReadinessState[];
  localNode: SolomonNodeRecord | null;
  disclosure: string;
} {
  let localNode: SolomonNodeRecord | null = null;
  try {
    const tenantId = normalizeTenantId(tenantIdInput);
    localNode = ensureLocalNodeIdentity({ tenantId });
  } catch {
    localNode = null;
  }
  return {
    states: ['SINGLE_NODE_ONLY', 'DISTRIBUTED_SCAFFOLD_READY', 'NODE_SYNC_UNPROVEN', 'CLUSTER_UNAVAILABLE'],
    localNode,
    disclosure: 'I am currently single-node. Distributed sync, quorum, remote control, and cluster inference are scaffolds only until configured and proven.',
  };
}
