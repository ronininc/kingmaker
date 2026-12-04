import { createHash } from 'node:crypto';
import { openPane, pushFrame, settlePane } from './evidence-feed.js';
import { buildNotification } from './production-jobs.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import type { reconcileSavedProductionJob } from './production-job-store.js';

/** Restore verified saved output only. Never replay the execution observer: its
 * stageStarted hook starts managed engine processes. Stable ids make restore idempotent. */
export function restoreProductionToConsole(
  recovery: NonNullable<Awaited<ReturnType<typeof reconcileSavedProductionJob>>>, sessionId: string,
): { jobPaneId: string; stagePaneIds: string[] } {
  const { job, verifiedStages, issues } = recovery;
  if (job.tenantId !== LOCAL_PRIMARY_TENANT || !sessionId.trim() || sessionId.length > 200) {
    throw new Error('Console restoration currently requires the local primary tenant and a bounded session id.');
  }
  const key = createHash('sha256').update(JSON.stringify([job.tenantId, job.id, sessionId])).digest('hex');
  const jobPaneId = `saved-production:${key}`;
  const known = new Set(verifiedStages);
  openPane({ paneId: jobPaneId, kind: 'PROJECT', title: job.request.slice(0,90), sessionId });
  pushFrame(jobPaneId, 'Restored saved production results. No engine was started.', { jobId: job.id, restored: true });
  const stagePaneIds = job.stages.map(stage => {
    const paneId = `${jobPaneId}:${createHash('sha256').update(stage.id).digest('hex').slice(0,16)}`;
    openPane({ paneId, kind: stage.engine === 'CODEGEN' ? 'CODEGEN' : 'RENDER', title: stage.label, sessionId, parentPaneId: jobPaneId });
    if (known.has(stage.id) && stage.status === 'COMPLETE' && stage.artifact) {
      const detail: Record<string,unknown> = { artifact: stage.artifact, restored: true, stageId: stage.id };
      if (/\.(?:mp4|webm|mov|png|jpe?g|webp|gif)$/i.test(stage.artifact)) detail.imagePath = stage.artifact;
      pushFrame(paneId, 'Restored artifact; file digest matches the saved engine receipt.', detail);
      settlePane(paneId, 'DONE');
    } else if (known.has(stage.id) && stage.status === 'FAILED') {
      settlePane(paneId, 'FAILED', stage.reason || 'Engine recorded failure.');
    } else {
      settlePane(paneId, 'BLOCKED', issues.find(issue => issue.stageId === stage.id)?.reason || stage.reason || 'This stage has not been reconciled.');
    }
    return paneId;
  });
  pushFrame(jobPaneId, buildNotification(job).headline);
  settlePane(jobPaneId, job.status === 'COMPLETE' ? 'DONE' : job.status === 'RECOVERY_REQUIRED' || job.status === 'QUEUED' || job.status === 'RUNNING' ? 'BLOCKED' : 'FAILED', job.recoveryReason);
  return { jobPaneId, stagePaneIds };
}
