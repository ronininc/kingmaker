// NATIVE EXTRACTION — leadengine's residential money-model (the motivated-seller projection of the
// universal score), native in Solomon's spine. Ports apps/leadengine/backend/app/scoring/residential_model.py.
//
// Same shape as scoring.ts `score` — MoneyScore = Fit x Trigger x Reachability x AbilityToPay - Friction,
// x timing-decay, scaled 0..100, same tiers — but the sub-scores come from ASSESSOR + distress signals
// (seeded by residential-seed.ts) instead of OSM business tags. Weights are the sales-kb motivated-seller
// ladder (documented in the real-estate pack).
//
// Honesty invariants (verbatim in intent from the Python):
//   • Reachability here is the owner MAILING ADDRESS (direct-mail channel) — real but non-phone, so it caps
//     below a verified phone (0.5 vs 0.8). A homeowner phone we did not actually obtain never sets reachability.
//   • EQUITY is never inferred. The Assessor feed has assessed value + sale price but NO mortgage/lien balance,
//     so sale-vs-assessed (or long tenure) is price appreciation, not equity. Equity may raise trigger/ability
//     ONLY when a real debt/lien source sets `res:equity_verified = yes` (the parcel seed never does).
//   • Unknown tenure stays Unknown and contributes no friction.
import { LeadRecord, UNKNOWN } from './lead-record.js';
import { pyRound, stack, tierOf } from './scoring.js';

/** Motivated-seller trigger weights (sales-kb/verticals/real-estate/lead-pack.yaml). */
export const RESIDENTIAL_WEIGHTS = Object.freeze({
  pre_foreclosure: 0.95,
  tax_delinquency: 0.90,
  probate_estate: 0.45,
  code_violation: 0.80,
  absentee_out_of_state: 0.55,
  absentee_local: 0.45,
  high_equity: 0.40,
});

/** Mailing-address (direct-mail) reachability — capped below a verified phone. */
export const MAILING_ADDRESS_REACHABILITY = 0.5;
export const OWNER_PHONE_REACHABILITY = 0.8;

const round3 = (n: number): number => pyRound(n, 3);

function tags(rec: LeadRecord): Record<string, string> {
  return rec.osmTags || {};
}

function yes(rec: LeadRecord, key: string): boolean {
  return tags(rec)[key] === 'yes';
}

/**
 * Equity may raise trigger/ability ONLY when a real debt/lien source establishes it. The Assessor feed
 * carries no mortgage/lien balance, so until a debt source populates res:equity_verified (which the parcel
 * seed never sets) this gate is false and equity contributes nothing.
 */
export function equityVerified(rec: LeadRecord): boolean {
  return tags(rec)['res:equity_verified'] === 'yes';
}

export function computeTriggerRes(rec: LeadRecord): number {
  const t = tags(rec);
  const weights: number[] = [];
  // Acute distress (joined from an operator-exported county list) — highest weight.
  if (t['res:distress_pre_foreclosure'] === 'yes') weights.push(RESIDENTIAL_WEIGHTS.pre_foreclosure);
  if (t['res:distress_tax_delinquency'] === 'yes') weights.push(RESIDENTIAL_WEIGHTS.tax_delinquency);
  if (t['res:distress_code_violation'] === 'yes') weights.push(RESIDENTIAL_WEIGHTS.code_violation);
  // Signals computable from the Assessor feed alone. Out-of-state absentee supersedes local absentee.
  if (yes(rec, 'res:out_of_state')) weights.push(RESIDENTIAL_WEIGHTS.absentee_out_of_state);
  else if (yes(rec, 'res:absentee')) weights.push(RESIDENTIAL_WEIGHTS.absentee_local);
  if (yes(rec, 'res:trust_owned') || (t['res:care_of'] ?? '').trim()) weights.push(RESIDENTIAL_WEIGHTS.probate_estate);
  if (equityVerified(rec)) weights.push(RESIDENTIAL_WEIGHTS.high_equity);
  rec.trigger = round3(stack(weights));
  return rec.trigger;
}

/** Mailing address = direct-mail channel. A real, VERIFIED phone (FSBO/skip) beats it; nothing else does. */
export function computeReachabilityRes(rec: LeadRecord): number {
  let val: number;
  if (rec.phone && rec.phoneValid) {
    rec.reachabilityStatus = 'owner_phone';
    val = OWNER_PHONE_REACHABILITY;
  } else if (tags(rec)['res:mail_address']) {
    rec.reachabilityStatus = 'mailing_address';
    rec.addFlag('phone_unknown_direct_mail_only');
    val = MAILING_ADDRESS_REACHABILITY;
  } else {
    rec.reachabilityStatus = 'none';
    rec.addFlag('no_reachable_channel');
    val = 0;
  }
  rec.reachability = val;
  return val;
}

export function computeAbilityRes(rec: LeadRecord): number {
  if (equityVerified(rec)) {
    rec.abilityToPay = 0.75;
    rec.abilityEstimate = 'High equity (debt/lien-verified) — can transact clean';
  } else {
    rec.abilityToPay = 0.4;
    rec.abilityEstimate = 'Equity unknown — no mortgage/lien data; capacity not established';
  }
  return rec.abilityToPay;
}

export function computeFrictionRes(rec: LeadRecord): number {
  const tenure = tags(rec)['res:tenure_years'];
  const weights: number[] = [];
  if (tenure && tenure !== UNKNOWN && /^\d+$/.test(tenure) && Number(tenure) < 2) {
    weights.push(0.5); // just bought — very unlikely to sell now
    rec.addFlag('recent_purchase');
  }
  rec.friction = round3(stack(weights));
  return rec.friction;
}

/** Full residential motivated-seller score. Sets every sub-score on the record (auditable "why"). */
export function scoreResidential(rec: LeadRecord): number {
  // Fit: it is already a real residential owner in the requested area; motivation lives in trigger.
  rec.fit = 0.6;
  computeTriggerRes(rec);
  computeReachabilityRes(rec);
  computeAbilityRes(rec);
  computeFrictionRes(rec);
  rec.timingDecay = 1.0; // distress dates decay in the distress join when an age is supplied

  const base = rec.fit * rec.trigger * rec.reachability * rec.abilityToPay;
  const val = Math.max(0, base - rec.friction) * rec.timingDecay;
  rec.moneyScore = pyRound(val * 100, 1);
  rec.tier = tierOf(rec);
  return rec.moneyScore;
}
