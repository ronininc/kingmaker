// OUTBOUND VERIFIER THROUGH THE CRM (slice3-plan §5; owner decision 2026-10-06: verification goes through the CRM).
//
// The daily job's VerifyEmail seam, backed by the CRM's verify_emails tool: one address per call, max_age_days 30.
// The CRM runs its cheapest stage first (its cache of real-provider results, local rules, a strict MX check, then the
// paid provider while its own daily cap lasts); Solomon already calls only for addresses its free rules let through
// (needsVerification), so no address a cheaper rule excludes is ever paid for.
//
// Verdict mapping, fail closed (Solomon ← CRM):
//   deliverable    ONLY a real provider's 'valid' (millionverifier, reoon, zerobounce, neverbounce), stage provider or
//                  cache, checked within 30 days. Nothing else.
//   risky          a real provider's 'risky' (catch-all, unknown, role, accept-all), within 30 days
//   undeliverable  local 'invalid', MX 'invalid' (no mail host), or a real provider's 'invalid'
//   unknown        everything else: MX unverified (a DNS error), a provider error, no provider key ('none'), the CRM's
//                  cap ('cap'), a result older than 30 days, an SMTP-callback or unnamed provider, a malformed answer,
//                  an answer about another address, a tool error, or no CRM at all.
// Only 'deliverable' is ever eligible (suppression.ts), so every doubt holds the address.
//
// Spend: at most maxChecksPerRun calls per run (owner config verifier.maxChecksPerRun, default 0 = the seam is not
// even built; hard max 100), on top of the CRM's own daily cap. A call past the cap is not made: the daily job holds
// the address VERIFIER_CAP_REACHED. costMicrosPerCheck (the owner's price) is charged to the receipt only when the CRM
// says the check was billed.
//
// Lives OUTSIDE runtime/outbound/ (like the daily tick): it imports ronin-crm-mcp, which nothing in there may.
import type { Candidate } from './outbound/suppression.js';
import type { VerifyEmail } from './outbound/daily-job.js';
import { getOutboundConfig } from './outbound/config.js';
import { outboundNow } from './outbound/store.js';
import { normalizeAddress } from './outbound/suppression.js';
import { resolveRoninCrm, type RoninCrm } from './ronin-crm-mcp.js';
import { logger } from '../utils/logging.js';

export const CRM_VERIFY = {
  maxAgeDays: 30,
  hardMaxChecksPerRun: 100,
  callTimeoutMs: 20_000,
  realProviders: ['millionverifier', 'reoon', 'zerobounce', 'neverbounce'] as readonly string[],
} as const;

type Verdict = Candidate['verifier'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkedAtMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v.trim()) {
    if (/^\d+(?:\.\d+)?$/.test(v.trim())) return checkedAtMs(Number(v.trim()));
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** The one row for `address` in a verify_emails answer ({results:[…]}, {emails:[…]} or a bare list), or null. */
export function crmVerifyRowFor(answer: unknown, address: string): Record<string, unknown> | null {
  const list = Array.isArray(answer) ? answer : isObj(answer) ? (Array.isArray(answer.results) ? answer.results : Array.isArray(answer.emails) ? answer.emails : Array.isArray(answer.verdicts) ? answer.verdicts : null) : null;
  if (!list) return null;
  const want = normalizeAddress(address);
  const row = list.find((r) => isObj(r) && normalizeAddress(String(r.email ?? '')) === want);
  return isObj(row) ? row : null;
}

/** Pure. One CRM verdict row → Solomon's verdict, by the §5 table. Anything not provably fresh and real is 'unknown'. */
export function mapCrmVerdict(row: Record<string, unknown> | null, nowMs: number): { verdict: Verdict; why: string } {
  if (!row) return { verdict: 'unknown', why: 'no verdict for this address' };
  const verdict = String(row.verdict ?? '').toLowerCase();
  const stage = String(row.stage ?? '').toLowerCase();
  const provider = String(row.provider ?? '').toLowerCase();
  const real = CRM_VERIFY.realProviders.includes(provider);
  const at = checkedAtMs(row.checked_at);
  const freshEnough = at !== null && at <= nowMs + 5 * 60_000 && nowMs - at <= CRM_VERIFY.maxAgeDays * 86_400_000;
  if (stage === 'local' && verdict === 'invalid') return { verdict: 'undeliverable', why: 'local rules: not a mailbox' };
  if (stage === 'mx' && verdict === 'invalid') return { verdict: 'undeliverable', why: 'the domain takes no mail (MX)' };
  if ((stage === 'provider' || stage === 'cache') && real) {
    if (verdict === 'invalid') return { verdict: 'undeliverable', why: `${provider}: invalid` };
    if (!freshEnough) return { verdict: 'unknown', why: `${provider} result older than ${CRM_VERIFY.maxAgeDays} days (or undated)` };
    if (verdict === 'valid') return { verdict: 'deliverable', why: `${provider}: valid (${stage})` };
    if (verdict === 'risky') return { verdict: 'risky', why: `${provider}: risky` };
  }
  return { verdict: 'unknown', why: `stage ${stage || 'none'}, verdict ${verdict || 'none'}${provider ? `, provider ${provider}` : ''}` };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`CRM_VERIFY_TIMEOUT after ${ms} ms`)), ms); timer.unref?.(); });
  return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

export interface CrmVerifyDeps { resolveCrm?: (tenantId: string) => RoninCrm | null; now?: () => number }

/**
 * A VerifyEmail for ONE run: its own counter, so a fresh one is built per run. Past maxChecksPerRun it makes no call
 * and answers 'unknown' (source VERIFIER_CAP_REACHED). Never throws: a failure is 'unknown'.
 */
export function crmVerifyEmail(tenantId: string, opts: { maxChecksPerRun: number; costMicrosPerCheck: number }, deps: CrmVerifyDeps = {}): VerifyEmail {
  const cap = Math.max(0, Math.min(Math.floor(Number(opts.maxChecksPerRun) || 0), CRM_VERIFY.hardMaxChecksPerRun));
  const price = Math.max(0, Math.floor(Number(opts.costMicrosPerCheck) || 0));
  const resolveCrm = deps.resolveCrm ?? ((t: string) => resolveRoninCrm(t));
  // The outbound clock (every outbound decision reads time through it).
  const now = deps.now ?? (() => Date.parse(outboundNow()));
  let used = 0;
  return async (address: string) => {
    if (used >= cap) return { verdict: 'unknown', costMicros: 0, source: 'VERIFIER_CAP_REACHED' };
    used += 1;
    const crm = resolveCrm(tenantId);
    if (!crm) return { verdict: 'unknown', costMicros: 0, source: 'crm: not connected' };
    try {
      const answer = await withTimeout(crm.verifyEmails([address], CRM_VERIFY.maxAgeDays), CRM_VERIFY.callTimeoutMs);
      const row = crmVerifyRowFor(answer, address);
      const mapped = mapCrmVerdict(row, now());
      const billed = row?.billed === true;
      return { verdict: mapped.verdict, costMicros: billed ? price : 0, source: `crm verify_emails: ${mapped.why}${billed ? ' (billed)' : ''}` };
    } catch (error) {
      logger.warn('outbound-verify', 'CRM verify_emails failed; the address is held', { tenantId, error: error instanceof Error ? error.message : String(error) });
      return { verdict: 'unknown', costMicros: 0, source: 'crm verify_emails failed' };
    }
  };
}

/**
 * The daily tick's per-run verifier: only when SOLOMON_OUTBOUND_VERIFY=crm AND the owner set verifier.maxChecksPerRun
 * above 0. Otherwise null: the seam is absent and every verdict is 'unknown' (nothing is eligible, nothing is paid).
 */
export function crmVerifierFor(tenantId: string, env: NodeJS.ProcessEnv = process.env, deps: CrmVerifyDeps = {}): { verifyEmail: VerifyEmail; cap: number } | null {
  if (env.SOLOMON_OUTBOUND_VERIFY !== 'crm') return null;
  const verifier = getOutboundConfig(tenantId).config?.verifier;
  const cap = Math.max(0, Math.min(Math.floor(Number(verifier?.maxChecksPerRun) || 0), CRM_VERIFY.hardMaxChecksPerRun));
  if (cap <= 0) return null;
  return { verifyEmail: crmVerifyEmail(tenantId, { maxChecksPerRun: cap, costMicrosPerCheck: Number(verifier?.costMicrosPerCheck) || 0 }, deps), cap };
}
