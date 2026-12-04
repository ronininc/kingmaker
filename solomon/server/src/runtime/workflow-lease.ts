import { currentWall, getPane, settlePane } from './evidence-feed.js';
import { localConsoleTenantIds, publishTurnEvent, type TurnFeedPhase } from './turn-feed.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';

// WORKFLOW LEASES — a workflow pane stays RUNNING only while its local publisher keeps reporting. Every frame
// (output, GitHub status) and every heartbeat renews the lease; a publisher that was killed, crashed, or slept
// with the laptop stops renewing it. The evidence wall never evicts RUNNING panes by age, so without this an
// abandoned workflow would say "● LIVE" forever.
//
// Expiry runs on access, and live wall subscribers schedule the next actual lease deadline. There is no
// sweeper or fetch poll. An expired pane is settled ABANDONED: the outcome was never reported.

/** A publisher heartbeats every 20s; three missed beats plus slack before a pane is called abandoned. */
export const WORKFLOW_LEASE_MS = 90_000;

const leases = new Map<string, number>();
const listeners = new Set<(paneId: string) => void>();
export function onWorkflowLeaseChanged(listener: (paneId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notifyLease(paneId: string): void {
  for (const listener of [...listeners]) { try { listener(paneId); } catch { /* observation only */ } }
}

/** Same strict expiry boundary as expireAbandonedWorkflows; missing leases use the publisher's last frame. */
export function workflowLeaseDeadline(paneId: string): number | null {
  const pane = getPane(paneId);
  if (!pane || pane.kind !== 'WORKFLOW' || pane.status !== 'RUNNING') return null;
  const lastSeen = leases.get(paneId) ?? Date.parse(pane.frames.at(-1)?.at ?? pane.openedAt);
  return Number.isFinite(lastSeen) ? lastSeen + WORKFLOW_LEASE_MS + 1 : null;
}

/** Renew (or start) the lease for a workflow pane. */
export function renewWorkflowLease(paneId: string, nowMs: number = Date.now()): void {
  leases.set(paneId, nowMs);
  notifyLease(paneId);
}

/** Forget a lease once its pane has settled — the publisher said how it ended. */
export function releaseWorkflowLease(paneId: string): void {
  if (leases.delete(paneId)) notifyLease(paneId);
}

/** Settle every RUNNING workflow pane whose publisher has gone quiet. Returns the pane ids settled. */
export function expireAbandonedWorkflows(nowMs: number = Date.now()): string[] {
  // A RUNNING workflow pane with no lease at all (e.g. the lease was never recorded) is judged from its last
  // frame — never left live with nothing behind it.
  for (const pane of currentWall()) {
    if (pane.kind !== 'WORKFLOW' || pane.status !== 'RUNNING' || leases.has(pane.paneId)) continue;
    const lastSeen = Date.parse(pane.frames.at(-1)?.at ?? pane.openedAt);
    leases.set(pane.paneId, Number.isFinite(lastSeen) ? lastSeen : nowMs);
  }
  const expired: string[] = [];
  for (const [paneId, renewedAt] of leases) {
    const pane = getPane(paneId);
    if (!pane || pane.kind !== 'WORKFLOW' || pane.status !== 'RUNNING') { leases.delete(paneId); continue; }
    if (nowMs - renewedAt <= WORKFLOW_LEASE_MS) continue;
    const silentFor = Math.round((nowMs - renewedAt) / 1000);
    leases.delete(paneId);
    settlePane(paneId, 'ABANDONED', `The local publisher stopped reporting ${silentFor}s ago; the outcome was never reported.`, () => new Date(nowMs));
    publishWorkflowTurnEvent(paneId, 'failed', `workflow abandoned: ${pane.title}`, { status: 'ABANDONED' }, { final: true });
    expired.push(paneId);
  }
  return expired;
}

// ── WHO HEARS A WORKFLOW ─────────────────────────────────────────────────────────────────────────────────
// A workflow is published by a process on this machine, so its start/finish go to the tenant(s) whose console
// is open ON this machine (see markLocalConsoleTenant) — not to a hard-coded tenant the operator may not be
// signed in under, and never to a remote viewer of some other tenant. With no local console open, it falls
// back to the local owner's canonical tenant. The finish also reaches every tenant that heard the start, so a
// console that saw a workflow begin always sees it end (and its orb node clears).
const MAX_AUDIENCES = 256;
const audiences = new Map<string, Set<string>>();

export function workflowAudience(paneId: string): string[] {
  const tenants = new Set<string>([...(audiences.get(paneId) ?? []), ...localConsoleTenantIds()]);
  if (!tenants.size) tenants.add(LOCAL_PRIMARY_TENANT);
  return [...tenants];
}

export function publishWorkflowTurnEvent(paneId: string, phase: TurnFeedPhase, detail: string, meta: Record<string, unknown> = {}, options: { final?: boolean } = {}): string[] {
  const tenants = workflowAudience(paneId);
  for (const tenantId of tenants) publishTurnEvent(paneId, phase, detail, { engine: 'codegen', tenantId, meta: { workflowPaneId: paneId, ...meta } });
  if (options.final) audiences.delete(paneId);
  else {
    audiences.delete(paneId);
    audiences.set(paneId, new Set(tenants));
    while (audiences.size > MAX_AUDIENCES) audiences.delete(audiences.keys().next().value as string);
  }
  return tenants;
}

/** Test seam. */
export function resetWorkflowLeases(): void { leases.clear(); audiences.clear(); }
