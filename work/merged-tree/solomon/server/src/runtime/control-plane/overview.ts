import type { MetaGovernanceStatus } from '../../../../contracts/types.js';
import { getGovernanceStorage } from '../../storage/db.js';
import {
  listActiveMetaWorkflows,
  listMetaScheduledJobs,
  listRecentMetaSystemEvents,
  listRecoveryAttentionItems,
} from '../../storage/meta-governance.js';
import {
  mapRecoveryAttentionItem,
  mapScheduledJobRecord,
  mapSystemEventRecord,
  mapWorkflowInstanceRecord,
} from './shared.js';

export function buildMetaGovernanceStatus(): MetaGovernanceStatus {
  const snapshotCount = getGovernanceStorage().read('countMetaRuntimeSnapshots', (db) => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM meta_runtime_snapshots').get() as { count: number } | undefined;
    return Number(row?.count ?? 0);
  });
  const learningCount = getGovernanceStorage().read('countMetaLearningBoundaryRecords', (db) => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM meta_learning_boundary_records').get() as { count: number } | undefined;
    return Number(row?.count ?? 0);
  });

  return {
    activeWorkflows: listActiveMetaWorkflows().map(mapWorkflowInstanceRecord),
    scheduledJobs: listMetaScheduledJobs().map(mapScheduledJobRecord),
    recentEvents: listRecentMetaSystemEvents(20).map(mapSystemEventRecord),
    recoveryAttention: listRecoveryAttentionItems().map(mapRecoveryAttentionItem),
    snapshotCount,
    learningCount,
    hardwareReady: true,
  };
}

