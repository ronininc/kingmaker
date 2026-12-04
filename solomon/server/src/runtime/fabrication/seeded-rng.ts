// Deterministic seeded PRNG + canonical hashing shared by the pure-TS fabrication/robotics
// spine (kinematics restarts, RRT-Connect sampling, receipts). No Math.random anywhere in the
// spine: the same seed always yields the same plan, so a receipt can be re-derived and audited.

import { createHash } from 'node:crypto';

/** mulberry32 — tiny, fast, well-distributed 32-bit PRNG. Returns a float in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = (Math.floor(Number.isFinite(seed) ? seed : 0) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Canonical JSON: object keys sorted recursively, non-finite numbers rendered as null.
 * Numbers are rounded to 12 significant digits so a receipt hash is stable against
 * last-ulp float noise but still sensitive to any real change.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(Number(value.toPrecision(12))) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return 'null';
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
