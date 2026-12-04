// lib/denylist.mjs — the Sanctum denylist check, mirrored from the Whop
// wire (~/workspace/whop-crm-notify/worker/whop.ts, `denylistMatch`).
//
// DISCONNECTED FROM THE LIBRARY PATH (2026-11-05, fold-in items 11/14):
// this module's only consumer in this repo was the entitlement issuer
// (lib/issue.mjs, removed — the Brain Library is proprietary but FREE, with
// no entitlement issuance or pay gate anywhere in the library or the
// reader). It never gated packaging, serving, or unsealing — pack.mjs,
// bin/packager.mjs and bin/unseal.mjs never imported it — and nothing in
// this repo imports it now. It is kept as a standalone security list (the
// owner's Sanctum denylist record, mirrored matcher included) so the list
// itself is not lost with the issuer; it gates nothing here.
//
// Source of truth: ~/workspace/discord/DENYLIST.md (Robbie's standing order,
// 2026-10-26). Keep this list in step with it. The gate's main purpose is
// keeping enemies out; payment NEVER overrides this list.
//
// Matching (identical to the wire): lowercase tokens split on non-alphanumerics
// across the buyer's name + email; a match when EVERY token of a denylist
// entry appears in the token bag, or when the separator-free concatenation
// contains the entry whole (gordonrose, gordon.rose88). Deliberately
// conservative in the same places: "anyone connected to Gordon Rose" cannot
// be matched mechanically and is not attempted.
//
// denylistMatch returns the matched entry for internal/test use only.
export const DENYLIST = [
  { name: 'Gordon Rose', tokens: ['gordon', 'rose'] },
  { name: 'Edison Ramos Ramirez', tokens: ['edison', 'ramos', 'ramirez'] },
  { name: 'Bianca Illy', tokens: ['bianca', 'illy'] },
  { name: 'Chris Rodriguez', tokens: ['chris', 'rodriguez'] },
];

const normTokens = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Returns the matched denylist entry's name, or null. Fields: { name, email, username }. */
export function denylistMatch(fields = {}) {
  const bag = new Set();
  let concat = '';
  for (const f of [fields.name, fields.username, fields.email]) {
    if (!f) continue;
    const tokens = normTokens(f);
    tokens.forEach((t) => bag.add(t));
    concat += tokens.join('');
  }
  if (!bag.size) return null;
  for (const entry of DENYLIST) {
    if (entry.tokens.every((t) => bag.has(t))) return entry.name;
    if (concat && concat.includes(entry.tokens.join(''))) return entry.name;
  }
  return null;
}
