// KNOWLEDGE REFRESH — re-check what Solomon believes, on a schedule.
//
// Stored knowledge goes stale. A benchmark that was true in 2024 quietly becomes
// a wrong answer delivered with full confidence, which is the worst failure this
// runtime has. So beliefs are re-checked on a monthly loop.
//
// ── THE TRAP THIS IS BUILT AROUND ────────────────────────────────────────────
//
// The obvious design — fetch fresh sources, overwrite the old figure — is a
// REGRESSION MACHINE. I have no way to know that this month's page is
// better than last month's; it only knows it is newer. Overwrite blindly and a
// carefully-verified figure gets replaced by whatever an SEO listicle said in
// the week the refresh happened to run.
//
// So a refresh NEVER silently replaces. It diffs, and:
//
//   CONFIRMED    — the sources still say what we stored. Stamp it, cost nothing.
//                  Repeated confirmation is itself evidence, and it is free.
//   CHANGED      — the sources now say something different. This is a PROPOSAL
//                  requiring the operator's approval, carrying old value, new
//                  value, and both sets of sources so he can judge.
//   UNVERIFIABLE — could not be checked this cycle. The stored value stands and
//                  is marked stale rather than deleted or assumed still true.
//
// That is the same propose-confirm-execute shape the rest of the runtime uses,
// and it means a bad month cannot damage what Solomon knows.
//
// ── THE SCHEDULE ─────────────────────────────────────────────────────────────
//
// First Tuesday of the month. The work is I/O-bound — waiting on pages, not
// burning CPU — so it runs at low priority in the background rather than taking
// the machine out of service. Paced, because the refresh must not get the search
// providers to block us and take the whole answer lane down with it.

export interface KnowledgeValue {
  /** A single figure, or a range. Ranges are how honest benchmarks actually read. */
  low: number;
  high: number;
  unit: string;
}

export interface KnowledgeItem {
  id: string;
  domain: string;
  /** The belief, in plain words. */
  claim: string;
  value?: KnowledgeValue;
  sources: string[];
  establishedAt: string;
  /** Last time sources agreed with it. Not the same as when it was written. */
  lastConfirmedAt: string;
  /** Cycles in a row it could not be checked. */
  unverifiedCycles: number;
}

export type RefreshOutcome =
  | { kind: 'CONFIRMED'; item: KnowledgeItem; sources: string[] }
  | { kind: 'CHANGED'; item: KnowledgeItem; proposed: KnowledgeValue; proposedSources: string[]; delta: string }
  | { kind: 'UNVERIFIABLE'; item: KnowledgeItem; reason: string };

// ── Schedule ─────────────────────────────────────────────────────────────────

/** The first Tuesday of the month containing `date`. */
export function firstTuesdayOf(year: number, monthIndex: number): Date {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  // getUTCDay: 0=Sun, 2=Tue. Days to add to reach the first Tuesday.
  const offset = (2 - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, monthIndex, 1 + offset));
}

/**
 * Is a refresh due? True on or after the first Tuesday of a month in which one
 * has not yet run. Deliberately forgiving: a machine that was off on the day
 * still refreshes when it next wakes, rather than skipping the month.
 */
export function isRefreshDue(now: Date, lastRunAt: string | null): boolean {
  const due = firstTuesdayOf(now.getUTCFullYear(), now.getUTCMonth());
  if (now < due) return false;
  if (!lastRunAt) return true;
  const last = new Date(lastRunAt);
  if (Number.isNaN(last.getTime())) return true;
  // Already ran during this month's window.
  return last < due;
}

// ── Comparison ───────────────────────────────────────────────────────────────

/**
 * Has the belief materially changed? Small movement is noise; a threshold stops
 * the operator being asked to approve a rounding difference every month.
 */
export function isMaterialChange(stored: KnowledgeValue, found: KnowledgeValue, threshold = 0.15): boolean {
  if (stored.unit !== found.unit) return true;
  const storedMid = (stored.low + stored.high) / 2;
  const foundMid = (found.low + found.high) / 2;
  const base = Math.max(Math.abs(storedMid), Math.abs(foundMid));
  if (base === 0) return storedMid !== foundMid;
  return Math.abs(storedMid - foundMid) / base >= threshold;
}

export function describeDelta(stored: KnowledgeValue, found: KnowledgeValue): string {
  const fmt = (v: KnowledgeValue) => (v.low === v.high ? `${v.low}${v.unit}` : `${v.low}-${v.high}${v.unit}`);
  const storedMid = (stored.low + stored.high) / 2;
  const foundMid = (found.low + found.high) / 2;
  const direction = foundMid > storedMid ? 'higher' : foundMid < storedMid ? 'lower' : 'different';
  return `was ${fmt(stored)}, sources now say ${fmt(found)} (${direction})`;
}

// ── The cycle ────────────────────────────────────────────────────────────────

export interface RefreshInput {
  items: KnowledgeItem[];
  /** Re-checks one belief. Returns null when it could not be checked at all. */
  recheck: (item: KnowledgeItem) => Promise<{ value?: KnowledgeValue; sources: string[] } | null>;
  now?: () => Date;
  /** Cap per cycle, so a refresh cannot hammer providers into blocking us. */
  maxItems?: number;
}

export interface RefreshReport {
  ranAt: string;
  checked: number;
  confirmed: number;
  /** Changes AWAITING APPROVAL. Nothing here has been applied. */
  proposals: Array<Extract<RefreshOutcome, { kind: 'CHANGED' }>>;
  unverifiable: Array<Extract<RefreshOutcome, { kind: 'UNVERIFIABLE' }>>;
  /** Items now stale enough that the operator should be told. */
  goingStale: KnowledgeItem[];
  headline: string;
}

export const STALE_AFTER_CYCLES = 3;

export async function runRefreshCycle(input: RefreshInput): Promise<RefreshReport> {
  const now = (input.now ?? (() => new Date()))();
  const ranAt = now.toISOString();
  const budget = input.maxItems ?? 50;
  const outcomes: RefreshOutcome[] = [];

  for (const item of input.items.slice(0, budget)) {
    let found: { value?: KnowledgeValue; sources: string[] } | null = null;
    try {
      found = await input.recheck(item);
    } catch (error) {
      found = null;
      outcomes.push({ kind: 'UNVERIFIABLE', item, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }

    if (!found || found.sources.length === 0) {
      outcomes.push({ kind: 'UNVERIFIABLE', item, reason: 'No sources could be read for this belief in this cycle.' });
      continue;
    }

    // No stored figure to compare — treat agreement on the claim as confirmation.
    if (!item.value || !found.value) {
      outcomes.push({ kind: 'CONFIRMED', item, sources: found.sources });
      continue;
    }

    if (isMaterialChange(item.value, found.value)) {
      outcomes.push({
        kind: 'CHANGED',
        item,
        proposed: found.value,
        proposedSources: found.sources,
        delta: describeDelta(item.value, found.value),
      });
    } else {
      outcomes.push({ kind: 'CONFIRMED', item, sources: found.sources });
    }
  }

  const proposals = outcomes.filter((o): o is Extract<RefreshOutcome, { kind: 'CHANGED' }> => o.kind === 'CHANGED');
  const unverifiable = outcomes.filter((o): o is Extract<RefreshOutcome, { kind: 'UNVERIFIABLE' }> => o.kind === 'UNVERIFIABLE');
  const confirmed = outcomes.filter((o) => o.kind === 'CONFIRMED').length;

  const goingStale = unverifiable
    .map((o) => o.item)
    .filter((item) => item.unverifiedCycles + 1 >= STALE_AFTER_CYCLES);

  const headline = proposals.length === 0 && unverifiable.length === 0
    ? `Refresh complete: ${confirmed} belief(s) re-confirmed by current sources. Nothing changed, nothing needs you.`
    : `Refresh complete: ${confirmed} confirmed, ${proposals.length} change(s) NEED YOUR APPROVAL, ${unverifiable.length} could not be checked.`;

  return { ranAt, checked: outcomes.length, confirmed, proposals, unverifiable, goingStale, headline };
}

/**
 * Apply ONLY what the operator approved. An unapproved proposal leaves the
 * stored belief untouched — that is the guarantee that a bad refresh month
 * cannot damage what Solomon knows.
 */
export function applyApprovedChanges(
  items: KnowledgeItem[],
  report: RefreshReport,
  approvedIds: string[],
  now: () => Date = () => new Date(),
): { items: KnowledgeItem[]; applied: number; rejected: number } {
  const approved = new Set(approvedIds);
  const at = now().toISOString();
  const changedById = new Map(report.proposals.map((p) => [p.item.id, p]));
  const confirmedIds = new Set(
    items.map((i) => i.id).filter((id) => !changedById.has(id)),
  );
  let applied = 0;

  const next = items.map((item) => {
    const proposal = changedById.get(item.id);
    if (proposal && approved.has(item.id)) {
      applied += 1;
      return {
        ...item,
        value: proposal.proposed,
        sources: proposal.proposedSources,
        lastConfirmedAt: at,
        unverifiedCycles: 0,
      };
    }
    if (proposal) return item; // proposed but NOT approved — untouched, deliberately
    if (confirmedIds.has(item.id)) return { ...item, lastConfirmedAt: at, unverifiedCycles: 0 };
    return item;
  });

  return { items: next, applied, rejected: changedById.size - applied };
}

/** The operator-facing account of a refresh. */
export function renderRefreshReport(report: RefreshReport): string {
  const lines: string[] = [report.headline];
  if (report.proposals.length > 0) {
    lines.push('');
    lines.push('Changes waiting on you (nothing has been applied):');
    for (const p of report.proposals) {
      lines.push(`  • ${p.item.claim}`);
      lines.push(`      ${p.delta}`);
      lines.push(`      now cited by: ${p.proposedSources.slice(0, 2).join(', ')}`);
    }
  }
  if (report.goingStale.length > 0) {
    lines.push('');
    lines.push(`Going stale — unchecked for ${STALE_AFTER_CYCLES}+ cycles, still in use:`);
    for (const item of report.goingStale) lines.push(`  • ${item.claim} (last confirmed ${item.lastConfirmedAt})`);
  }
  return lines.join('\n');
}
