// DELEGATION DISTILLATION — how Solomon LEARNS from puppeting a brain and gets less dependent over
// time. Every governed delegation is recorded under a fingerprint of its task SHAPE (not its details),
// and when a shape keeps SUCCEEDING, a graduation candidate is surfaced: a proposal to turn that shape
// into a LOCAL skill/template so Solomon stops paying the brain for it. This is the onResult sink the
// delegation spine already exposes. In-process store (a durable store is a follow-up); best-effort.

import type { GovernedDelegationResult, TaskPacket } from './external-brain-delegation.js';

const STOPWORDS = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'my', 'me', 'and', 'or', 'this', 'that', 'these', 'with', 'about', 'please', 'solomon', 'is', 'are', 'in', 'on', 'i', 'you']);

/** A stable fingerprint of the task SHAPE: normalized goal keywords + the output contract + the
 *  criteria shape. "draft a reply to X" and "draft a reply to Y" fingerprint the SAME. */
export function taskShapeFingerprint(packet: TaskPacket): string {
  // Key on the ACTION + OBJECT-TYPE (the part before the first recipient/detail preposition), not the
  // specific recipient — so "draft a reply to Maria" and "draft a reply to Juan" share a shape. Detail
  // tokens (names, ids like Person0, anything digit-bearing) are dropped so instances collapse.
  const goal = String(packet.goal || '').toLowerCase();
  const head = goal.split(/\b(?:to|for|about|regarding|re|of|on|with|from|that|which)\b/)[0];
  const words = head.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/\d/.test(w))
    .slice(0, 4).sort();
  const contract = String(packet.outputContract || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const criteriaShape = (packet.acceptanceCriteria || []).length;
  return `${words.join('-')}|${contract}|c${criteriaShape}`;
}

interface ShapeRecord { fingerprint: string; total: number; successes: number; exemplarGoal: string; brains: Set<string>; lastAt: string }
const store = new Map<string, ShapeRecord>();

/** The onResult sink: record one governed delegation under its shape. Best-effort, never throws. */
export function distillDelegation(result: GovernedDelegationResult, packet: TaskPacket): void {
  try {
    const fp = taskShapeFingerprint(packet);
    const rec = store.get(fp) ?? { fingerprint: fp, total: 0, successes: 0, exemplarGoal: packet.goal, brains: new Set<string>(), lastAt: '' };
    rec.total += 1;
    if (result.approved && result.status === 'ADVISORY_ACCEPTED') rec.successes += 1;
    rec.brains.add(result.brain);
    rec.lastAt = new Date().toISOString();
    store.set(fp, rec);
  } catch { /* distillation is best-effort — never break the turn */ }
}

export interface GraduationCandidate {
  fingerprint: string;
  successes: number;
  total: number;
  successRate: number;
  exemplarGoal: string;
  brain: string;
  recommendation: string;
}

/** Task shapes that have succeeded enough to graduate into a LOCAL skill/template so Solomon stops
 *  delegating them. A shape that mostly FAILS is not a candidate. Deterministic ordering. */
export function graduationCandidates(opts?: { minSuccesses?: number; minRate?: number }): GraduationCandidate[] {
  const minSuccesses = opts?.minSuccesses ?? 3;
  const minRate = opts?.minRate ?? 0.75;
  const out: GraduationCandidate[] = [];
  for (const rec of store.values()) {
    const rate = rec.total > 0 ? rec.successes / rec.total : 0;
    if (rec.successes >= minSuccesses && rate >= minRate) {
      out.push({
        fingerprint: rec.fingerprint,
        successes: rec.successes,
        total: rec.total,
        successRate: Math.round(rate * 100) / 100,
        exemplarGoal: rec.exemplarGoal,
        brain: [...rec.brains].sort().join('+'),
        recommendation: `"${rec.exemplarGoal}" has succeeded ${rec.successes}/${rec.total} times via ${[...rec.brains].join('+')} — graduate it into a local skill/template so Solomon runs it without the brain.`,
      });
    }
  }
  return out.sort((a, b) => b.successes - a.successes || a.fingerprint.localeCompare(b.fingerprint));
}

/** Clear the in-process store (hermetic tests). */
export function __resetDistillationForTests(): void { store.clear(); }
