// lib/marketplace.mjs — K Office: the marketplace item registry and syndication writer
// (docs: ~/workspace/marketplace-engines-spec.md §1 and §5 build step 2). The resale and merch engines'
// shared foundation: what an item IS, which doors it rides, and what happened when it sold.
//
// The one rule this module exists to enforce (Robbie's one-representation rule, spec §1): the same
// item on five marketplaces is ONE record with five doors — never five listings. The registry
// (items.json) is the single source of truth for title, condition, photos, price, and status; each
// item also keeps one run folder of stage files (source / verification / listing / sale / close),
// and a door record holds nothing but the platform's listing id and that door's status. When the
// item sells on one door, every other door closes FROM THE SAME RECORD — the engine never sells one
// item twice, and no daemon keeps a private price list or a private copy of the dials to drift from.
//
// What this module is NOT: it makes no marketplace calls, holds no accounts, and touches no network.
// It is the registry and the writer — doors are files a later stage publishes from, a sale is a fact
// a later stage reports in. Delisting is likewise a file act here: a sale emits one delist intent per
// remaining door into delist-intents/, and the delist stage works that queue by MOVING the intent
// files (the runner's discipline: moved, never copied) as it closes each door for real.
//
// Layout (under the marketplace root; default: the office store's dir + /marketplace — the spec's
// office/marketplace/):
//   items.json                 the registry — one row per item, every door it rides
//   dials.json                 THE dials (spec §2.3/§4) — the one copy every stage reads
//   market-ledger.jsonl        append-only: item-registered / item-syndicated / item-sold / delist-intent
//   items/<item-id>/           the item's run folder
//     00-source/source.json          where it was found (resale) / the product + art record (merch)
//     01-verify/verification.json    sold comps, verified value, fee math (resale stage 1)
//     02-listing/listing.json        THE listing record — the one listing every door syndicates from
//     02-listing/doors/<door>.json   one child per marketplace: platform listing id + that door's status
//     03-sale/sale.json              buyer, cleared payment, the door it sold on
//     04-close/close.json            net proceeds (written by the close stage, a later build)
//   delist-intents/<item>--<door>.json   queued delist intents, one per door a sale orphaned
//
// Stage 3 (acquireItem, the bottom of this module) executes a buy only through an INJECTED rail —
// { purchase(item, cost) → receipt } — handed in by the caller. The production rail (marketplace
// checkout under the owner's accounts) is a NAMED SEAM, not built: no accounts exist for the
// engines, and this module holds none. Tests inject fixture rails; nothing here reaches a network.

import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordBuyBatchProposal } from './money-call.mjs';
import { PROPOSAL_CLASSES } from './runner.mjs';

export const MARKETPLACE_REGISTRY_SCHEMA = 'kingmaker.k-office/marketplace-items/1';
export const MARKETPLACE_ITEM_SCHEMA = 'kingmaker.k-office/marketplace-item/1';
export const MARKETPLACE_DELIST_SCHEMA = 'kingmaker.k-office/marketplace-delist-intent/1';

export const ITEM_KINDS = Object.freeze(['resale', 'merch']);
export const ITEM_STAGES = Object.freeze(['00-source', '01-verify', '02-listing', '03-sale', '04-close']);

/**
 * The dials (spec §2.3 + §4) at their conservative defaults: until the owner rules otherwise, no buy
 * envelope exists (every buy is a proposal), no physical volume moves, no door is enabled (a door
 * enables when its platform policy is verified and recorded here — spec §2.2), and the listing cap
 * is zero. Caps rise on his word, never on the engine's initiative. The verify dials ride the same
 * rule: compRecencyDays (90) is the window a sold comp stays evidence inside, and minComps (3) is
 * the spec's 2–3 sold comps taken at the strict end — fewer recent comps than that and Stage 1
 * records not-fit rather than reaching for a thinner number.
 */
export const DEFAULT_DIALS = Object.freeze({
  markupPct: 25,
  minSpread: { absolute: 0, pct: 0 },
  compRecencyDays: 90,
  minComps: 3,
  buyEnvelopePerOrder: null,
  buyEnvelopePerDay: null,
  physicalVolumeCap: 0,
  categoryAllowlist: ['shoes', 'shirts', 'apparel'],
  platformEnablement: {
    // Policy verdicts recorded 2026-10-28 (evidence: ~/workspace/marketplace-policy-verification-2026-10-28.md).
    // Mercari: list-first PROHIBITED by its Prohibited Items policy (verified first-hand) — buy-first only.
    // eBay: list-first allowed-with-conditions (wholesale sourcing only) per policy id=4176 — VERIFIED
    // first-hand 2026-10-29: the policy page (ebay.com/help drop-shipping, id=4176) was rendered in a
    // live browser and its operative text matches the memo — wholesale-supplier fulfillment allowed,
    // the seller keeps delivery-timeframe + satisfaction responsibility; purchasing from another
    // retailer/marketplace after the sale is prohibited; no separate tracking requirement appears in
    // the policy paragraphs; the page shows no last-updated date. (The model field is the operating
    // dial, not the verdict; verification does not change it.)
    // Facebook Marketplace + Craigslist: no official dropship provision found — NOT ESTABLISHED, verified:false.
    ebay: { model: 'buy-first', verified: true },
    'facebook-marketplace': { model: 'buy-first', verified: false },
    craigslist: { model: 'buy-first', verified: false },
    mercari: { model: 'buy-first', verified: true },
  },
  listCapPerDay: 0,
  podSupplier: null,
  craftedSuppliers: [],
  hardwareUnitsPerWeek: 0,
  killSwitch: false,
});

/** The marketplace folder tree under `root`. */
export function marketplaceDirs(root) {
  return Object.freeze({
    root,
    itemsDir: join(root, 'items'),
    registryFile: join(root, 'items.json'),
    dialsFile: join(root, 'dials.json'),
    ledgerFile: join(root, 'market-ledger.jsonl'),
    delistDir: join(root, 'delist-intents'),
  });
}

/** The default marketplace root: the `marketplace/` folder inside the office store's dir. */
export const defaultMarketRoot = (store) => join(store.dir, 'marketplace');

const itemDir = (dirs, id) => join(dirs.itemsDir, id);

const writeJson = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const writeJsonAtomic = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString('base64url')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
};

/** The market ledger: append-only, the office-ledger style — one JSON event per line, timestamped. */
const ledger = (dirs, event, now) => {
  mkdirSync(dirs.root, { recursive: true });
  appendFileSync(dirs.ledgerFile, `${JSON.stringify({ at: now(), ...event })}\n`);
};

/** The dials, ensured: the file is created with the conservative defaults on first read. */
export function readDials(root) {
  const dirs = marketplaceDirs(root);
  if (!existsSync(dirs.dialsFile)) writeJsonAtomic(dirs.dialsFile, { ...DEFAULT_DIALS });
  try {
    return { ...DEFAULT_DIALS, ...JSON.parse(readFileSync(dirs.dialsFile, 'utf8')) };
  } catch {
    return { ...DEFAULT_DIALS };
  }
}

/** Read the registry. A missing file is an empty registry — nothing has been sourced yet. */
export function loadRegistry(root) {
  const dirs = marketplaceDirs(root);
  try {
    const parsed = JSON.parse(readFileSync(dirs.registryFile, 'utf8'));
    return { schema: MARKETPLACE_REGISTRY_SCHEMA, items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { schema: MARKETPLACE_REGISTRY_SCHEMA, items: [] };
  }
}

const saveRegistry = (dirs, registry) => writeJsonAtomic(dirs.registryFile, registry);

/** One registry row by item id, or null. */
export function getItem(root, id) {
  return loadRegistry(root).items.find((row) => row.id === String(id ?? '')) ?? null;
}

/**
 * Register an item (or a merch product — the catalog rule is identical, spec §3): create its run
 * folder, write whichever stage records it arrives with, and add its ONE registry row. A duplicate
 * is refused — the same id twice, or the same source listing URL under a second id: the same physical
 * thing entering the registry twice is how an office double-sells, so it cannot enter at all.
 * Returns the registry row.
 */
export function registerItem(root, item = {}, { now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const kind = item.kind ?? 'resale';
  if (!ITEM_KINDS.includes(kind)) throw new Error(`unknown item kind: ${kind}`);
  if (item.reservedClass != null && !PROPOSAL_CLASSES.includes(item.reservedClass)) {
    throw new Error(`unknown reserved class: ${item.reservedClass} — a record names a class from the reserved set, or none`);
  }
  if (typeof item.title !== 'string' || !item.title) throw new Error('an item record names its title');
  const id = item.id ?? `item-${randomBytes(9).toString('base64url')}`;
  const sourceUrl = item.source?.url ?? item.sourceUrl ?? null;

  const registry = loadRegistry(root);
  if (registry.items.some((row) => row.id === id)) throw new Error(`duplicate item: ${id} is already registered`);
  if (sourceUrl && registry.items.some((row) => row.sourceUrl === sourceUrl)) {
    throw new Error(`duplicate item: source already registered as ${registry.items.find((row) => row.sourceUrl === sourceUrl).id} (${sourceUrl})`);
  }

  const at = now();
  const folder = itemDir(dirs, id);
  for (const stage of ITEM_STAGES) mkdirSync(join(folder, stage), { recursive: true });
  mkdirSync(join(folder, '02-listing', 'doors'), { recursive: true });

  const core = {
    title: item.title,
    condition: item.condition ?? null,
    photos: item.photos ?? [],
    price: item.price ?? null,
  };
  if (item.source) writeJson(join(folder, '00-source', 'source.json'), { schema: MARKETPLACE_ITEM_SCHEMA, item: id, ...item.source });
  if (item.verification) writeJson(join(folder, '01-verify', 'verification.json'), { schema: MARKETPLACE_ITEM_SCHEMA, item: id, ...item.verification });
  if (item.listing) {
    writeJson(join(folder, '02-listing', 'listing.json'), { schema: MARKETPLACE_ITEM_SCHEMA, ...core, ...item.listing, item: id });
  }

  const row = {
    id, kind, ...core,
    project: item.project ?? null,
    reservedClass: item.reservedClass ?? null,
    status: item.verification ? 'verified' : 'sourced',
    doors: [],
    sourceUrl,
    folder: join('items', id),
    createdAt: at, updatedAt: at,
    sold: null,
  };
  registry.items.push(row);
  saveRegistry(dirs, registry);
  ledger(dirs, { type: 'item-registered', item: id, kind }, now);
  return row;
}

/**
 * The listing record for an item: 02-listing/listing.json when a stage wrote one, else built from
 * the registry row's core fields (and written, so from then on the record exists on disk as the one
 * listing every door syndicates from).
 */
function listingRecord(dirs, row) {
  const path = join(itemDir(dirs, row.id), '02-listing', 'listing.json');
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const record = {
    schema: MARKETPLACE_ITEM_SCHEMA, item: row.id,
    title: row.title, condition: row.condition, photos: row.photos, price: row.price,
  };
  writeJson(path, record);
  return record;
}

/**
 * The syndication writer: from the item's ONE listing record, write one door file per door — a child
 * of the record, never a copy of the listing: each door file carries only the item it belongs to, the
 * door's name, the platform listing id (null until a real publish assigns one — this module makes no
 * marketplace calls), and the door's status, which starts at 'draft' (spec §2 stage 4: a draft is
 * never a published listing; publishing is a later, gated step). Doors default to the doors enabled
 * in dials.platformEnablement (an enablement naming a model other than 'neither'). The registry row
 * learns its doors and becomes 'listed'. Returns the door records written.
 */
export function syndicateItem(root, id, { doors = null, now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const registry = loadRegistry(root);
  const row = registry.items.find((r) => r.id === String(id ?? ''));
  if (!row) throw new Error(`unknown item: ${id}`);
  if (row.status === 'sold') throw new Error(`item ${id} is sold — a sold record syndicates nothing`);

  let names = doors;
  if (!names) {
    const dials = readDials(root);
    names = Object.entries(dials.platformEnablement ?? {})
      .filter(([, e]) => e && e.model && e.model !== 'neither')
      .map(([name]) => name);
  }
  names = [...new Set(names.map(String))];
  if (!names.length) throw new Error('no doors named and none enabled in dials.platformEnablement');

  listingRecord(dirs, row); // the one record exists before any door points at it
  const doorsDir = join(itemDir(dirs, row.id), '02-listing', 'doors');
  const written = [];
  for (const door of names) {
    const path = join(doorsDir, `${door}.json`);
    const prior = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    const record = prior ?? { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, door, listingId: null, status: 'draft' };
    record.updatedAt = now();
    writeJson(path, record);
    written.push(record);
    if (!row.doors.includes(door)) row.doors.push(door);
  }
  row.status = 'listed';
  row.updatedAt = now();
  saveRegistry(dirs, registry);
  ledger(dirs, { type: 'item-syndicated', item: row.id, doors: names }, now);
  return written;
}

/**
 * Record a sale: a buyer on one door, payment cleared (the sale is reported in, never taken here).
 * The record closes from itself, immediately (spec §2 stage 5): sale.json is written, the registry
 * row becomes 'sold' naming its door, the sold door's record becomes 'sold', and every OTHER door
 * gets a delist intent in delist-intents/ and a 'delist-queued' door status — one item, one sale.
 * A second sale on the same item is refused outright: the engine never sells one item twice.
 * Returns { item, sale, intents } — the intent records emitted, in door order.
 */
export function recordSale(root, id, { door, buyer = null, payment = null, price = null } = {}, { now = Date.now, onSale = null } = {}) {
  const dirs = marketplaceDirs(root);
  const registry = loadRegistry(root);
  const row = registry.items.find((r) => r.id === String(id ?? ''));
  if (!row) throw new Error(`unknown item: ${id}`);
  if (row.status === 'sold') throw new Error(`item ${id} already sold on ${row.sold?.door} — one item, one sale`);
  if (row.status !== 'listed') throw new Error(`item ${id} is ${row.status}, not listed — a sale arrives on a listed door`);
  if (!row.doors.includes(door)) throw new Error(`item ${id} has no door named ${door}`);

  const at = now();
  const sale = { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, door, buyer, payment, price: price ?? row.price, soldAt: at };
  writeJson(join(itemDir(dirs, row.id), '03-sale', 'sale.json'), sale);

  const doorsDir = join(itemDir(dirs, row.id), '02-listing', 'doors');
  const intents = [];
  for (const name of row.doors) {
    const path = join(doorsDir, `${name}.json`);
    const record = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, door: name, listingId: null, status: 'draft' };
    if (name === door) {
      record.status = 'sold';
    } else {
      record.status = 'delist-queued';
      const intent = {
        schema: MARKETPLACE_DELIST_SCHEMA, item: row.id, door: name,
        reason: `sold on ${door}`, soldDoor: door, emittedAt: at, state: 'queued',
      };
      writeJson(join(dirs.delistDir, `${row.id}--${name}.json`), intent);
      intents.push(intent);
      ledger(dirs, { type: 'delist-intent', item: row.id, door: name, reason: intent.reason }, now);
    }
    record.updatedAt = at;
    writeJson(path, record);
  }

  row.status = 'sold';
  row.sold = { door, at };
  row.updatedAt = at;
  saveRegistry(dirs, registry);
  ledger(dirs, { type: 'item-sold', item: row.id, door, price: sale.price }, now);
  // The sale-event hook point: when a host wires one (lib/money-call.mjs builds it from the
  // marketplace root's office-config.json — the buy-call fast path), the sale calls out AFTER it
  // is fully recorded. No hook wired, no call out: the sale is a fact here either way, and a hook
  // failure surfaces to the caller rather than silently un-recording a sale that already stands.
  if (typeof onSale === 'function') onSale({ root, item: row, sale, intents });
  return { item: row, sale, intents };
}

// ── Stage 1: the sold-comp verifier (spec §2.1 Stage 1, dials §2.3) ─────────────────────────────
//
// The skill's rule, non-negotiable: value comes from recent SOLD listings, never asking prices.
// A sourcing stage (a later build) drops sold-comp records into the item's 01-verify/ folder as
// comps.json — an array (or { comps: [...] }) of { platform, soldPrice, soldAt, fees }, where fees
// is either the comp's total fees as a number or a { platform, payment } split. THIS module makes
// no marketplace calls: it reads those records, keeps the ones inside the recency window, and does
// the arithmetic in the open:
//
//   verified value  = median of the recent comps' sold prices
//   fee math        = the comps' own fee rates (medians of platform / payment / total per sale),
//                     applied to the verified value — the fee structure the market actually charged
//   verified spread = verified value − (asking + platform fees + payment fees + shipping + packaging)
//
// The verdict is recorded either way, as verification.json plus a market-ledger entry. Too few
// recent comps, no asking price on record, or a spread below the min-spread dial → verdict
// 'not-fit' with the numbers (or the honest nulls) shown — never a padded value, never a comp
// borrowed from outside the window to make the count. On 'fit' the registry row becomes 'verified'
// and carries the verified value and spread.

const DAY_MS = 86_400_000;
const round2 = (n) => Math.round(n * 100) / 100;
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** A raw comp record → { platform, soldPrice, soldAt (ms), fees: { platform, payment, total } } — or null when unusable. */
function normalizeComp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const soldPrice = numOrNull(raw.soldPrice);
  if (soldPrice === null || soldPrice <= 0) return null;
  const soldAt = typeof raw.soldAt === 'number' ? raw.soldAt : Date.parse(raw.soldAt ?? '');
  if (!Number.isFinite(soldAt)) return null;
  let platform = null; let payment = null; let total = null;
  if (typeof raw.fees === 'number' && Number.isFinite(raw.fees)) {
    total = raw.fees;
  } else if (raw.fees && typeof raw.fees === 'object') {
    platform = numOrNull(raw.fees.platform);
    payment = numOrNull(raw.fees.payment);
    total = numOrNull(raw.fees.total) ?? (platform !== null || payment !== null ? (platform ?? 0) + (payment ?? 0) : null);
  }
  return { platform: typeof raw.platform === 'string' ? raw.platform : null, soldPrice, soldAt, fees: { platform, payment, total } };
}

/** The comp records a sourcing stage left in the item's 01-verify/ folder. Missing file = no comps. */
function readComps(dirs, id) {
  const path = join(itemDir(dirs, id), '01-verify', 'comps.json');
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : parsed?.comps;
  if (!Array.isArray(list)) throw new Error(`comps.json for ${id} is neither an array nor { comps: [...] }`);
  return list;
}

/**
 * Verify one resale item against its sold comps. `shipping` / `packaging` come from the call, else
 * the item's source record, else 0 — whichever values were used are written into the record, so the
 * spread's arithmetic always re-checks from the file. Returns the verification record (also written
 * to 01-verify/verification.json).
 */
export function verifyItem(root, id, { shipping = null, packaging = null, now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const registry = loadRegistry(root);
  const row = registry.items.find((r) => r.id === String(id ?? ''));
  if (!row) throw new Error(`unknown item: ${id}`);
  if (row.kind !== 'resale') throw new Error(`item ${id} is ${row.kind} — sold-comp verification is a resale stage`);
  if (row.status === 'sold') throw new Error(`item ${id} is sold — its verification is closed`);

  const dials = readDials(root);
  const at = now();
  const folder = itemDir(dirs, row.id);

  const sourcePath = join(folder, '00-source', 'source.json');
  const source = existsSync(sourcePath) ? JSON.parse(readFileSync(sourcePath, 'utf8')) : {};
  const asking = numOrNull(source.askingPrice) ?? numOrNull(source.asking) ?? numOrNull(row.price);
  const ship = numOrNull(shipping) ?? numOrNull(source.shipping) ?? 0;
  const pack = numOrNull(packaging) ?? numOrNull(source.packaging) ?? 0;

  const rawComps = readComps(dirs, row.id);
  const windowStart = at - dials.compRecencyDays * DAY_MS;
  const recent = [];
  let staleCount = 0; let unusableCount = 0;
  for (const raw of rawComps) {
    const comp = normalizeComp(raw);
    if (!comp) { unusableCount++; continue; }
    if (comp.soldAt < windowStart || comp.soldAt > at) { staleCount++; continue; }
    recent.push(comp);
  }
  const compsUsed = recent.map((c) => ({
    platform: c.platform, soldPrice: c.soldPrice, soldAt: new Date(c.soldAt).toISOString(), fees: c.fees,
  }));
  const compCounts = { recorded: rawComps.length, used: recent.length, stale: staleCount, unusable: unusableCount };

  const record = (fields) => {
    const verification = {
      schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, stage: 'resale-verify', verifiedAt: at,
      dials: { compRecencyDays: dials.compRecencyDays, minComps: dials.minComps, minSpread: dials.minSpread },
      comps: compCounts, compsUsed,
      asking, shipping: ship, packaging: pack,
      ...fields,
    };
    writeJson(join(folder, '01-verify', 'verification.json'), verification);
    return verification;
  };
  const notFit = (reason, fields = {}) => {
    const verification = record({ verdict: 'not-fit', reason, verifiedValue: null, fees: null, verifiedSpread: null, ...fields });
    ledger(dirs, { type: 'item-verify-not-fit', item: row.id, reason }, now);
    return verification;
  };

  if (!recent.length) return notFit(`no sold comps inside the ${dials.compRecencyDays}-day window — value is never taken from asking prices`);
  if (recent.length < dials.minComps) {
    return notFit(`only ${recent.length} recent sold comp(s) — the dial requires ${dials.minComps}; a thinner count is recorded, never padded`);
  }
  if (asking === null) return notFit('no asking price on record (source or registry) — the spread cannot be computed honestly');

  // Verified value: the median of what the item actually sold for, recently.
  const verifiedValue = round2(median(recent.map((c) => c.soldPrice)));

  // Fee math: each comp's fee rates against its own sold price, median per component, applied to
  // the verified value. When every used comp reports the platform/payment split, the total is the
  // split's sum, so the record's arithmetic is exact; otherwise the total rides the total rate and
  // the split is recorded as unknown (null) rather than invented.
  const rate = (pick) => {
    const rates = recent.map(pick).filter((r) => r !== null);
    return rates.length ? median(rates) : null;
  };
  const platformRate = rate((c) => (c.fees.platform !== null ? c.fees.platform / c.soldPrice : null));
  const paymentRate = rate((c) => (c.fees.payment !== null ? c.fees.payment / c.soldPrice : null));
  const totalRate = rate((c) => (c.fees.total !== null ? c.fees.total / c.soldPrice : null));
  let platformFees = null; let paymentFees = null; let totalFees = null;
  if (platformRate !== null && paymentRate !== null) {
    platformFees = round2(verifiedValue * platformRate);
    paymentFees = round2(verifiedValue * paymentRate);
    totalFees = round2(platformFees + paymentFees);
  } else if (totalRate !== null) {
    totalFees = round2(verifiedValue * totalRate);
  } else {
    totalFees = 0; // comps carried no fee data at all — recorded as zero, in the open
  }
  const fees = { platformRate, paymentRate, totalRate, platform: platformFees, payment: paymentFees, total: totalFees };

  // Verified spread, exactly as the spec defines it.
  const verifiedSpread = round2(verifiedValue - (asking + totalFees + ship + pack));
  const minSpread = dials.minSpread ?? { absolute: 0, pct: 0 };
  const costBasis = asking + totalFees + ship + pack;
  const minSpreadRequired = round2(Math.max(minSpread.absolute ?? 0, (costBasis * (minSpread.pct ?? 0)) / 100));
  const numbers = { verifiedValue, fees, verifiedSpread, minSpreadRequired };

  if (verifiedSpread < minSpreadRequired) {
    return notFit(`verified spread ${verifiedSpread} is below the min-spread dial (${minSpreadRequired})`, numbers);
  }

  const verification = record({ verdict: 'fit', reason: null, ...numbers });
  row.status = 'verified';
  row.verifiedValue = verifiedValue;
  row.verifiedSpread = verifiedSpread;
  row.updatedAt = at;
  saveRegistry(dirs, registry);
  ledger(dirs, { type: 'item-verified', item: row.id, verifiedValue, verifiedSpread }, now);
  return verification;
}

// ── Stage 3: envelope-checked acquisition (spec §2.1 Stage 3, dials §2.3) ─────────────────────
//
// The buy-first acquire step. The arithmetic is done in the open, from the Stage 1 record:
//
//   total acquisition cost = asking + platform/payment fees + shipping
//
// (asking and the fee math are read back out of 01-verify/verification.json — the numbers Stage 1
// already proved — and shipping is the caller's, else the source record's, else the verification
// record's, else 0; whichever values were used are written into the acquisition record so the
// total re-checks from the files.)
//
// The envelope decides, exactly as the spec's §0/Stage 3 rule states:
//   • An envelope is SET only when both dials are numbers above zero (buyEnvelopePerOrder and
//     buyEnvelopePerDay). The conservative default (null/0) is NO envelope: every buy is a
//     proposal. A set envelope executes only when the cost fits the per-order cap AND the day's
//     already-acquired total + this cost fits the per-day cap.
//   • Inside the envelope → the buy executes under standing authority through the INJECTED rail
//     ({ purchase(item, cost) → receipt }). On the rail's receipt the item becomes 'acquired':
//     the acquisition fields land in 00-source/source.json, the registry row carries the summary,
//     and the market ledger records the buy WITH the envelope check numbers (both limits, the
//     day total before and after) so the standing authority's arithmetic is itself auditable.
//   • Breaching the envelope, no envelope set, or no rail wired → NO purchase. The buy files as a
//     buy-batch proposal through recordBuyBatchProposal (the money-call door: money-out class,
//     evidence.kind 'buy-batch') and the item is marked 'buy-proposed' — the owner's word on the
//     daily call is what moves it from there, and the office never becomes the spender.
//   • A rail failure or refusal → the item stays 'verified', the failure is ledgered with the
//     rail's reason, and nothing partial is written: no acquisition record, no status change.

/** What the office has already acquired today (UTC), summed from the market ledger's own record. */
export function acquisitionDayTotal(root, { now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const day = new Date(now()).toISOString().slice(0, 10);
  let total = 0;
  try {
    for (const line of readFileSync(dirs.ledgerFile, 'utf8').trim().split('\n')) {
      if (!line) continue;
      const e = JSON.parse(line);
      if (e.type === 'item-acquired' && typeof e.at === 'number' && typeof e.cost === 'number'
        && new Date(e.at).toISOString().slice(0, 10) === day) total += e.cost;
    }
  } catch { /* no ledger yet — nothing has been acquired */ }
  return round2(total);
}

/**
 * Acquire one verified resale item (Stage 3). Returns one of:
 *   { outcome: 'acquired', cost, receipt, acquisition }
 *   { outcome: 'proposed', proposal, cost, reason }   — no purchase happened
 *   { outcome: 'failed', cost, reason }               — the rail was tried and refused/failed
 * Throws only on misuse (unknown item, not a verified fit, or a proposal-path buy with no office
 * store to file through). `rail` is the injected purchase rail; `officeStore` is the office store
 * the buy-batch proposal door writes to (required exactly when the buy becomes a proposal).
 */
export async function acquireItem(root, id, { rail = null, officeStore = null, seat = null, shipping = null, now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const registry = loadRegistry(root);
  const row = registry.items.find((r) => r.id === String(id ?? ''));
  if (!row) throw new Error(`unknown item: ${id}`);
  if (row.kind !== 'resale') throw new Error(`item ${id} is ${row.kind} — Stage 3 acquisition is a resale stage`);
  if (row.status !== 'verified') throw new Error(`item ${id} is ${row.status}, not verified — Stage 3 acquires only a verified fit`);

  const folder = itemDir(dirs, row.id);
  const verificationPath = join(folder, '01-verify', 'verification.json');
  const verification = existsSync(verificationPath) ? JSON.parse(readFileSync(verificationPath, 'utf8')) : null;
  if (!verification || verification.verdict !== 'fit') {
    throw new Error(`item ${id} has no fit verification on record — Stage 3 never buys on an unproven value`);
  }

  // Total acquisition cost, from the Stage 1 record's own numbers.
  const asking = numOrNull(verification.asking);
  if (asking === null) throw new Error(`item ${id}'s verification carries no asking price — the cost cannot be computed honestly`);
  const vf = verification.fees ?? {};
  const feePlatform = numOrNull(vf.platform);
  const feePayment = numOrNull(vf.payment);
  const feeTotal = feePlatform !== null && feePayment !== null
    ? round2(feePlatform + feePayment)
    : (numOrNull(vf.total) ?? 0);
  const fees = { platform: feePlatform, payment: feePayment, total: feeTotal };
  const sourcePath = join(folder, '00-source', 'source.json');
  const source = existsSync(sourcePath) ? JSON.parse(readFileSync(sourcePath, 'utf8')) : {};
  const ship = numOrNull(shipping) ?? numOrNull(source.shipping) ?? numOrNull(verification.shipping) ?? 0;
  const cost = round2(asking + feeTotal + ship);

  // The envelope check, with every number kept for the record.
  const dials = readDials(root);
  const perOrder = numOrNull(dials.buyEnvelopePerOrder);
  const perDay = numOrNull(dials.buyEnvelopePerDay);
  const daySpentBefore = acquisitionDayTotal(root, { now });
  const envelope = { perOrder, perDay, daySpentBefore };

  let proposalReason = null;
  if (!(perOrder > 0) || !(perDay > 0)) {
    proposalReason = 'no buy envelope is set in dials — until the owner sets one, every buy is a proposal';
  } else if (cost > perOrder) {
    proposalReason = `cost ${cost} breaches the per-order envelope (${perOrder})`;
  } else if (round2(daySpentBefore + cost) > perDay) {
    proposalReason = `cost ${cost} would take the day's buys to ${round2(daySpentBefore + cost)}, past the per-day envelope (${perDay})`;
  } else if (!rail || typeof rail.purchase !== 'function') {
    proposalReason = 'the buy fits the envelope but no purchase rail is wired — the marketplace checkout rail is a named seam, not built';
  }

  if (proposalReason) {
    if (!officeStore) throw new Error('this buy becomes a proposal — acquireItem needs the office store to file it through recordBuyBatchProposal');
    const summary = `Buy ${row.title} for $${cost} (asking $${asking} + fees $${feeTotal} + shipping $${ship})`
      + ` — verified value $${verification.verifiedValue}, verified spread $${verification.verifiedSpread}. ${proposalReason}.`;
    const proposal = recordBuyBatchProposal(officeStore, {
      seat,
      summary,
      evidence: {
        item: row.id, title: row.title, cost, asking, fees, shipping: ship,
        verifiedValue: verification.verifiedValue ?? null, verifiedSpread: verification.verifiedSpread ?? null,
        reason: proposalReason, envelope,
      },
    });
    row.status = 'buy-proposed';
    row.buyProposal = { proposal, cost, reason: proposalReason, at: now() };
    row.updatedAt = now();
    saveRegistry(dirs, registry);
    ledger(dirs, { type: 'item-buy-proposed', item: row.id, proposal, cost, reason: proposalReason }, now);
    return { outcome: 'proposed', proposal, cost, reason: proposalReason };
  }

  // Inside the envelope: execute through the injected rail. A failure or refusal leaves the item
  // exactly as it was — verified, unpurchased, the reason on the ledger.
  let receipt;
  try {
    receipt = await rail.purchase({ ...row }, cost);
  } catch (err) {
    ledger(dirs, { type: 'buy-failed', item: row.id, cost, reason: err.message }, now);
    return { outcome: 'failed', cost, reason: err.message };
  }
  if (!receipt || receipt.ok === false || receipt.refused) {
    const reason = (receipt && typeof receipt.reason === 'string' && receipt.reason) || 'the rail refused the purchase without a reason';
    ledger(dirs, { type: 'buy-failed', item: row.id, cost, reason }, now);
    return { outcome: 'failed', cost, reason };
  }

  const at = now();
  const daySpentAfter = round2(daySpentBefore + cost);
  const acquisition = {
    totalCost: cost, asking, fees, shipping: ship,
    rail: receipt.rail ?? null, receipt, acquiredAt: at,
    envelope: { perOrder, perDay, daySpentBefore, daySpentAfter },
  };
  const sourceRecord = existsSync(sourcePath) ? JSON.parse(readFileSync(sourcePath, 'utf8')) : { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id };
  sourceRecord.acquisition = acquisition;
  writeJson(sourcePath, sourceRecord);

  row.status = 'acquired';
  row.acquisition = { totalCost: cost, acquiredAt: at, receipt: receipt.receiptId ?? receipt.id ?? null };
  row.updatedAt = at;
  saveRegistry(dirs, registry);
  ledger(dirs, {
    type: 'item-acquired', item: row.id, cost,
    envelopePerOrder: perOrder, envelopePerDay: perDay, daySpentBefore, daySpentAfter,
  }, now);
  return { outcome: 'acquired', cost, receipt, acquisition };
}

// ── The market-floor close (Phase 6, lib/market.mjs) ──────────────────────────────────────────
//
// recordSale closes a sale that arrived on a DOOR. The Phase 6 market floor settles a consented
// order INSIDE the office economy, where there is no door — so the close lives here, in the
// registry's own module, in recordSale's exact shape: sale.json is written (door: 'market', the
// offer named), the row becomes 'sold', and every door the row carries is delist-queued with an
// intent — one item, one sale, wherever the sale arrived. The money itself is NOT this module's
// business: settlement moves value through the teller (lib/teller.mjs) and only then calls this
// close, so the office keeps exactly one money path. A sold row refuses: never twice.

/**
 * Close a market-floor sale on an item. Called by lib/market.mjs's settlement AFTER the order's
 * consent is on the office ledger and the value has moved through the teller. Returns
 * { item, sale, intents } in recordSale's shape.
 */
export function recordMarketSale(root, id, { buyer = null, payment = null, price = null, offer = null } = {}, { now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const registry = loadRegistry(root);
  const row = registry.items.find((r) => r.id === String(id ?? ''));
  if (!row) throw new Error(`unknown item: ${id}`);
  if (row.status === 'sold') throw new Error(`item ${id} already sold on ${row.sold?.door} — one item, one sale`);

  const at = now();
  const sale = { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, door: 'market', offer, buyer, payment, price: price ?? row.price, soldAt: at };
  writeJson(join(itemDir(dirs, row.id), '03-sale', 'sale.json'), sale);

  const doorsDir = join(itemDir(dirs, row.id), '02-listing', 'doors');
  const intents = [];
  for (const name of row.doors) {
    const path = join(doorsDir, `${name}.json`);
    const record = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { schema: MARKETPLACE_ITEM_SCHEMA, item: row.id, door: name, listingId: null, status: 'draft' };
    record.status = 'delist-queued';
    record.updatedAt = at;
    writeJson(path, record);
    const intent = {
      schema: MARKETPLACE_DELIST_SCHEMA, item: row.id, door: name,
      reason: 'sold on the market floor', soldDoor: 'market', emittedAt: at, state: 'queued',
    };
    writeJson(join(dirs.delistDir, `${row.id}--${name}.json`), intent);
    intents.push(intent);
    ledger(dirs, { type: 'delist-intent', item: row.id, door: name, reason: intent.reason }, now);
  }

  row.status = 'sold';
  row.sold = { door: 'market', at };
  row.updatedAt = at;
  saveRegistry(dirs, registry);
  ledger(dirs, { type: 'item-sold', item: row.id, door: 'market', price: sale.price }, now);
  return { item: row, sale, intents };
}
