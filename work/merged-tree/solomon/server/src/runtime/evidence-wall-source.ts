import { getPane, onWallChanged, wallForViewer } from './evidence-feed.js';
import { expireAbandonedWorkflows, onWorkflowLeaseChanged, workflowLeaseDeadline } from './workflow-lease.js';
import { observeStatus } from './observed-status-source.js';

/** Snapshots are built from the existing server-side tenant projection, never raw pane notifications. */
export function observeEvidenceWall(tenantId: string, sessionId?: string) {
  return observeStatus({
    build: async () => {
      expireAbandonedWorkflows();
      const panes = wallForViewer(tenantId, sessionId);
      const deadlines = panes.map((pane) => workflowLeaseDeadline(pane.paneId)).filter((value): value is number => value !== null);
      return { snapshot: { tenantId, panes }, deadline: deadlines.length ? Math.min(...deadlines) : null };
    },
    subscribe: (changed) => {
      const stopWall = onWallChanged((owner) => { if (!owner || owner === tenantId) changed(); });
      const stopLease = onWorkflowLeaseChanged((paneId) => {
        const pane = getPane(paneId);
        if (!pane?.tenantId || pane.tenantId === tenantId) changed();
      });
      return () => { stopWall(); stopLease(); };
    },
    signature: (value) => JSON.stringify(value.snapshot),
    deadline: (value) => value.deadline,
  });
}
