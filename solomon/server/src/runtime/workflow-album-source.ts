import { onStorageCommitted } from '../storage/commit-events.js';
import { onWorkflowAlbumChange } from './workflow-registry.js';
import { subscribeTenantTurnFeed } from './turn-feed.js';
import { buildWorkflowAlbumSnapshot } from './workflow-album.js';
import { observeStatus } from './observed-status-source.js';

// A turn publishes a burst of feed events (executing, executed, answered, …) and every rebuild reads
// every workflow adapter plus the evidence graph. Turn activity is coalesced: one rebuild once the
// feed has been quiet for TURN_SETTLE_MS, and at least one every TURN_MAX_WAIT_MS while it keeps
// talking. Registry and mission commits are the album's own records and still rebuild at once.
// Both delays are armed by an event and fire once; nothing runs while the feed is idle.
export const TURN_SETTLE_MS = 250;
export const TURN_MAX_WAIT_MS = 1_000;

function createSource(tenantId: string) {
  return observeStatus({
    build: async () => buildWorkflowAlbumSnapshot(tenantId),
    subscribe(changed) {
      let settle: ReturnType<typeof setTimeout> | undefined;
      let burstStartedAt = 0;
      const now = () => {
        if (settle) clearTimeout(settle);
        settle = undefined; burstStartedAt = 0;
        changed();
      };
      const turnActivity = () => {
        const at = Date.now();
        if (!burstStartedAt) burstStartedAt = at;
        if (settle) clearTimeout(settle);
        settle = setTimeout(now, Math.max(0, Math.min(TURN_SETTLE_MS, burstStartedAt + TURN_MAX_WAIT_MS - at)));
        settle.unref?.();
      };
      const offRegistry = onWorkflowAlbumChange(tenant => { if (tenant === tenantId) now(); });
      const offMission = onStorageCommitted(event => {
        if (event.tenantId === tenantId && event.operation.startsWith('missionRuntime.')) now();
      });
      const offTurns = subscribeTenantTurnFeed(tenantId, turnActivity);
      return () => { if (settle) clearTimeout(settle); offRegistry(); offMission(); offTurns(); };
    },
    signature: ({ cursor: _cursor, ...snapshot }) => JSON.stringify(snapshot),
    deadline: () => null,
  });
}

const sources = new Map<string, { source: ReturnType<typeof createSource>; refs: number }>();
export function acquireWorkflowAlbum(tenantId: string) {
  let entry = sources.get(tenantId);
  if (!entry) { entry = { source: createSource(tenantId), refs: 0 }; sources.set(tenantId, entry); }
  entry.refs++;
  let released = false;
  return { source: entry.source, release() {
    if (released) return;
    released = true;
    if (--entry.refs === 0) { entry.source.close(); sources.delete(tenantId); }
  } };
}
