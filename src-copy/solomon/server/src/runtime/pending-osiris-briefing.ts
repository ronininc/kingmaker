// PENDING OSIRIS BRIEFING — parks the FULL read from a broad news ask so the follow-up facet turn
// ("politics, finance, public opinion") synthesizes from CACHE with no new network, and re-populates
// the evidence box from what was already pulled. This is what makes the clarify→answer exchange tight:
// the broad ask fills the dashboard + asks the kind (fast), the facet reply answers instantly.
// Pure, in-process, tenant-namespaced.

import { normalizeTenantId } from './tenant-context.js';
import type { BriefingObservation, BriefingContextSource } from './osiris-news-briefing.js';

/** The slice of the OSIRIS read the follow-up turn needs: observations to synthesize + evidence to re-show. */
export interface ParkedOsirisResult {
  ok: boolean;
  provider?: string;
  summary: string;
  confidence: number;
  failures?: string[];
  observations: BriefingObservation[];
  evidenceViews?: Array<Record<string, unknown>>;
  displayUrl?: string;
  requestedOperations?: string[];
  sources?: string[];
}

export interface PendingOsirisBriefing {
  result: ParkedOsirisResult;
  contextSources: BriefingContextSource[];
  worldContext: unknown | null;
  sourceCount: number;
  armedAtMs: number;
}

const TTL_MS = 15 * 60_000;                 // a parked pull goes stale after 15 min
const store = new Map<string, PendingOsirisBriefing>();
function key(tenantId: string, conversationId: string): string { return `${normalizeTenantId(tenantId)}␟${conversationId}`; }

export function armPendingOsirisBriefing(
  tenantId: string,
  conversationId: string,
  data: Omit<PendingOsirisBriefing, 'armedAtMs'>,
  nowMs: number = Date.now(),
): void {
  store.set(key(tenantId, conversationId), { ...data, armedAtMs: nowMs });
}

export function getPendingOsirisBriefing(tenantId: string, conversationId: string, nowMs: number = Date.now()): PendingOsirisBriefing | null {
  const p = store.get(key(tenantId, conversationId));
  if (!p) return null;
  if (nowMs - p.armedAtMs > TTL_MS) { store.delete(key(tenantId, conversationId)); return null; }
  return p;
}

export function clearPendingOsirisBriefing(tenantId: string, conversationId: string): void {
  store.delete(key(tenantId, conversationId));
}

export function __resetPendingOsirisBriefingForTests(): void { store.clear(); }
