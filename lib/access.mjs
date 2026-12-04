// lib/access.mjs — the office access gate: who may staff this office, decided ONCE here.
//
// Two ways a seat is held (design §3: one registry, two ways a seat is held), checked in this order:
//   1. OWNER — a valid owner grant (lib/owner-grant.mjs) bound to THIS installation's identity. The owner
//      uses his own office free and seamlessly: no entitlement is looked for, nothing is charged, nothing
//      phones home.
//   2. ENTITLED — a valid Phase 4 entitlement (lib/entitlement.mjs) for the office's sku, bound to this
//      installation, unexpired, unrevoked. This is the charge artifact: the entitlement IS what a buyer
//      holds. (The future Phase 5 teller/exchange is the payment rail that will ISSUE entitlements; it is
//      designed-only today and nothing in this package takes a payment — see README, payout doctrine.)
// Neither → seats refuse: minting throws with the refusal reasons, companion start reports a locked
// office, and the refusal is ledgered. Every resolution is ledgered (access-granted / access-refused in
// office-ledger.jsonl), so the office's own record shows which path staffed it, every time.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openOfficeStore, defaultOfficeDir } from './k-office.mjs';
import { verifyOwnerGrant, hasOwnerGrant } from './owner-grant.mjs';
import { readStoredEntitlement, verifyOfficeEntitlement, K_OFFICE_SKU } from './entitlement.mjs';
import { readInstallIdentity } from './install-identity.mjs';

const ledger = (dir, now, event) => { try { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, 'office-ledger.jsonl'), `${JSON.stringify({ at: now(), ...event })}\n`); } catch { /* evidence, never a gate */ } };

/**
 * Resolve how this installation holds the office. Async (the entitlement path may consult revocation).
 *   dir         — the office folder (default: Kingmaker's Files/Office).
 *   install     — the live installation identity; default: read from the office folder's identity file.
 *   entitlement — the entitlement envelope; default: the office folder's stored entitlement.json.
 * Returns { mode: 'owner', grant } | { mode: 'entitled', claims } | { mode: null, refusals: [reasons] }.
 */
export async function resolveOfficeAccess({
  dir = defaultOfficeDir(),
  install = undefined,
  entitlement = undefined,
  certKeyPem = undefined,
  revocation = {},
  isRevoked = null,
  now = Date.now,
} = {}) {
  const identity = install === undefined ? readInstallIdentity(dir) : install;
  const refusals = [];

  // 1 — the owner path, first and frictionless when it holds.
  if (hasOwnerGrant(dir)) {
    const g = verifyOwnerGrant({ dir, install: identity, now });
    if (g.ok) {
      ledger(dir, now, { type: 'access-granted', mode: 'owner', grantId: g.grant.grantId });
      return { mode: 'owner', grant: g.grant };
    }
    refusals.push(`owner grant: ${g.reason}`);
  }

  // 2 — the charge path: a Phase 4 entitlement for this installation.
  const ent = entitlement === undefined ? readStoredEntitlement(dir) : entitlement;
  if (ent) {
    const v = await verifyOfficeEntitlement(ent, {
      sku: K_OFFICE_SKU,
      install: identity ?? {},
      dir,
      ...(certKeyPem ? { certKeyPem } : {}),
      now,
      revocation,
      isRevoked,
    });
    if (v.ok) {
      ledger(dir, now, { type: 'access-granted', mode: 'entitled', sku: v.claims.sku });
      return { mode: 'entitled', claims: v.claims };
    }
    refusals.push(`entitlement: ${v.reason}`);
  } else {
    refusals.push('no entitlement held for ' + K_OFFICE_SKU);
  }

  ledger(dir, now, { type: 'access-refused', refusals });
  return { mode: null, refusals };
}

/**
 * An office store with the gate on its mint: the raw store (lib/k-office.mjs) is Kingmaker's own door;
 * the companion wraps it so a seat token is minted ONLY under a resolved access (owner or entitled),
 * re-resolved on every mint — an entitlement that expires mid-session stops new mints at its expiry,
 * and a revoked owner grant stops them at once. Verify/revoke/list pass through: tokens already minted
 * keep the store's own fail-closed discipline.
 */
export function openGatedOffice(dir = defaultOfficeDir(), accessOpts = {}) {
  const store = openOfficeStore(dir, { now: accessOpts.now ?? Date.now });
  return Object.freeze({
    dir,
    store,
    access: () => resolveOfficeAccess({ dir, ...accessOpts }),
    async mint(args = {}) {
      const a = await resolveOfficeAccess({ dir, ...accessOpts });
      if (!a.mode) throw new Error(`seats refused on this installation: ${a.refusals.join('; ')}`);
      return store.mint(args);
    },
    verify: (...a) => store.verify(...a),
    revoke: (...a) => store.revoke(...a),
    listTokens: () => store.listTokens(),
    ledger: (event) => store.ledger(event),
  });
}
