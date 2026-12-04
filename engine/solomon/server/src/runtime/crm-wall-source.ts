import { onStorageCommitted } from '../storage/commit-events.js';
import { subscribeTenantTurnFeed } from './turn-feed.js';
import { composeCrmWall } from './crm-wall.js';
import { observeStatus } from './observed-status-source.js';

const operations = new Set(['captureCrmCustomer', 'updateCrmCustomer', 'addCustomerToQueue',
  'updateQueueStatus', 'sendCrmMessage', 'commsLedger.append', 'commsLedger.updateState',
  'commsLedger.markReported', 'crmWall.setPin', 'connector-oauth-write', 'storeSealedSecret',
  'revokeSealedSecret', 'saveMerchantProfile', 'resetMerchantProfile']);

function createSource(tenantId: string) {
  return observeStatus({
    build: async () => ({ tenantId, ...composeCrmWall(tenantId) }),
    subscribe: (changed) => {
      const offStorage = onStorageCommitted((event) => {
        // Legacy storage helpers declare 'system'. Rebuild each bound view without exposing records.
        if ((event.tenantId === tenantId || event.tenantId === 'system')
          && (operations.has(event.operation) || event.operation.startsWith('merchantPortfolio.'))) changed();
      });
      const offPortal = subscribeTenantTurnFeed(tenantId, (event) => {
        if (event.meta?.kind === 'connector-portal') changed();
      });
      return () => { offStorage(); offPortal(); };
    },
    signature: ({ generatedAt: _clock, nextChangeAt: _deadline, ...snapshot }) => JSON.stringify(snapshot),
    deadline: (snapshot) => snapshot.nextChangeAt,
  });
}

type WallSource = ReturnType<typeof createSource>;
const sources = new Map<string, { source: WallSource; refs: number }>();
export function acquireCrmWall(tenantId: string) {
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
