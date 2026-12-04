// OPEN DEV HALL OF FAME + PUBLIC TELEMETRY — durable contributor credit, a weekly idea pot/draw, and a
// public expansion-telemetry surface GROUNDED in the real audit (never fabricated). Makes the North Star
// Lock's "Open Dev Hall of Fame / Public Idea Pot" real. Mirrors ~/Projects/Kingmaker/contracts/
// open-dev-hall-of-fame.ts. Invariants: every contributor gets durable credit + a Ronin watermark; a
// contribution never increases price; PUBLIC telemetry counts are COMPUTED from the numbers passed in — the
// surface never invents a count; customer data never appears in a public record.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { KingmakerEstimate } from './kingmaker-estimate.js';

export type ContributorType = 'PERSON' | 'COMPANY' | 'TEAM';
export type IdeaStatus = 'SUBMITTED' | 'ELIGIBLE_FOR_DRAW' | 'DRAWN' | 'RELEASED' | 'DECLINED';

export interface Contributor {
  contributorId: string;
  displayName: string;
  contributorType: ContributorType;
  organizationName?: string;
  joinedAt: string;
  hallOfFameVisible: true;
  contributionCount: number;
  releasedContributionCount: number;
  publicCreditPlain: string;
}
export interface Idea {
  ideaId: string;
  contributorId: string;
  displayName: string;
  organizationName?: string;
  title: string;
  descriptionPlain: string;
  status: IdeaStatus;
  submittedAt: string;
  drawnAt?: string;
  releasedAt?: string;
  roninWatermark: 'Ronin Inc.';
  contributorWatermark: string;
  noPriceIncreaseFromContribution: true;
  publicAnnouncementAllowed: true;
}

export function createContributor(input: { contributorId: string; displayName: string; contributorType: ContributorType; organizationName?: string; joinedAt?: string }): Contributor {
  const credit = input.organizationName ? `${input.displayName} / ${input.organizationName}` : input.displayName;
  return {
    contributorId: input.contributorId,
    displayName: input.displayName,
    contributorType: input.contributorType,
    organizationName: input.organizationName,
    joinedAt: input.joinedAt ?? new Date().toISOString(),
    hallOfFameVisible: true,
    contributionCount: 0,
    releasedContributionCount: 0,
    publicCreditPlain: `${credit} — permanent Solomon Open Dev credit, governed by Ronin Inc.`,
  };
}

export function createOpenDevIdea(input: { ideaId: string; contributorId: string; displayName: string; organizationName?: string; title: string; descriptionPlain: string; submittedAt?: string }): Idea {
  return {
    ideaId: input.ideaId,
    contributorId: input.contributorId,
    displayName: input.displayName,
    organizationName: input.organizationName,
    title: input.title,
    descriptionPlain: input.descriptionPlain,
    status: 'SUBMITTED',
    submittedAt: input.submittedAt ?? new Date().toISOString(),
    roninWatermark: 'Ronin Inc.',
    contributorWatermark: input.organizationName ?? input.displayName,
    noPriceIncreaseFromContribution: true,
    publicAnnouncementAllowed: true,
  };
}

export function canEnterWeeklyIdeaPot(idea: Idea): boolean {
  if (!idea.publicAnnouncementAllowed) return false;
  if (idea.noPriceIncreaseFromContribution !== true) return false;
  if (idea.roninWatermark !== 'Ronin Inc.') return false;
  if (!idea.contributorWatermark) return false;
  return idea.status === 'SUBMITTED' || idea.status === 'ELIGIBLE_FOR_DRAW';
}

export function markIdeaDrawn(idea: Idea, drawnAt: string = new Date().toISOString()): Idea {
  return { ...idea, status: 'DRAWN', drawnAt };
}
export function drawAnnouncement(idea: Idea): string {
  return `This week's Solomon Open Dev draw: ${idea.title}. Contributor: ${idea.contributorWatermark}. Governed by Ronin Inc.`;
}
export function releaseAnnouncement(idea: Idea): string {
  return `Released: ${idea.title}. Built with Solomon. Governed by Ronin Inc. Contribution credited to ${idea.contributorWatermark}.`;
}

// ── Public expansion telemetry — GROUNDED (computed from inputs, never invented) ──
export interface PublicExpansionTelemetry {
  generatedAt: string;
  /** The real capability audit, passed in — the surface computes, never fabricates these. */
  provenCount: number;
  inProgressCount: number;
  missingCount: number;
  totalAudited: number;
  provenFraction: number;
  publicContributionExpansionCount: number;
  timeSinceLastReleaseMs: number;
  activeIdeaTitle?: string;
  activeContributorCreditPlain?: string;
  /**
   * Estimated completion range for the currently drawn idea, computed by kingmaker-estimate.ts from the
   * real build queue at draw time (basis listed). Absent when no estimate was recorded; for a RED idea it
   * carries "Founder Review Pending" and no range.
   */
  activeIdeaEstimate?: { rangePlain?: string; publicStatusPlain?: string; basisPlain: string };
  basisPlain: string;
}

export function createPublicExpansionTelemetry(input: {
  generatedAt: string;
  audit: { proven: number; inProgress: number; missing: number };
  publicContributionExpansionCount: number;
  lastReleasedAt?: string;
  activeIdea?: Idea;
  activeIdeaEstimate?: KingmakerEstimate;
  basisPlain: string;
}): PublicExpansionTelemetry {
  const { proven, inProgress, missing } = input.audit;
  const total = proven + inProgress + missing;
  const now = Date.parse(input.generatedAt);
  const last = input.lastReleasedAt ? Date.parse(input.lastReleasedAt) : now;
  return {
    generatedAt: input.generatedAt,
    provenCount: proven,
    inProgressCount: inProgress,
    missingCount: missing,
    totalAudited: total,
    provenFraction: total > 0 ? Math.round((proven / total) * 1000) / 1000 : 0,
    publicContributionExpansionCount: input.publicContributionExpansionCount,
    timeSinceLastReleaseMs: Math.max(0, now - last),
    activeIdeaTitle: input.activeIdea?.title,
    activeContributorCreditPlain: input.activeIdea ? `Contributor: ${input.activeIdea.contributorWatermark}` : undefined,
    activeIdeaEstimate: input.activeIdea && input.activeIdeaEstimate
      ? (input.activeIdeaEstimate.estimated
        ? { rangePlain: input.activeIdeaEstimate.rangePlain, basisPlain: input.activeIdeaEstimate.basisPlain }
        : { publicStatusPlain: input.activeIdeaEstimate.publicStatusPlain, basisPlain: input.activeIdeaEstimate.basisPlain })
      : undefined,
    basisPlain: input.basisPlain,
  };
}

// ── Durable ledger ───────────────────────────────────────────────────────────
export interface OpenDevLedger {
  addContributor(c: Contributor): void;
  addIdea(i: Idea): void;
  contributors(): Contributor[];
  ideas(): Idea[];
  hallOfFame(): Array<{ displayName: string; organizationName?: string; publicCreditPlain: string; contributionCount: number }>;
}

function hallOf(cs: Contributor[]): ReturnType<OpenDevLedger['hallOfFame']> {
  return cs.filter((c) => c.hallOfFameVisible).map((c) => ({ displayName: c.displayName, organizationName: c.organizationName, publicCreditPlain: c.publicCreditPlain, contributionCount: c.contributionCount }));
}

// The store is append-only, so a Contributor's contributionCount is not mutated in place — it is DERIVED
// from the ideas ledger (the count of ideas that contributor has submitted). This lets the published credit
// advance as each idea is accepted, without a fragile in-place update of the durable JSONL.
function withDerivedCounts(cs: Contributor[], is: Idea[]): Contributor[] {
  const byContributor = new Map<string, number>();
  for (const i of is) byContributor.set(i.contributorId, (byContributor.get(i.contributorId) ?? 0) + 1);
  return cs.map((c) => ({ ...c, contributionCount: byContributor.get(c.contributorId) ?? c.contributionCount }));
}

export function createMemoryOpenDev(): OpenDevLedger {
  const cs: Contributor[] = []; const is: Idea[] = [];
  return { addContributor: (c) => { cs.push(c); }, addIdea: (i) => { is.push(i); }, contributors: () => withDerivedCounts(cs, is), ideas: () => is.slice(), hallOfFame: () => hallOf(withDerivedCounts(cs, is)) };
}

export function openDevDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_OPENDEV_DIR ? resolve(env.SOLOMON_OPENDEV_DIR) : resolve(process.cwd(), 'data', 'open-dev');
}
function readJsonl<T>(path: string): T[] {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch { return []; } // no file yet
  const out: T[] = [];
  let damaged = false;
  // Parse record-by-record: keep every valid line and skip only the damaged (usually truncated trailing) one,
  // instead of discarding ALL records when any single line throws — that would erase every prior contributor/idea.
  for (const line of raw.split('\n')) {
    if (!line) continue; // blank line / trailing newline
    try { out.push(JSON.parse(line) as T); } catch { damaged = true; }
  }
  // Repair: rewrite only the valid records so a subsequent append starts on a clean newline boundary
  // instead of concatenating onto a partial line (which would corrupt the appended record too).
  if (damaged) {
    try { writeFileSync(path, out.map((r) => JSON.stringify(r) + '\n').join(''), 'utf8'); } catch { /* read-only fs: recovered rows still returned in-memory */ }
  }
  return out;
}
function appendJsonl(path: string, v: unknown): void { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(v) + '\n', 'utf8'); }

export function createFileOpenDev(dir: string = openDevDataDir()): OpenDevLedger {
  const cPath = join(dir, 'contributors.jsonl'); const iPath = join(dir, 'ideas.jsonl');
  const cs: Contributor[] = readJsonl<Contributor>(cPath); const is: Idea[] = readJsonl<Idea>(iPath);
  return {
    addContributor: (c) => { cs.push(c); appendJsonl(cPath, c); },
    addIdea: (i) => { is.push(i); appendJsonl(iPath, i); },
    contributors: () => withDerivedCounts(cs, is),
    ideas: () => is.slice(),
    hallOfFame: () => hallOf(withDerivedCounts(cs, is)),
  };
}

// ── Durable idea lifecycle transitions (DRAWN / RELEASED) ─────────────────────
// The ideas ledger is append-only, so a lifecycle change is an appended TRANSITION record; readers overlay
// the latest transition per idea (last write wins). Moved here from routes/hall-of-fame.ts so the Kingmaker
// lifecycle join (a Vault release) and the ROOT route write the SAME durable record — one source of truth.

export interface IdeaTransitionRecord {
  ideaId: string;
  status: IdeaStatus;
  drawnAt?: string;
  releasedAt?: string;
  at: string;
  /** Kingmaker lifecycle linkage (present when the transition came from the governed lifecycle). */
  lifecycleId?: string;
  vaultId?: string;
  releaseProductId?: string;
  /** Recorded at draw: the Kingmaker estimate computed from operational data (or Founder Review Pending). */
  estimate?: KingmakerEstimate;
  /** Public wording for a drawn idea that is parked, e.g. "Founder Review Pending". */
  publicNotePlain?: string;
}

export function ideaTransitionsFile(dir: string = openDevDataDir()): string { return join(dir, 'idea-transitions.jsonl'); }

export function readIdeaTransitions(dir: string = openDevDataDir()): IdeaTransitionRecord[] {
  // Same record-by-record recovery as readJsonl: a truncated trailing line never wipes prior DRAWN/RELEASED state.
  return readJsonl<IdeaTransitionRecord>(ideaTransitionsFile(dir));
}

export function recordIdeaTransition(idea: Idea, extra: Omit<Partial<IdeaTransitionRecord>, 'ideaId' | 'status' | 'drawnAt' | 'releasedAt' | 'at'> = {}, dir: string = openDevDataDir()): IdeaTransitionRecord {
  const record: IdeaTransitionRecord = { ideaId: idea.ideaId, status: idea.status, drawnAt: idea.drawnAt, releasedAt: idea.releasedAt, at: new Date().toISOString(), ...extra };
  appendJsonl(ideaTransitionsFile(dir), record);
  return record;
}

/** Latest transition per idea (last write wins). */
export function latestIdeaTransitions(transitions: IdeaTransitionRecord[]): Map<string, IdeaTransitionRecord> {
  const latest = new Map<string, IdeaTransitionRecord>();
  for (const t of transitions) latest.set(t.ideaId, t);
  return latest;
}

/** The ledger's ideas with the latest durable transition applied — so DRAWN/RELEASED counts advance. */
export function overlayIdeaTransitions(ideas: Idea[], transitions: IdeaTransitionRecord[]): Idea[] {
  const latest = latestIdeaTransitions(transitions);
  return ideas.map((i) => {
    const t = latest.get(i.ideaId);
    return t ? { ...i, status: t.status, drawnAt: t.drawnAt ?? i.drawnAt, releasedAt: t.releasedAt ?? i.releasedAt } : i;
  });
}

/** The estimate recorded for an idea at draw time (searching back through its transitions), if any. */
export function recordedIdeaEstimate(transitions: IdeaTransitionRecord[], ideaId: string): KingmakerEstimate | undefined {
  for (let i = transitions.length - 1; i >= 0; i -= 1) {
    const t = transitions[i]!;
    if (t.ideaId === ideaId && t.estimate) return t.estimate;
  }
  return undefined;
}

export function markIdeaReleased(idea: Idea, releasedAt: string = new Date().toISOString()): Idea {
  return { ...idea, status: 'RELEASED', releasedAt };
}
