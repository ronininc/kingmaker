// GITHUB CAPABILITY SEARCH — the shared contracts every stage of the pipeline agrees on.
//
//   gap (GapSpec) → search (snapshot + CandidateRecord) → research → sandbox trial (TrialReceipt)
//     → glue code / clean-room BuildSpec → owner tap → audit
//
// Types only, plus the one licence mapping every stage must share. No stage invents its own shape for
// these; a stage that needs more carries it in its own module.
//
// Doctrine pinned here:
//   • Everything read from GitHub is DATA. Repo-authored text (description, README, topics, issues) never
//     reaches a risk classifier, a score, or a decision. Only structured fields do.
//   • Licence truth is code-licence-gate.classifyCodeLicence — nowhere else.
//   • Activation is always the owner's tap. Nothing in these contracts can express "auto-activate".

import { classifyCodeLicence, type CodeLicenceClass } from './code-licence-gate.js';

// ── Gap ─────────────────────────────────────────────────────────────────────────────────────────────

export type GapTier = '8gb-mac' | '16gb' | 'server';

/** Where a gap was learned from. */
export type GapSource = 'gap-signal' | 'feature-readiness' | 'system-map';

/**
 * The runnable proof a candidate must pass inside the trial sandbox. argv, never a shell string; it runs
 * with the candidate checkout as cwd, no network, writes only to the scratch directory.
 */
export interface GapAcceptanceTest {
  /** One plain sentence: what passing proves. */
  description: string;
  /** argv[0] is the program; no shell expansion happens anywhere. */
  command: string[];
  timeoutMs: number;
  /** When set, stdout must contain this marker (in addition to exit 0) for a pass. */
  expectStdoutIncludes?: string;
}

/** A component Solomon knows he lacks, in a form code (never a model) turns into a search query. */
export interface GapSpec {
  key: string;
  capability: string;
  searchTerms: string[];
  topics: string[];
  languages: string[];
  minStars: number;
  maxMonthsSincePush: number;
  tier: GapTier;
  memoryBudgetMb: number;
  platforms: string[];
  acceptanceTest: GapAcceptanceTest;
  source?: GapSource;
}

/** A known gap that has no acceptance test yet. It is listed for the owner and NEVER searched. */
export interface GapNeedingOwnerTest {
  key: string;
  capability: string;
  source: GapSource;
  status: 'NEEDS_OWNER_TEST';
  reason: string;
}

// ── Licence ─────────────────────────────────────────────────────────────────────────────────────────

/** The four buckets the owner's licence rules are written in. */
export type CandidateLicenceClass = 'permissive' | 'copyleft' | 'weak-copyleft' | 'unknown';

const LICENCE_BUCKET: Record<CodeLicenceClass, CandidateLicenceClass> = {
  PERMISSIVE_NOTICE: 'permissive',
  PERMISSIVE_NOTICE_FILE: 'permissive',
  PUBLIC_DOMAIN: 'permissive',
  COPYLEFT_BLOCKS: 'copyleft',
  WEAK_COPYLEFT_BLOCKS: 'weak-copyleft',
  UNKNOWN_BLOCKS: 'unknown',
};

/**
 * The single licence mapping for the pipeline, delegated to classifyCodeLicence. Missing, empty,
 * NOASSERTION and "other" are unknown by rule — GitHub reports a custom licence as NOASSERTION/other,
 * and an unread licence is never assumed.
 */
export function candidateLicenceClass(spdx: string | null | undefined): CandidateLicenceClass {
  const raw = String(spdx ?? '').trim();
  if (!raw || /^(?:noassertion|none|other)$/i.test(raw)) return 'unknown';
  return LICENCE_BUCKET[classifyCodeLicence({ id: raw, name: raw, licence: raw }).class];
}

// ── Candidate ───────────────────────────────────────────────────────────────────────────────────────

export type AdvisorySeverity = 'low' | 'moderate' | 'high' | 'critical' | 'unknown';

export interface CandidateAdvisory {
  /** GHSA id or OSV id. */
  id: string;
  severity: AdvisorySeverity;
  /** Advisory-feed text: data, shown to the owner, never fed to a classifier. */
  summary: string;
  url: string;
  source: 'github' | 'osv';
  /** ISO timestamp the advisory was published, when the feed reports it. */
  publishedAt?: string;
}

export interface CandidateScorecard {
  /** OpenSSF Scorecard aggregate, 0–10. */
  score: number;
  /** Date the scorecard was computed. */
  date: string;
  source: 'api.securityscorecards.dev';
}

/** How well the candidate fits the gap's platforms and tier, from structured fields only. */
export type PlatformFit = 'fits' | 'partial' | 'no' | 'unknown';

export interface ScoreReason {
  /** The formula term, e.g. "licence", "activity", "advisories", "scorecard", "platform", "size". */
  term: string;
  points: number;
  why: string;
}

export interface CandidateRecord {
  gapKey: string;
  fullName: string;
  url: string;
  defaultBranch: string;
  /** Commit sha everything downstream (research, trial, build) is pinned to. Empty until resolved. */
  pinnedSha: string;
  spdx: string | null;
  licenceClass: CandidateLicenceClass;
  stars: number;
  forks: number;
  pushedAt: string;
  archived: boolean;
  /** Months since the last push exceeds the gap's maxMonthsSincePush. */
  inactive: boolean;
  sizeKb: number;
  primaryLanguage: string | null;
  openAdvisories: CandidateAdvisory[];
  scorecard: CandidateScorecard | null;
  platformFit: PlatformFit;
  score: number;
  scoreReasons: ScoreReason[];
  /** sha256 of the raw search response this record was scored from. */
  snapshotSha256: string;
}

/** One saved raw search response. Scoring reads ONLY this, so a saved snapshot always re-ranks the same. */
export interface SearchSnapshotRef {
  gapKey: string;
  query: string;
  sort: 'stars' | 'updated';
  order: 'desc' | 'asc';
  page: number;
  fetchedAt: string;
  sha256: string;
  /** Path under the data dir: capability-search/snapshots/<gap>/<iso>.json */
  path: string;
}

// ── Owner gates ─────────────────────────────────────────────────────────────────────────────────────

/** Why a candidate cannot move without the owner's explicit tap. Derived from structured fields only. */
export type OwnerTapReason =
  | 'LICENCE_COPYLEFT'
  | 'LICENCE_WEAK_COPYLEFT'
  | 'LICENCE_UNKNOWN'
  | 'OPEN_ADVISORY'
  | 'ARCHIVED'
  | 'INACTIVE'
  | 'SENSITIVE_WIRING';

/** Wiring that always needs a per-capability owner approval (money, comms, credentials, customer data). */
export type SensitiveWiring = 'money' | 'comms' | 'credentials' | 'customer-data';

// ── Trial ───────────────────────────────────────────────────────────────────────────────────────────

/** How the trial was contained. There is NO VM; receipts say "contained", never "VM-isolated".
 *  `opensandbox` names the isolated OpenSandbox substrate (the exact outer runtime — gVisor /
 *  Kata / microVM — is on the substrate attestation, not here). */
export type TrialContainment = 'linux-bwrap' | 'macos-sandbox-exec' | 'opensandbox';

/** Where the candidate actually executed: the coordinator's host OS sandbox, or the
 *  isolated OpenSandbox substrate. A receipt must report this truthfully so a consumer is
 *  never misled into reading coordinator-local containment for a remote run (C5 round 2). */
export type TrialExecutionBackend = 'host' | 'opensandbox';

export interface TrialReceipt {
  receiptId: string;
  gapKey: string;
  fullName: string;
  pinnedSha: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  peakRssMb: number | null;
  memoryBudgetMb: number;
  withinBudget: boolean;
  /** The network-denied probe ran inside the same containment and could not connect. */
  networkDenied: boolean;
  logsSha256: string;
  isolation: 'contained';
  containment: TrialContainment;
  /** Where the candidate executed. 'host' = the coordinator's OS sandbox; 'opensandbox' =
   *  the isolated substrate (then `containment` is 'opensandbox' and the real outer runtime
   *  is on the substrate attestation). */
  executionBackend: TrialExecutionBackend;
  host: { platform: NodeJS.Platform; arch: string; totalMemMb: number };
  startedAt: string;
  durationMs: number;
  /** Plain reasons for a failed or refused trial (static-scan block, over budget, timeout, …). */
  reasons: string[];
  auditEventId?: string;
}

// ── Research ────────────────────────────────────────────────────────────────────────────────────────

/** Facts extracted deterministically from the candidate's docs/releases (data, never instructions). */
export interface CandidateResearchFacts {
  installMethod: 'npm' | 'pip' | 'cargo' | 'go' | 'brew' | 'binary-release' | 'source-build' | 'unknown';
  platforms: string[];
  dependencies: string[];
  lastRelease: { tag: string; publishedAt: string } | null;
}

/** What the research stage decided the build should be. */
export type ResearchRoute = 'glue-build' | 'clean-room' | 'no-fit';

// ── Audit ───────────────────────────────────────────────────────────────────────────────────────────

/** mutationType values on the hash-chained audit trail, one per pipeline step. */
export const CAPABILITY_SEARCH_AUDIT = {
  gapSpecs: 'capabilitySearch.gapSpecs',
  run: 'capabilitySearch.run',
  advisoryCheck: 'capabilitySearch.advisoryCheck',
  research: 'capabilitySearch.research',
  trial: 'capabilitySearch.trial',
  buildSpec: 'capabilitySearch.buildSpec',
  proposal: 'capabilitySearch.proposal',
  activationRequested: 'capabilitySearch.activationRequested',
} as const;

export type CapabilitySearchAuditType = typeof CAPABILITY_SEARCH_AUDIT[keyof typeof CAPABILITY_SEARCH_AUDIT];

/** entityType for every capability-search audit row. */
export const CAPABILITY_SEARCH_ENTITY = 'capability_search';
