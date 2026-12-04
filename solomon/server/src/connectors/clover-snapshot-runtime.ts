// CLOVER LIVE MENU SNAPSHOT — turn a governed live Clover /items read into the
// read-only snapshot the write lane resolves against, and persist it per tenant.
//
// The voice write lane can only change an item I have SEEN: it resolves a
// spoken item to a real itemId and checks it against this snapshot before writing.
// Until a real read populates one, there is no menu to write against, and the
// lane says so rather than guessing. This module is the read half that makes a
// real merchant's menu available to that lane.

import { getGovernanceStorage, isGovernanceStorageReady } from '../storage/db.js';
import type { CloverMenuItemSnapshot, CloverModifierGroupSnapshot, CloverModifierOptionSnapshot, CloverReadOnlySnapshot } from './clover-readonly-connector.js';

/** The Clover REST item fields we map. Everything else is ignored. */
interface CloverItemElement { id?: string; name?: string; price?: number; hidden?: boolean; modifierGroups?: unknown; }

/**
 * Coerce a value that Clover returns EITHER as a bare array OR as an
 * `{ elements: [...] }` envelope (its REST list shape). Returns [] on anything
 * else — a missing or malformed collection is empty, never invented.
 */
function coerceList<T>(value: unknown): T[] {
  let data: unknown = value;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return []; }
  }
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object' && Array.isArray((data as { elements?: unknown }).elements)) {
    return (data as { elements: T[] }).elements;
  }
  return [];
}

function coerceElements(body: unknown): CloverItemElement[] {
  return coerceList<CloverItemElement>(body);
}

/** A non-negative integer, or undefined. Fractions/negatives/NaN are dropped, never rounded into a fabricated value. */
function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** First present, non-empty string field among the given keys — tolerates Clover REST vs. simpler fixture naming. */
function firstString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = source[key];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

/** First present numeric field among the given keys (Clover uses maxAllowed/minRequired; fixtures may use maxSelections/minSelections). */
function firstNonNegativeInt(source: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const n = nonNegativeInt(source[key]);
    if (n !== undefined) return n;
  }
  return undefined;
}

/**
 * Ingest the modifier options ("modifiers") of one group. An option with no
 * usable name is dropped — the write lane resolves options by label, so an
 * un-nameable one could never be addressed. Missing id/price stay undefined
 * rather than being invented.
 */
function parseModifierOptions(rawModifiers: unknown): CloverModifierOptionSnapshot[] {
  return coerceList<Record<string, unknown>>(rawModifiers)
    .filter((mod): mod is Record<string, unknown> => Boolean(mod) && typeof mod === 'object')
    .map((mod): CloverModifierOptionSnapshot | null => {
      const label = firstString(mod, ['name', 'label']);
      if (!label) return null;
      const optionId = firstString(mod, ['id', 'optionId', 'modifierId']);
      const priceCents = firstNonNegativeInt(mod, ['price', 'priceCents']);
      return { label, ...(optionId ? { optionId } : {}), ...(priceCents !== undefined ? { priceCents } : {}) };
    })
    .filter((mod): mod is CloverModifierOptionSnapshot => mod !== null);
}

/**
 * Ingest the modifier GROUPS attached to one Clover item (id, name,
 * max/min-selections, and the modifier options). Fail-soft on every field:
 * groups with no usable name are dropped (they could never be resolved by the
 * write lane), and any absent numeric/id field is left undefined rather than
 * fabricated. Maps Clover's maxAllowed->maxSelections, minRequired->minSelections.
 */
function parseModifierGroups(rawGroups: unknown): CloverModifierGroupSnapshot[] {
  return coerceList<Record<string, unknown>>(rawGroups)
    .filter((group): group is Record<string, unknown> => Boolean(group) && typeof group === 'object')
    .map((group): CloverModifierGroupSnapshot | null => {
      const label = firstString(group, ['name', 'label']);
      if (!label) return null;
      const modifierGroupId = firstString(group, ['id', 'modifierGroupId']);
      const maxSelections = firstNonNegativeInt(group, ['maxAllowed', 'maxSelections']);
      const minSelections = firstNonNegativeInt(group, ['minRequired', 'minSelections']);
      const options = parseModifierOptions(group.modifiers ?? group.options ?? group.modifierOptions);
      return {
        label,
        ...(modifierGroupId ? { modifierGroupId } : {}),
        ...(maxSelections !== undefined ? { maxSelections } : {}),
        ...(minSelections !== undefined ? { minSelections } : {}),
        options,
      };
    })
    .filter((group): group is CloverModifierGroupSnapshot => group !== null);
}

/**
 * Build a governed read-only snapshot from a live Clover `/items` response. Maps
 * name -> label and id -> itemId; items without a usable name are dropped, since
 * an item the operator cannot name is one the write lane could never resolve.
 */
export function parseCloverItemsToSnapshot(body: unknown, opts: { merchantId: string; merchantName?: string; readAt?: string }): CloverReadOnlySnapshot {
  const items: CloverMenuItemSnapshot[] = coerceElements(body)
    .filter((element): element is CloverItemElement => Boolean(element) && typeof element.name === 'string' && element.name.trim().length > 0)
    .map((element) => ({
      label: String(element.name).trim(),
      itemId: element.id ? String(element.id) : undefined,
      modifierGroups: parseModifierGroups(element.modifierGroups),
      priceCents: Number.isInteger(element.price) && (element.price as number) >= 0 ? element.price : undefined,
      hidden: element.hidden === true,
    }));
  return {
    snapshotId: `clover-live-${opts.merchantId}-${opts.readAt ?? new Date().toISOString()}`,
    merchantName: opts.merchantName?.trim() || opts.merchantId,
    merchantIdStatus: 'CONFIGURED',
    menuReadStatus: 'READ_SUCCEEDED',
    items,
    rawConnectorPayloadStored: false,
    rawSecretsStored: false,
    writeEnabled: false,
    applyEnabled: false,
    fixtureMode: false,
    liveCloverIngestionClaimed: false,
  };
}

// ── Per-tenant governed store ────────────────────────────────────────────────

let initialized = false;
function ensureStore(): boolean {
  if (!isGovernanceStorageReady()) return false;
  if (initialized) return true;
  getGovernanceStorage().write('cloverSnapshot.init', (db) => db.exec(`CREATE TABLE IF NOT EXISTS clover_menu_snapshots (
    tenantId TEXT PRIMARY KEY, snapshotJson TEXT NOT NULL, readAt TEXT NOT NULL
  );`));
  initialized = true;
  return true;
}

/** Persist the tenant's last-read menu snapshot (governed, audited mutation). */
export function storeCloverSnapshot(tenantId: string, snapshot: CloverReadOnlySnapshot): void {
  if (!ensureStore()) return;
  getGovernanceStorage().write('cloverSnapshot.store', (db) => db.prepare('INSERT OR REPLACE INTO clover_menu_snapshots (tenantId, snapshotJson, readAt) VALUES (?,?,?)').run(tenantId, JSON.stringify(snapshot), new Date().toISOString()));
}

/** The tenant's last-read menu, or null if I have not read it yet. */
export function getStoredCloverSnapshot(tenantId: string): CloverReadOnlySnapshot | null {
  if (!ensureStore()) return null;
  const row = getGovernanceStorage().read('cloverSnapshot.get', (db) => db.prepare('SELECT snapshotJson FROM clover_menu_snapshots WHERE tenantId = ?').get(tenantId)) as { snapshotJson?: string } | undefined;
  if (!row?.snapshotJson) return null;
  try { return JSON.parse(row.snapshotJson) as CloverReadOnlySnapshot; } catch { return null; }
}

/**
 * Parse a successful Clover read output and persist it as the tenant's menu
 * snapshot. Best-effort by contract: the read still returns even if the store is
 * unavailable, so a snapshot cache miss never fails a read.
 */
export function storeCloverSnapshotFromReadOutput(tenantId: string, body: unknown, merchantId: string, merchantName?: string): CloverReadOnlySnapshot {
  const snapshot = parseCloverItemsToSnapshot(body, { merchantId, merchantName });
  storeCloverSnapshot(tenantId, snapshot);
  return snapshot;
}

/** Test seam: forget the init flag so a fresh test DB re-creates the table. */
export function __resetCloverSnapshotStore(): void { initialized = false; }
