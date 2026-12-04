// RATE LIMITS (WP1, contract cs-v2 §C1 step 3): per-tenant token buckets on broker.propose.
//   non-READ  10 per minute
//   RED        3 per 10 minutes (a RED call also spends a non-READ token)
//   READ      60 per minute
// A trip is not a soft 429: the broker DISARMS the tenant and writes a ledger row, because a burst of
// side effects is exactly what a runaway agent or a hostile local process looks like. Re-arming needs an
// owner (canAuthorize).

import type { RiskTier } from '../contracts.js';

export interface BucketSpec { capacity: number; windowMs: number }
export const RATE_LIMITS: Readonly<Record<'nonRead' | 'red' | 'read', BucketSpec>> = Object.freeze({
  nonRead: { capacity: 10, windowMs: 60_000 },
  red: { capacity: 3, windowMs: 10 * 60_000 },
  read: { capacity: 60, windowMs: 60_000 },
});

interface Bucket { tokens: number; at: number }

export type RateBucketName = keyof typeof RATE_LIMITS;
export interface RateDecision { ok: boolean; bucket: RateBucketName | null }

export class TenantRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  constructor(private readonly now: () => number = () => Date.now(), private readonly limits: Readonly<Record<RateBucketName, BucketSpec>> = RATE_LIMITS) {}

  private refill(key: string, spec: BucketSpec): Bucket {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: spec.capacity, at: t };
    const elapsed = Math.max(0, t - b.at);
    b.tokens = Math.min(spec.capacity, b.tokens + (elapsed * spec.capacity) / spec.windowMs);
    b.at = t;
    this.buckets.set(key, b);
    return b;
  }

  /** Spend the tokens this tier needs; all-or-nothing across the buckets involved. */
  take(tenantId: string, tier: RiskTier): RateDecision {
    const names: RateBucketName[] = tier === 'READ' ? ['read'] : tier === 'RED' ? ['nonRead', 'red'] : ['nonRead'];
    const buckets = names.map((name) => ({ name, bucket: this.refill(`${tenantId}\u0000${name}`, this.limits[name]) }));
    const empty = buckets.find((b) => b.bucket.tokens < 1);
    if (empty) return { ok: false, bucket: empty.name };
    for (const b of buckets) b.bucket.tokens -= 1;
    return { ok: true, bucket: null };
  }

  reset(tenantId?: string): void {
    if (!tenantId) { this.buckets.clear(); return; }
    for (const key of [...this.buckets.keys()]) if (key.startsWith(`${tenantId}\u0000`)) this.buckets.delete(key);
  }
}
