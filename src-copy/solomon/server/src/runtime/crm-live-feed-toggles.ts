// CRM LIVE FEEDS — the OPERATOR ON/OFF for every layer ([[ronin-crm-everything-needs-a-toggle]]).
//
// The CRM's live layers (aircraft, weather alerts, traffic cameras, fires …) are OFF on Solomon's map
// until the operator turns them on: a master switch for the whole lane, and one switch per feed id.
// Default-deny: an unknown tenant, an unset master, or an unset feed is OFF. Nothing here fetches —
// the route reads a feed only when it is ON and the map asks for it (on view, never on an interval).
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';

const FEED_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface CrmFeedToggles {
  /** The whole lane. OFF ⇒ no catalog or feed is ever read. */
  master: boolean;
  /** Per-feed switches keyed by the CRM catalog's feed id. Absent ⇒ OFF. */
  feeds: Record<string, boolean>;
}

type Store = Record<string, CrmFeedToggles>;

let memo: Store | null = null;

function storePath(): string { return join(getDataRoot(), 'crm-live-feed-toggles.json'); }

function load(): Store {
  if (memo) return memo;
  try {
    const path = storePath();
    memo = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Store) : {};
    if (!memo || typeof memo !== 'object' || Array.isArray(memo)) memo = {};
  } catch { memo = {}; }
  return memo;
}

function save(store: Store): void {
  memo = store;
  const path = storePath();
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, path);
}

export function getCrmFeedToggles(tenantId: string): CrmFeedToggles {
  const row = load()[tenantId];
  const feeds: Record<string, boolean> = {};
  if (row?.feeds && typeof row.feeds === 'object') {
    for (const [id, on] of Object.entries(row.feeds)) if (FEED_ID.test(id)) feeds[id] = on === true;
  }
  return { master: row?.master === true, feeds };
}

/** Is this one feed ON for the tenant? Requires BOTH the master and the feed's own switch. */
export function isCrmFeedOn(tenantId: string, feedId: string): boolean {
  const t = getCrmFeedToggles(tenantId);
  return t.master && t.feeds[feedId] === true;
}

/** Operator flips a switch. `feedId` omitted ⇒ the master switch. Returns the new state. */
export function setCrmFeedToggle(tenantId: string, input: { feedId?: string; on: boolean }): CrmFeedToggles {
  const store = { ...load() };
  const current = getCrmFeedToggles(tenantId);
  if (input.feedId === undefined) current.master = input.on === true;
  else {
    if (!FEED_ID.test(input.feedId)) throw new Error(`"${String(input.feedId).slice(0, 40)}" is not a valid feed id.`);
    current.feeds[input.feedId] = input.on === true;
  }
  store[tenantId] = current;
  save(store);
  return current;
}

export function __resetCrmFeedTogglesForTest(): void { memo = null; }
