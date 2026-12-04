// lib/merch.mjs — K Office: the merch catalog writer and its gates (marketplace-engines spec §3;
// program items 32 + 33). Merch rides the marketplace registry (lib/marketplace.mjs): the catalog
// rule is identical (spec §1 + §3) — ONE product record per product, doors as children, and the
// full product record lives in the item's 00-source/source.json, the product + art record. This
// module adds what merch needs on top of that foundation:
//
//   - The catalog writer: a product record is refused unless it names its locked-art source
//     (spec §3.2 — designs come from locked original art only). There is no art-less merch.
//   - The line rule: every record carries its product line. A Solomon-line record is its own
//     representation under Solomon's closed/paid rules (spec §3.1) — it never lists on a
//     Kingmaker-free door and never appears in a Kingmaker-free catalog.
//   - The listing writer + claim-lint (the honesty gate, spec §3.4): a listing is emitted only
//     from verified claims. Every functional claim (attenuation dB, cut resistance, heating,
//     silence, anti-tracking, anti-surveillance) must carry a verification reference or the
//     writer refuses, naming the claim. Claim-shaped words in a title or extra copy with no
//     verified claim behind them refuse the same way. Unverified claims never print in a
//     softer form — they do not print at all.
//   - The lawyer-first gate (spec §3.4): ballistic / body-armor wording is refused OUTRIGHT by
//     the lint — no reference clears it in this build; the aramid lane is cut/slash-resistant
//     workwear wording only. "Kevlar" is a DuPont trademark: refused in copy unless the record
//     carries the licensed flag; when it passes, the flag is recorded on the emitted listing.
//   - The pre-listing gates a record carries (the anti-Flock naming/trademark check, spec §3.4):
//     a gate still pending refuses the listing, naming the gate.
//   - The supplier seams. POD (spec §3.3): supplier selection is NOT ESTABLISHED — no vendor is
//     named, no account exists. The production supplier is an injected interface
//     ({ submitOrder(product, variant, buyer) → receipt }); with none injected and none in
//     dials, ordering refuses and names the seam. Crafted (spec §3.4) is made-to-order, never
//     stocked: order → production intent ({ submitProduction(...) → receipt,
//     confirmCompletion(order) → fulfillment receipt }) → fulfillment on completion.
//
// Orders are files, like everything in this office: the order record in merch-orders/, the
// intent in order-intents/ (moved, never copied, as it changes state), receipts recorded back
// onto the one order record, and door statuses updated FROM the product's one record.

import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MARKETPLACE_ITEM_SCHEMA, getItem, loadRegistry, marketplaceDirs, readDials, registerItem, syndicateItem,
} from './marketplace.mjs';
import { LAUNCH_PRODUCTS } from './merch-catalog.mjs';

export const MERCH_ORDER_SCHEMA = 'kingmaker.k-office/merch-order/1';
export const MERCH_INTENT_SCHEMA = 'kingmaker.k-office/merch-order-intent/1';
export const MERCH_LISTING_SCHEMA = 'kingmaker.k-office/merch-listing/1';

export const MERCH_LINES = Object.freeze(['kingmaker', 'scripture-armor', 'hoid-dismas', 'ronin-inc', 'solomon']);
export const MERCH_TIERS = Object.freeze(['pod', 'crafted', 'wearables', 'hardware']);

/** Doors that are Kingmaker-free surfaces. A Solomon-line record never rides one (spec §3.1). */
export const KINGMAKER_FREE_DOORS = Object.freeze(['kingmaker-free-store', 'kingmaker-free']);

/** The functional claim kinds the honesty gate knows (spec §3.4). */
export const CLAIM_KINDS = Object.freeze([
  'faraday-attenuation', 'anti-tracking', 'anti-surveillance', 'cut-resistance', 'heating', 'silence',
]);

// Claim-shaped words in free copy (title / extra lines) → the claim kind that must be verified
// behind them. A word with no verified claim of its kind refuses the listing: the copy may not
// imply what the record cannot prove.
const CLAIM_WORDS = Object.freeze([
  { pattern: /faraday|attenuat/i, kind: 'faraday-attenuation' },
  { pattern: /anti-tracking|rfid shield/i, kind: 'anti-tracking' },
  { pattern: /anti-surveillance|alpr|camera-defeat/i, kind: 'anti-surveillance' },
  { pattern: /cut[-\s]?resist|slash[-\s]?resist/i, kind: 'cut-resistance' },
  { pattern: /heated|heating element/i, kind: 'heating' },
  { pattern: /silent|silence|sound-dampen/i, kind: 'silence' },
]);

// The lawyer-first gate: ballistic / body-armor wording. Refused outright — a verification
// reference does NOT clear ballistic language; only a lawyer-reviewed lane (not built) could,
// and until one exists the lint is the wall (spec §3.4: gated before it is ever listed).
const BALLISTIC_WORDS = /\b(ballistic|bulletproof|bullet-proof|body\s*armor|body\s*armour|bullet[-\s]?resist\w*|stops?\s+(a\s+)?bullets?|nij\s*(level|rated|iii|iv))\b/i;
const KEVLAR_WORD = /\bkevlar\b/i;

const merchDirs = (root) => {
  const dirs = marketplaceDirs(root);
  return Object.freeze({
    ...dirs,
    ordersDir: join(root, 'merch-orders'),
    intentsDir: join(root, 'order-intents'),
  });
};

const writeJson = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const ledger = (dirs, event, now) => {
  mkdirSync(dirs.root, { recursive: true });
  appendFileSync(dirs.ledgerFile, `${JSON.stringify({ at: now(), ...event })}\n`);
};

/**
 * The catalog writer. Creates the product's ONE record through the marketplace registry
 * (kind 'merch', the product record as its 00-source record). Refusals, in order: an unknown
 * line or tier; a record naming no locked-art source (locked-art-only, enforced here — spec
 * §3.2); a crafted record carrying stock/inventory (crafted is made-to-order, never stocked,
 * spec §3.4); a claim of an unknown kind. Returns { row, product }.
 */
export function createMerchProduct(root, product = {}, { now = Date.now } = {}) {
  if (!MERCH_LINES.includes(product.line)) {
    throw new Error(`merch product "${product.title ?? ''}" names no valid product line (${MERCH_LINES.join(' / ')}) — every record carries its line`);
  }
  if (!MERCH_TIERS.includes(product.tier)) {
    throw new Error(`merch product "${product.title}" names no valid tier (${MERCH_TIERS.join(' / ')})`);
  }
  const artFiles = Array.isArray(product.art?.files) ? product.art.files.filter((f) => typeof f === 'string' && f) : [];
  if (!artFiles.length) {
    throw new Error(`refused: merch product "${product.title}" names no locked-art source — designs come from locked original art only (spec §3.2)`);
  }
  if (product.tier === 'crafted' && (product.stock !== undefined || product.inventory !== undefined)) {
    throw new Error(`refused: crafted product "${product.title}" carries stock/inventory — crafted is made-to-order and never stocked (spec §3.4)`);
  }
  for (const claim of product.claims ?? []) {
    if (!CLAIM_KINDS.includes(claim.kind)) throw new Error(`merch product "${product.title}" carries a claim of unknown kind: ${claim.kind}`);
  }
  const record = {
    line: product.line,
    tier: product.tier,
    art: { files: artFiles, note: product.art.note ?? null },
    design: product.design ?? {},
    ...(product.embroidery ? { embroidery: product.embroidery } : {}),
    ...(product.gates ? { gates: product.gates } : {}),
    variants: product.variants ?? [],
    claims: product.claims ?? [],
    trademarkLicensed: product.trademarkLicensed === true,
    baseCost: product.baseCost ?? null,
  };
  const row = registerItem(root, {
    id: product.id,
    kind: 'merch',
    title: product.title,
    price: product.price ?? null,
    project: product.line,
    source: record,
  }, { now });
  ledger(marketplaceDirs(root), { type: 'merch-product-registered', item: row.id, line: record.line, tier: record.tier }, now);
  return { row, product: { id: row.id, title: row.title, price: row.price, ...record } };
}

/** The full merch product record for an item id (its 00-source record), or null. */
export function getMerchProduct(root, id) {
  const row = getItem(root, id);
  if (!row || row.kind !== 'merch') return null;
  const sourcePath = join(root, 'items', row.id, '00-source', 'source.json');
  if (!existsSync(sourcePath)) return null;
  const { schema, item, ...record } = readJson(sourcePath);
  void schema; void item;
  return { id: row.id, title: row.title, price: row.price, ...record };
}

/** The merch catalog: one entry per product record. `surface: 'kingmaker-free'` excludes the Solomon line (spec §3.1). */
export function listMerchCatalog(root, { surface = null } = {}) {
  return loadRegistry(root).items
    .filter((row) => row.kind === 'merch')
    .map((row) => getMerchProduct(root, row.id))
    .filter(Boolean)
    .filter((p) => !(surface === 'kingmaker-free' && p.line === 'solomon'))
    .map((p) => ({ id: p.id, title: p.title, line: p.line, tier: p.tier, status: getItem(root, p.id).status }));
}

/**
 * The claim-lint (the honesty gate + the lawyer-first gate). Pure: takes a product record and
 * the copy lines that would print, returns { claims, flags } — the verified claims allowed to
 * print and the recorded flags — or throws, naming exactly what refused and why.
 */
export function lintMerchListing(product, copyLines = []) {
  // Pre-listing gates the record carries (anti-Flock naming/trademark check first: the name
  // itself may not print until the check passes).
  const naming = product.gates?.namingTrademarkCheck;
  if (naming && naming.status !== 'passed') {
    throw new Error(`pre-listing gate: "${product.title}" carries a naming/trademark check still ${naming.status} — the anti-Flock line name is checked before it is ever listed (spec §3.4)`);
  }
  const claims = product.claims ?? [];
  for (const claim of claims) {
    if (!claim.verificationRef) {
      throw new Error(`honesty gate: claim "${claim.text}" (${claim.kind}) on "${product.title}" carries no verification reference — unverified claims do not print (spec §3.4)`);
    }
  }
  const allCopy = [product.title, ...(product.design?.slogan ? [product.design.slogan] : []), ...copyLines, ...claims.map((c) => c.text)].join('\n');
  const ballistic = allCopy.match(BALLISTIC_WORDS);
  if (ballistic) {
    throw new Error(`lawyer-first gate: ballistic/body-armor wording refused outright — "${ballistic[0]}" in copy for "${product.title}"; the aramid lane is cut/slash-resistant workwear wording only, and ballistic language waits on lawyer review (spec §3.4)`);
  }
  const flags = {};
  if (KEVLAR_WORD.test(allCopy)) {
    if (product.trademarkLicensed !== true) {
      throw new Error(`trademark gate: "Kevlar" is a DuPont trademark and prints only under license — "${product.title}" carries no licensed flag; generic aramid is the wording (spec §3.4)`);
    }
    flags.trademark = { kevlar: 'licensed', recordedAt: 'listing' };
  }
  const verifiedKinds = new Set(claims.map((c) => c.kind));
  for (const line of [product.title, ...copyLines]) {
    for (const { pattern, kind } of CLAIM_WORDS) {
      if (pattern.test(line) && !verifiedKinds.has(kind)) {
        throw new Error(`honesty gate: copy "${line}" asserts a ${kind} claim with no verified claim behind it on "${product.title}" — the claim does not print (spec §3.4)`);
      }
    }
  }
  return { claims, flags };
}

/**
 * The listing writer: lint the record, then write THE listing record (02-listing/listing.json)
 * carrying only the verified claims and the recorded flags. Refuses (via the lint) rather than
 * emitting a listing with an unverified claim, a ballistic word, an unlicensed trademark, or a
 * pending pre-listing gate. Returns the listing record written.
 */
export function emitMerchListing(root, id, { copy = [], now = Date.now } = {}) {
  const dirs = marketplaceDirs(root);
  const product = getMerchProduct(root, id);
  if (!product) throw new Error(`unknown merch product: ${id}`);
  const { claims, flags } = lintMerchListing(product, copy);
  const listing = {
    schema: MERCH_LISTING_SCHEMA,
    item: product.id,
    title: product.title,
    line: product.line,
    tier: product.tier,
    price: product.price,
    art: product.art,
    ...(product.embroidery ? { embroidery: product.embroidery } : {}),
    copy: [...copy],
    claims: claims.map((c) => ({ kind: c.kind, text: c.text, verificationRef: c.verificationRef })),
    flags,
    emittedAt: now(),
  };
  writeJson(join(root, 'items', product.id, '02-listing', 'listing.json'), listing);
  ledger(dirs, { type: 'merch-listing-emitted', item: product.id, line: product.line, tier: product.tier }, now);
  return listing;
}

/**
 * Merch syndication: the listing is emitted (and so linted) first — no door opens on an
 * unlinted listing — then the marketplace syndication writer writes the door children from the
 * one record. A Solomon-line product refuses any Kingmaker-free door (K/S separation, §3.1).
 */
export function syndicateMerch(root, id, { doors = null, copy = [], now = Date.now } = {}) {
  const product = getMerchProduct(root, id);
  if (!product) throw new Error(`unknown merch product: ${id}`);
  if (product.line === 'solomon' && Array.isArray(doors)) {
    const bad = doors.filter((d) => KINGMAKER_FREE_DOORS.includes(d));
    if (bad.length) {
      throw new Error(`K/S separation: Solomon-line product "${product.title}" never lists on a Kingmaker-free door (${bad.join(', ')}) — Solomon merch rides Solomon's own paid channels only (spec §3.1)`);
    }
  }
  emitMerchListing(root, id, { copy, now });
  return syndicateItem(root, id, { doors, now });
}

const resolveSupplier = (product, injected, dials) => {
  if (injected) return injected;
  if (product.tier === 'pod') {
    if (dials.podSupplier) {
      throw new Error(`POD supplier seam: dials names "${dials.podSupplier}" but no supplier integration exists — supplier selection is a build step and no account exists (spec §3.3)`);
    }
    throw new Error('POD supplier seam: no supplier configured — the production POD supplier is a named seam, not an account; supplier selection is a build step (spec §3.3)');
  }
  throw new Error(`crafted supplier seam: no made-to-order supplier injected for "${product.title}" and none is established — supplier verification is a build step (spec §3.4)`);
};

const updateDoorsFromOrder = (dirs, product, order, now) => {
  const row = getItem(dirs.root, product.id);
  if (!row) return;
  for (const door of row.doors) {
    const path = join(dirs.itemsDir, product.id, '02-listing', 'doors', `${door}.json`);
    if (!existsSync(path)) continue;
    const record = readJson(path);
    record.status = 'open';
    record.lastOrder = order.id;
    record.lastSupplierReceipt = order.supplierReceipt?.id ?? null;
    record.updatedAt = now();
    writeJson(path, record);
  }
};

/**
 * Place an order against a product record. Payment must already be cleared — the order record
 * carries the cleared payment fact; this module takes no payment (the X Money gate, spec §0:
 * settlement is Robbie's rail; the office records consent and receipts). POD: order → POD order
 * intent → supplier receipt, and the product's doors update from the one record. Crafted:
 * order → production intent (made-to-order) → production receipt; fulfillment lands through
 * completeMerchOrder when the supplier confirms completion. Returns the order record.
 */
export function placeMerchOrder(root, { productId, variant = null, buyer = null, payment = null } = {}, { supplier = null, now = Date.now } = {}) {
  const dirs = merchDirs(root);
  const product = getMerchProduct(root, productId);
  if (!product) throw new Error(`unknown merch product: ${productId}`);
  if (product.tier !== 'pod' && product.tier !== 'crafted') {
    throw new Error(`merch product "${product.title}" is tier ${product.tier} — ordering is built for the pod and crafted tiers`);
  }
  if (!payment || payment.cleared !== true) {
    throw new Error(`order refused for "${product.title}": payment must clear before fulfillment — a payment record with cleared: true is required`);
  }
  if (variant !== null && product.variants.length && !product.variants.some((v) => v.id === variant || v.name === variant)) {
    throw new Error(`unknown variant "${variant}" for "${product.title}"`);
  }
  const resolved = resolveSupplier(product, supplier, readDials(root));

  const at = now();
  const orderId = `order-${randomBytes(9).toString('base64url')}`;
  const orderClass = product.tier === 'pod' ? 'print-on-demand' : 'made-to-order';
  const order = {
    schema: MERCH_ORDER_SCHEMA,
    id: orderId,
    product: product.id,
    title: product.title,
    line: product.line,
    tier: product.tier,
    class: orderClass,
    variant,
    buyer,
    payment: { cleared: true, ref: payment.ref ?? null },
    status: 'ordered',
    supplierReceipt: null,
    fulfillmentReceipt: null,
    placedAt: at,
    updatedAt: at,
  };
  writeJson(join(dirs.ordersDir, `${orderId}.json`), order);

  const intent = {
    schema: MERCH_INTENT_SCHEMA,
    order: orderId,
    product: product.id,
    class: orderClass,
    state: 'queued',
    emittedAt: at,
  };
  const intentPath = join(dirs.intentsDir, `${orderId}.json`);
  writeJson(intentPath, intent);
  ledger(dirs, { type: 'merch-order-placed', item: product.id, order: orderId, class: orderClass }, now);

  if (product.tier === 'pod') {
    const receipt = resolved.submitOrder(product, variant, buyer);
    order.supplierReceipt = receipt ?? null;
    order.status = 'submitted';
  } else {
    if (typeof resolved.submitProduction !== 'function') {
      throw new Error(`crafted supplier seam: the injected supplier for "${product.title}" has no submitProduction — made-to-order runs order → production intent → fulfillment on completion`);
    }
    const receipt = resolved.submitProduction(product, variant, buyer);
    order.supplierReceipt = receipt ?? null;
    order.status = 'in-production';
  }
  order.updatedAt = now();
  writeJson(join(dirs.ordersDir, `${orderId}.json`), order);
  // The intent is MOVED, never copied, into its submitted state (the runner's discipline).
  intent.state = product.tier === 'pod' ? 'submitted' : 'in-production';
  intent.supplierReceipt = order.supplierReceipt?.id ?? null;
  writeJson(intentPath, intent);
  renameSync(intentPath, join(dirs.intentsDir, `${orderId}.${intent.state}.json`));
  ledger(dirs, { type: product.tier === 'pod' ? 'merch-pod-order-submitted' : 'merch-production-started', item: product.id, order: orderId, receipt: order.supplierReceipt?.id ?? null }, now);

  updateDoorsFromOrder(dirs, product, order, now);
  return order;
}

/** One order record by id, or null. */
export function getMerchOrder(root, orderId) {
  const path = join(merchDirs(root).ordersDir, `${orderId}.json`);
  return existsSync(path) ? readJson(path) : null;
}

/**
 * Crafted fulfillment on completion: the supplier confirms the made-to-order piece is done;
 * the fulfillment receipt lands on the one order record and the doors update from it. POD
 * orders fulfill at submission (the supplier ships) and refuse here.
 */
export function completeMerchOrder(root, orderId, { supplier = null, now = Date.now } = {}) {
  const dirs = merchDirs(root);
  const order = getMerchOrder(root, orderId);
  if (!order) throw new Error(`unknown merch order: ${orderId}`);
  if (order.tier !== 'crafted') throw new Error(`order ${orderId} is ${order.tier} — only crafted (made-to-order) orders complete through production`);
  if (order.status !== 'in-production') throw new Error(`order ${orderId} is ${order.status}, not in-production`);
  if (!supplier || typeof supplier.confirmCompletion !== 'function') {
    throw new Error('crafted supplier seam: completion needs the supplier\'s confirmCompletion(order) → fulfillment receipt');
  }
  const receipt = supplier.confirmCompletion(order);
  order.fulfillmentReceipt = receipt ?? null;
  order.status = 'fulfilled';
  order.updatedAt = now();
  writeJson(join(dirs.ordersDir, `${orderId}.json`), order);
  const product = getMerchProduct(root, order.product);
  if (product) updateDoorsFromOrder(dirs, product, { ...order, supplierReceipt: order.fulfillmentReceipt ?? order.supplierReceipt }, now);
  ledger(dirs, { type: 'merch-order-fulfilled', item: order.product, order: orderId, receipt: order.fulfillmentReceipt?.id ?? null }, now);
  return order;
}

/**
 * Seed the launch set into a catalog root as DRAFT records (the seed script's engine; tests
 * exercise it against a temp root). Idempotent by refusal: a product already registered is
 * skipped and named, never duplicated (one representation). Returns { created, skipped }.
 */
export function seedMerchCatalog(root, { now = Date.now } = {}) {
  const created = [];
  const skipped = [];
  for (const product of LAUNCH_PRODUCTS) {
    if (getItem(root, product.id)) { skipped.push(product.id); continue; }
    created.push(createMerchProduct(root, product, { now }).row.id);
  }
  return { created, skipped };
}
