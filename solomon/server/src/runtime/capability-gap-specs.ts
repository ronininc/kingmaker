// CAPABILITY GAP SPECS — step 1 of the GitHub capability search: the components Solomon knows he lacks, as
// GapSpecs code (never a model) turns into a search — plus the resolver that turns a searched gap into the
// DiscoveredResource the gap trigger proposes.
//
// SOURCES
//   (a) gap signals   — capabilities the operator asked for and Solomon could not satisfy
//                       (capability-gap-trigger.detectCapabilityGaps, read from the audit chain).
//   (b) readiness     — the readiness registry's not-ready features. The registry lives in the app
//                       (app/src/machine/featureReadinessCore.ts — UI code, outside the server build) and its
//                       server half (feature-readiness.ts, async and cached). Every FAILED code either names a
//                       configuration fix for a component Solomon already has (start Ollama, install Blender,
//                       seal the CRM token, grant a macOS permission) — not a missing component — and the
//                       operator's rule is that readiness is shown only when he uses a feature prematurely,
//                       never volunteered in a list. So readiness contributes no gap today; the mirror table
//                       FEATURE_READINESS_GAP_DISPOSITION records that decision per feature id, keyed by the
//                       server's own ServerFeatureId type, so a new readiness feature fails the build until
//                       someone decides whether its not-ready state is a component gap.
//   (c) system map    — runtimes SOLOMON_SYSTEM_MAP.md lists as staged but not shipped, and its true gaps.
//
// THE CURATED TABLE is code-owned: each known gap key → its GapSpec fields. A gap carries a runnable
// acceptance test only where an honest one exists: argv run in the candidate checkout, offline, contained,
// against a candidate nobody has seen yet. Where proving the capability needs model weights the trial
// cannot fetch, a camera, recorded fixtures of real people or a live account, the gap has NO test: it is
// listed as NEEDS_OWNER_TEST ("needs a test from the owner") and is NEVER searched. A recorded gap signal
// whose key has no curated spec is NEEDS_OWNER_TEST too.
//
// THE RESOLVER (resolveGapResources) is the async pre-phase of POST /gaps/scan. For each detected gap with a
// searchable spec it uses the latest saved search run when that run is fresh; otherwise — only when the
// github-capability-search channel is approved AND the operator explicitly asked OR the owner's standing
// permission covers the search — it runs the search, pins the top candidate and checks its advisories. The
// resource it hands the (synchronous) trigger is built from the GapSpec (Solomon-owned name, capabilities,
// acceptance proof) and the candidate's STRUCTURED fields; its description is written here by code, never
// copied from the repository. No spec, no candidate, channel off or not permitted → no resource, so the
// trigger keeps today's native clean-room default, and the resolution says why.
//
// Matching an owner's phrase to a gap (matchGapKey / matchGapSpec) is a fixed keyword table: whole-word
// phrase match, longest phrase wins, ties by key. No model.

import { createHash } from 'node:crypto';
import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { detectCapabilityGaps, type DetectedCapabilityGap, type GapResourceProvenance } from './capability-gap-trigger.js';
import type { DiscoveredResource } from './capability-build-proposal.js';
import {
  UNCHECKED_GITHUB_ADVISORIES,
  checkRepositoryAdvisories,
  fetchScorecard,
} from './capability-advisories.js';
import {
  SEARCH_CHANNEL,
  GithubCapabilitySearchError,
  latestSearchRun,
  pinCandidateSha,
  rankStoredSnapshots,
  runGithubCapabilitySearch,
} from './github-capability-search.js';
import { monthsSincePush } from './github-capability-score.js';
import { outboundChannelApproved } from './network-policy.js';
import { autonomousCapabilitySearchAllowed } from './capability-search-permission.js';
import type { ServerFeatureId } from './feature-readiness.js';
import {
  CAPABILITY_SEARCH_AUDIT,
  CAPABILITY_SEARCH_ENTITY,
  type AdvisorySeverity,
  type CandidateAdvisory,
  type CandidateRecord,
  type CandidateScorecard,
  type GapAcceptanceTest,
  type GapNeedingOwnerTest,
  type GapSource,
  type GapSpec,
  type GapTier,
} from './github-capability-contracts.js';

// ── Acceptance tests ────────────────────────────────────────────────────────────────────────────────

/**
 * The candidate's own node:test suite, run by Node's built-in runner (no package.json script, no shell, no
 * dev dependency). TAP output: "ok 1 - " appears only when at least one test ran, so an empty checkout can
 * never pass on exit 0 alone. It proves the pinned code's own tests pass offline, contained, within the
 * memory budget on this tier; the capability itself is proven again by the build step's adapter test.
 */
function nodeOwnSuiteTest(what: string): GapAcceptanceTest {
  return {
    description: `The candidate's own node:test suite for ${what} passes offline in the contained trial, with at least one test run and peak memory within the gap's budget.`,
    command: ['node', '--test', '--test-reporter=tap'],
    timeoutMs: 180_000,
    expectStdoutIncludes: 'ok 1 - ',
  };
}

// ── The curated table ───────────────────────────────────────────────────────────────────────────────

type CuratedSearch = Pick<GapSpec, 'searchTerms' | 'topics' | 'languages' | 'minStars' | 'maxMonthsSincePush' | 'tier' | 'memoryBudgetMb' | 'platforms' | 'acceptanceTest'>;

interface CuratedGapBase {
  key: string;
  capability: string;
  source: GapSource;
  /** Where the gap is recorded. */
  evidence: string;
  /** Owner phrases that name this gap (whole-word, case- and punctuation-insensitive). */
  phrases: string[];
}

type CuratedGap =
  | (CuratedGapBase & { search: CuratedSearch; needsOwnerTest?: never })
  | (CuratedGapBase & { search?: never; needsOwnerTest: string });

// Rules for every searchable entry: topics × languages ≤ 6 (the plan is topic × language × 8 licence keys,
// capped at 48 searches); each topic is one GitHub topic token; search terms carry real words (a
// qualifier-only search is refused). Capability labels and test descriptions are plain component words —
// they reach the Kingmaker classifier as Solomon-owned text.
const CURATED_GAPS: readonly CuratedGap[] = [
  {
    key: 'openscad-modelling',
    capability: 'OpenSCAD solid models rendered to STL in-process',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 6 (no text-to-geometry) and Fabrication CAD preview (box only; OpenSCAD tool-gated)',
    phrases: ['openscad', 'scad', 'parametric cad', 'text to cad', 'text to geometry', 'solid modelling', 'solid modeling', 'csg modelling', 'csg modeling', 'cad model'],
    search: {
      searchTerms: ['openscad'],
      topics: ['openscad'],
      languages: ['javascript', 'typescript'],
      minStars: 20,
      maxMonthsSincePush: 24,
      tier: '8gb-mac',
      memoryBudgetMb: 768,
      platforms: ['macos', 'linux'],
      acceptanceTest: nodeOwnSuiteTest('OpenSCAD parsing and mesh output'),
    },
  },
  {
    key: 'mcp-connector',
    capability: 'One governed connector class for any MCP server',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 9 (generic MCP connector class)',
    phrases: ['mcp', 'mcp client', 'mcp server', 'mcp connector', 'model context protocol'],
    search: {
      searchTerms: ['mcp client'],
      topics: ['mcp'],
      languages: ['typescript'],
      minStars: 100,
      maxMonthsSincePush: 6,
      tier: '8gb-mac',
      memoryBudgetMb: 256,
      platforms: ['macos', 'linux'],
      acceptanceTest: nodeOwnSuiteTest('the MCP client protocol'),
    },
  },
  {
    key: 'speaker-diarization',
    capability: 'Speaker diarization (who spoke when)',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, not shipped: pyannote segmentation model not bundled',
    phrases: ['speaker diarization', 'speaker diarisation', 'diarization', 'diarisation', 'who spoke when'],
    needsOwnerTest: 'Proving diarization needs a segmentation model the offline trial cannot fetch and a recorded multi-speaker fixture; the owner names the test (and the recording) before this gap is ever searched.',
  },
  {
    key: 'document-layout-extraction',
    capability: 'Document layout extraction (tables and reading order) from PDFs',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, not shipped: Docling not in the app Resources',
    phrases: ['docling', 'document layout', 'layout extraction', 'pdf layout', 'pdf tables', 'table extraction'],
    needsOwnerTest: 'Layout extraction depends on layout models the offline trial cannot fetch; plain PDF text is already covered. The owner names the documents and the expected tables first.',
  },
  {
    key: 'camera-task-context',
    capability: 'Camera task context (pose and hand landmarks)',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, not shipped: MediaPipe holistic (knowledge-runtime) not in the app Resources',
    phrases: ['camera task context', 'mediapipe holistic', 'holistic landmarks', 'pose landmarks', 'hand landmarks', 'pose and hand'],
    needsOwnerTest: 'Needs landmark model weights and camera frames the contained trial does not have; the owner supplies the frames and the expected landmarks.',
  },
  {
    key: 'face-landmarks',
    capability: 'Face landmarks for the visual active-speaker signal',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 3 (MediaPipe FaceLandmarker, visual half of speaker fusion)',
    phrases: ['face landmarks', 'face landmarker', 'face mesh', 'active speaker', 'visual active speaker'],
    needsOwnerTest: 'Needs a face landmark model and video of real people; the owner supplies the fixture before any search.',
  },
  {
    key: 'premium-tts',
    capability: 'Expressive local text-to-speech voice',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, presence-gated: Chatterbox TTS',
    phrases: ['chatterbox', 'premium tts', 'expressive tts', 'premium voice', 'expressive voice'],
    needsOwnerTest: 'Voice quality needs model weights and a listening judgement no offline argv can make; the owner names the test (voice licences also pass the media-weights gate).',
  },
  {
    key: 'semantic-rail',
    capability: 'Semantic rail checks on replies',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, presence-gated: NeMo semantic rail (shadow only)',
    phrases: ['nemo rail', 'nemo guardrails', 'semantic rail', 'semantic guardrail'],
    needsOwnerTest: 'Needs a sidecar model and the owner\'s own allowed/refused reply fixtures.',
  },
  {
    key: 'coding-worker',
    capability: 'Local coding worker',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — staged, presence-gated: Goose coding worker',
    phrases: ['goose', 'coding worker', 'coding agent', 'code worker'],
    needsOwnerTest: 'Needs a local model and a repository task with a known answer; the owner names the task.',
  },
  {
    key: 'generative-image',
    capability: 'Local image generation',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 4 (FLUX.1-schnell via ComfyUI, no weights installed)',
    phrases: ['image generation', 'generate images', 'generate an image', 'text to image', 'flux'],
    needsOwnerTest: 'Needs model weights (through the media-weights licence gate) and a visual judgement; the owner names the test.',
  },
  {
    key: 'generative-video',
    capability: 'Local video generation',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 5 (never produces a frame)',
    phrases: ['video generation', 'generate video', 'generate a video', 'text to video'],
    needsOwnerTest: 'Needs model weights and a server-tier host; the owner names the test.',
  },
  {
    key: 'cloudflare-connector',
    capability: 'Cloudflare D1, KV and R2 connector',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 8 (Cloudflare-native connector)',
    phrases: ['cloudflare connector', 'cloudflare d1', 'd1 database', 'workers kv', 'r2 bucket', 'cloudflare r2', 'cloudflare kv'],
    needsOwnerTest: 'Proving it needs a live Cloudflare account and its token; offline unit tests of request shapes would prove nothing. The owner names the account test.',
  },
  {
    key: 'google-workspace-ingestion',
    capability: 'Google Calendar, Drive, Docs, Sheets and Contacts ingestion',
    source: 'system-map',
    evidence: 'SOLOMON_SYSTEM_MAP.md — true gap 7 (Workspace read beyond Gmail, no ingestion adapter)',
    phrases: ['google workspace', 'google drive', 'google docs', 'google sheets', 'google calendar', 'google contacts'],
    needsOwnerTest: 'Proving it needs a live Google account through OAuth; the owner names the account test.',
  },
];

// Deliberately NOT in the table (each is a wiring job on something Solomon already has, not a missing
// component a search could find): semantic vector retrieval (engine built, not wired), mesh compute
// transport (superseded: home base, no offload), per-node data layer, the autonomous repair loop, and
// Blender/Godot (known applications, installed — the Titan readiness fix).

/**
 * Readiness mirror (source b). Keyed by the server registry's own feature ids (feature-readiness.ts), which
 * is the server half of app/src/machine/featureReadinessCore.ts (voice is renderer-only and has no server
 * state). Every current FAILED code is a configuration fix for a component Solomon has.
 */
export const FEATURE_READINESS_GAP_DISPOSITION: Readonly<Record<ServerFeatureId, {
  disposition: 'configuration' | 'component-gap';
  /** Curated gap key when the not-ready state means a missing component; null for configuration. */
  gapKey: string | null;
  readinessCodes: readonly string[];
  why: string;
}>> = {
  'gods-eye': { disposition: 'configuration', gapKey: null, readinessCodes: ['GODS_EYE_NOT_INSTALLED'], why: 'The console is installed by its setup script.' },
  codegen: { disposition: 'configuration', gapKey: null, readinessCodes: ['OLLAMA_DOWN', 'NO_CODING_MODEL'], why: 'Ollama is started and a local coding model is pulled.' },
  titan: { disposition: 'configuration', gapKey: null, readinessCodes: ['TITAN_RENDERER_MISSING'], why: 'Blender or Godot is installed.' },
  research: { disposition: 'configuration', gapKey: null, readinessCodes: ['SEARXNG_NOT_CONFIGURED', 'SEARXNG_DOWN', 'SEARXNG_*'], why: 'SearXNG is started and its port configured.' },
  crm: { disposition: 'configuration', gapKey: null, readinessCodes: ['CRM_NOT_CONNECTED'], why: 'The CRM token is sealed in the credentials vault.' },
  'mac-control': { disposition: 'configuration', gapKey: null, readinessCodes: ['MAC_CONTROL_OFF', 'GHOST_OS_NOT_CONFIGURED', 'ACCESSIBILITY_NOT_GRANTED', 'SCREEN_RECORDING_NOT_GRANTED'], why: 'A switch, ghost-os and two macOS permissions.' },
};

const BY_KEY = new Map(CURATED_GAPS.map((entry) => [entry.key, entry]));

function isSearchable(entry: CuratedGap): entry is CuratedGapBase & { search: CuratedSearch } {
  return entry.search !== undefined;
}

function toGapSpec(entry: CuratedGapBase & { search: CuratedSearch }): GapSpec {
  const s = entry.search;
  return {
    key: entry.key,
    capability: entry.capability,
    searchTerms: [...s.searchTerms],
    topics: [...s.topics],
    languages: [...s.languages],
    minStars: s.minStars,
    maxMonthsSincePush: s.maxMonthsSincePush,
    tier: s.tier,
    memoryBudgetMb: s.memoryBudgetMb,
    platforms: [...s.platforms],
    acceptanceTest: { ...s.acceptanceTest, command: [...s.acceptanceTest.command] },
    source: entry.source,
  };
}

function toNeedsOwnerTest(entry: CuratedGapBase & { needsOwnerTest: string }): GapNeedingOwnerTest {
  return { key: entry.key, capability: entry.capability, source: entry.source, status: 'NEEDS_OWNER_TEST', reason: entry.needsOwnerTest };
}

function byKey(a: { key: string }, b: { key: string }): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Every curated gap key, ascending. */
export function listCuratedGapKeys(): string[] {
  return CURATED_GAPS.map((entry) => entry.key).sort();
}

/** The searchable GapSpec for a curated key — null when the key is unknown or has no acceptance test. */
export function gapSpecForKey(key: string): GapSpec | null {
  const entry = BY_KEY.get(String(key ?? ''));
  return entry && isSearchable(entry) ? toGapSpec(entry) : null;
}

/** The NEEDS_OWNER_TEST record for a curated key that has no acceptance test, else null. */
export function needsOwnerTestForKey(key: string): GapNeedingOwnerTest | null {
  const entry = BY_KEY.get(String(key ?? ''));
  return entry && !isSearchable(entry) ? toNeedsOwnerTest(entry) : null;
}

// ── Matching an owner's phrase (no model) ───────────────────────────────────────────────────────────

const MAX_MATCH_TEXT = 500;

function matchWords(text: string): string {
  return String(text ?? '').slice(0, MAX_MATCH_TEXT).normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const MATCH_TABLE: ReadonlyArray<{ key: string; phrase: string }> = CURATED_GAPS
  .flatMap((entry) => [entry.key.replace(/-/g, ' '), ...entry.phrases].map((phrase) => ({ key: entry.key, phrase: matchWords(phrase) })))
  .filter((row) => row.phrase.length > 0);

/**
 * The curated gap an owner's phrase names, searchable or not ("speaker diarization" → speaker-diarization).
 * Whole-word phrase match; the longest matching phrase wins, ties go to the lower key. Deterministic.
 */
export function matchGapKey(text: string): string | null {
  const padded = ` ${matchWords(text)} `;
  if (padded.trim().length === 0) return null;
  let best: { key: string; length: number } | null = null;
  for (const row of MATCH_TABLE) {
    if (!padded.includes(` ${row.phrase} `)) continue;
    if (!best || row.phrase.length > best.length || (row.phrase.length === best.length && row.key < best.key)) {
      best = { key: row.key, length: row.phrase.length };
    }
  }
  return best ? best.key : null;
}

/** The searchable GapSpec an owner's phrase names; null when nothing matches or the gap still needs a test. */
export function matchGapSpec(text: string): GapSpec | null {
  const key = matchGapKey(text);
  return key ? gapSpecForKey(key) : null;
}

function curatedFor(gap: Pick<DetectedCapabilityGap, 'capabilityKey' | 'capability'>): CuratedGap | null {
  return BY_KEY.get(gap.capabilityKey) ?? BY_KEY.get(matchGapKey(gap.capability) ?? '') ?? null;
}

// ── The listing ─────────────────────────────────────────────────────────────────────────────────────

const LISTING_ENTITY_ID = 'gap-specs';
const lastListingHash = new Map<string, string>();

function requireTenant(value: unknown): string {
  const tenantId = typeof value === 'string' ? value.trim() : '';
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for the capability gap listing.');
  return tenantId;
}

function readLastListingHash(tenantId: string): string {
  const row = getGovernanceStorage().read('capabilityGapSpecsLastListing', (db) => db.prepare(`
    SELECT payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType = ? AND entityType = ? AND entityId = ?
    ORDER BY sequence DESC LIMIT 1
  `).get(tenantId, CAPABILITY_SEARCH_AUDIT.gapSpecs, CAPABILITY_SEARCH_ENTITY, LISTING_ENTITY_ID) as { payloadJson: string } | undefined);
  if (!row) return '';
  try {
    const hash = (JSON.parse(row.payloadJson) as { listSha256?: unknown }).listSha256;
    return typeof hash === 'string' ? hash : '';
  } catch {
    return '';
  }
}

/** One audit row per CHANGE of the tenant's listing (sha256 of the canonical list), never one per read. */
function auditListingIfChanged(tenantId: string, listing: { searchable: GapSpec[]; needsOwnerTest: GapNeedingOwnerTest[] }): void {
  const listSha256 = createHash('sha256').update(JSON.stringify(listing)).digest('hex');
  const last = lastListingHash.get(tenantId) ?? readLastListingHash(tenantId);
  if (last === listSha256) {
    lastListingHash.set(tenantId, last);
    return;
  }
  appendAuditEvent({
    tenantId,
    userId: 'system-capability-gap-specs',
    mutationType: CAPABILITY_SEARCH_AUDIT.gapSpecs,
    entityType: CAPABILITY_SEARCH_ENTITY,
    entityId: LISTING_ENTITY_ID,
    operation: CAPABILITY_SEARCH_AUDIT.gapSpecs,
    payload: {
      listSha256,
      previousSha256: last || null,
      searchable: listing.searchable.map((spec) => ({ key: spec.key, source: spec.source ?? null, tier: spec.tier, memoryBudgetMb: spec.memoryBudgetMb })),
      needsOwnerTest: listing.needsOwnerTest.map((gap) => ({ key: gap.key, source: gap.source })),
    },
  });
  lastListingHash.set(tenantId, listSha256);
}

/**
 * Solomon's known gaps for a tenant: curated searchable specs, plus every gap that needs a test from the
 * owner (curated gaps without a test, and recorded gap signals no curated spec covers). Both lists are in
 * key order. A recorded signal that names a curated gap folds into that gap. Audited only when it changes.
 */
export function listCapabilityGaps(input: { tenantId: string; threshold?: number }): { searchable: GapSpec[]; needsOwnerTest: GapNeedingOwnerTest[] } {
  const tenantId = requireTenant(input?.tenantId);
  const searchable: GapSpec[] = [];
  const needsOwnerTest: GapNeedingOwnerTest[] = [];
  for (const entry of CURATED_GAPS) {
    if (isSearchable(entry)) searchable.push(toGapSpec(entry));
    else needsOwnerTest.push(toNeedsOwnerTest(entry as CuratedGapBase & { needsOwnerTest: string }));
  }
  const seen = new Set<string>(CURATED_GAPS.map((entry) => entry.key));
  for (const gap of detectCapabilityGaps({ tenantId, threshold: input.threshold })) {
    if (curatedFor(gap) || seen.has(gap.capabilityKey)) continue;
    seen.add(gap.capabilityKey);
    needsOwnerTest.push({
      key: gap.capabilityKey,
      capability: gap.capability,
      source: 'gap-signal',
      status: 'NEEDS_OWNER_TEST',
      reason: 'Requested and not satisfied, but no curated gap spec with an acceptance test covers it; it is never searched until the owner gives a test.',
    });
  }
  const listing = { searchable: searchable.sort(byKey), needsOwnerTest: needsOwnerTest.sort(byKey) };
  auditListingIfChanged(tenantId, listing);
  return listing;
}

// ── Resolver: detected gap → GitHub candidate → DiscoveredResource ──────────────────────────────────

/** A saved search run younger than this is reused instead of searching again. */
export const SAVED_RUN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** An advisory check read back from the audit trail (no network allowed) counts only when this recent. */
export const RECORDED_ADVISORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Candidates the run pins; the resource is the highest-ranked one that has a pinned commit. */
export const RESOLVER_TOP_N = 3;

const COMMIT_SHA = /^[0-9a-f]{40}$/;

const TIER_PLATFORM: Readonly<Record<GapTier, string>> = {
  '8gb-mac': 'macOS or Linux, 8 GB tier',
  '16gb': 'macOS or Linux, 16 GB tier',
  server: 'Linux server tier',
};

export type GapResolutionStatus =
  /** A pinned GitHub candidate became the gap's resource. */
  | 'RESOLVED'
  /** No curated spec covers the gap: it needs a test from the owner and is never searched. */
  | 'NO_SPEC'
  /** A curated gap without an acceptance test: never searched. */
  | 'NEEDS_OWNER_TEST'
  /** The github-capability-search channel is not approved (or the network posture blocks it). */
  | 'CHANNEL_OFF'
  /** Channel approved, but neither the operator's explicit request nor the owner's standing permission. */
  | 'NOT_PERMITTED'
  /** The search (saved or new) ranked no candidate. */
  | 'NO_CANDIDATE'
  /** No ranked candidate could be pinned to a commit. */
  | 'NOT_PINNED'
  /** The search or a pin failed closed. */
  | 'SEARCH_FAILED';

export interface GapResolution {
  capabilityKey: string;
  specKey: string | null;
  status: GapResolutionStatus;
  why: string;
  searchSource: 'saved-run' | 'new-run' | null;
  candidate: CandidateRecord | null;
  resource: DiscoveredResource | null;
  provenance: GapResourceProvenance | null;
}

export type GapSearchAuthority = 'operator-request' | 'standing-permission';

export interface GapResourceResolution {
  /** Who allowed network steps in this scan, or null when none were allowed. */
  authority: GapSearchAuthority | null;
  /** Why network steps were or were not allowed. */
  networkWhy: string;
  resolutions: GapResolution[];
  /** Sync lookup for runCapabilityGapTrigger: the resolved resource, or null (→ the native default). */
  resourceFor: (gap: DetectedCapabilityGap) => DiscoveredResource | null;
  provenanceFor: (gap: DetectedCapabilityGap) => GapResourceProvenance | null;
}

/** Injectable steps (tests, and later a scheduler). Production uses the governed implementations. */
export interface GapResolverDeps {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  dataDir?: string;
  savedRunMaxAgeMs?: number;
  search?: typeof runGithubCapabilitySearch;
  pin?: typeof pinCandidateSha;
  checkAdvisories?: typeof checkRepositoryAdvisories;
  scorecard?: typeof fetchScorecard;
}

interface ResolverContext {
  tenantId: string;
  actorId: string;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  dataDir?: string;
  savedRunMaxAgeMs: number;
  network: { allowed: true; authority: GapSearchAuthority; why: string } | { allowed: false; status: 'CHANNEL_OFF' | 'NOT_PERMITTED'; why: string };
  search: typeof runGithubCapabilitySearch;
  pin: typeof pinCandidateSha;
  checkAdvisories: typeof checkRepositoryAdvisories;
  scorecard: typeof fetchScorecard;
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);
}

function isChannelBlock(error: unknown): boolean {
  return error instanceof GithubCapabilitySearchError && error.code === 'CHANNEL_BLOCKED';
}

function networkDecision(tenantId: string, operatorRequested: boolean, env: NodeJS.ProcessEnv): ResolverContext['network'] {
  if (!outboundChannelApproved(SEARCH_CHANNEL, env)) {
    return { allowed: false, status: 'CHANNEL_OFF', why: `The ${SEARCH_CHANNEL} channel is not approved (SOLOMON_APPROVED_OUTBOUND_CHANNELS), so nothing was searched on GitHub.` };
  }
  if (operatorRequested) return { allowed: true, authority: 'operator-request', why: 'The operator explicitly asked for this search.' };
  if (autonomousCapabilitySearchAllowed(tenantId, 'search')) {
    return { allowed: true, authority: 'standing-permission', why: 'The owner\'s standing permission covers the search step.' };
  }
  return { allowed: false, status: 'NOT_PERMITTED', why: 'Searching needs the operator\'s explicit request or the owner\'s standing permission; neither was given, so nothing was searched on GitHub.' };
}

function auditRows(tenantId: string, mutationType: string, entityId: string): Array<{ timestamp: string; payloadJson: string }> {
  return getGovernanceStorage().read('capabilityGapResolverAudit', (db) => db.prepare(`
    SELECT timestamp, payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType = ? AND entityType = ? AND entityId = ?
    ORDER BY sequence DESC LIMIT 25
  `).all(tenantId, mutationType, CAPABILITY_SEARCH_ENTITY, entityId) as Array<{ timestamp: string; payloadJson: string }>);
}

function parsePayload(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Pins the completed run recorded on the hash-chained audit trail (the run's own capabilitySearch.run row). */
function pinsFromRunAudit(tenantId: string, gapKey: string, runId: string): Record<string, string> {
  const pins: Record<string, string> = {};
  for (const row of auditRows(tenantId, CAPABILITY_SEARCH_AUDIT.run, gapKey)) {
    const payload = parsePayload(row.payloadJson);
    if (!payload || payload.runId !== runId || payload.outcome !== 'COMPLETED') continue;
    for (const entry of Array.isArray(payload.top) ? payload.top : []) {
      const { fullName, pinnedSha } = (entry ?? {}) as { fullName?: unknown; pinnedSha?: unknown };
      if (typeof fullName === 'string' && typeof pinnedSha === 'string' && COMMIT_SHA.test(pinnedSha)) pins[fullName] = pinnedSha;
    }
    break;
  }
  return pins;
}

const SEVERITIES = new Set<AdvisorySeverity>(['low', 'moderate', 'high', 'critical', 'unknown']);

function advisoryUrl(fullName: string, id: string, source: 'github' | 'osv'): string {
  if (source === 'osv' && /^[A-Za-z0-9._-]{1,80}$/.test(id) && !id.startsWith('UNCHECKED')) return `https://osv.dev/vulnerability/${id}`;
  if (/^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/.test(id)) return `https://github.com/${fullName}/security/advisories/${id}`;
  return `https://github.com/${fullName}/security/advisories`;
}

/**
 * The open advisories a recent check recorded for this exact commit, read back from its audit row — used
 * only when no network step is allowed. Null when no recent check exists (the caller then marks the feed
 * unchecked, which is treated as open).
 */
function recordedAdvisories(tenantId: string, fullName: string, pinnedSha: string, nowMs: number): CandidateAdvisory[] | null {
  for (const row of auditRows(tenantId, CAPABILITY_SEARCH_AUDIT.advisoryCheck, fullName)) {
    const payload = parsePayload(row.payloadJson);
    if (!payload || payload.kind !== 'advisories' || payload.pinnedSha !== pinnedSha.toLowerCase()) continue;
    const at = Date.parse(row.timestamp);
    if (!Number.isFinite(at) || nowMs - at > RECORDED_ADVISORY_MAX_AGE_MS) return null;
    const open = Array.isArray(payload.open) ? payload.open : [];
    return open.map((entry) => {
      const raw = (entry ?? {}) as { id?: unknown; severity?: unknown; source?: unknown };
      const id = typeof raw.id === 'string' ? raw.id.slice(0, 80) : 'UNKNOWN';
      const severity = SEVERITIES.has(raw.severity as AdvisorySeverity) ? raw.severity as AdvisorySeverity : 'unknown';
      const source: 'github' | 'osv' = raw.source === 'osv' ? 'osv' : 'github';
      return { id, severity, source, summary: `Open advisory ${id}, recorded by Solomon's advisory check at ${row.timestamp}.`, url: advisoryUrl(fullName, id, source) };
    });
  }
  return null;
}

function uncheckedAdvisory(fullName: string, why: string): CandidateAdvisory {
  return {
    id: UNCHECKED_GITHUB_ADVISORIES,
    severity: 'unknown',
    summary: `Advisories for this commit were not checked (${why}); treated as open until a check succeeds or the owner taps.`,
    url: `https://github.com/${fullName}/security/advisories`,
    source: 'github',
  };
}

/** Written from structured fields only — never the repository's own description. */
export function describeGapCandidate(spec: Pick<GapSpec, 'key'>, candidate: CandidateRecord): string {
  const advisories = candidate.openAdvisories.length;
  const pushed = /^\d{4}-\d{2}-\d{2}/.test(candidate.pushedAt) ? candidate.pushedAt.slice(0, 10) : 'unknown';
  return `${candidate.fullName} at commit ${candidate.pinnedSha.slice(0, 12)} for gap ${spec.key}: ${candidate.licenceClass} licence (${candidate.spdx ?? 'none stated'}), ${candidate.stars} stars, last push ${pushed}, ${advisories} open advisor${advisories === 1 ? 'y' : 'ies'}, search score ${candidate.score} of 100`;
}

/** The DiscoveredResource for a pinned candidate: Solomon-owned labels from the spec, structured fields from the candidate. */
export function gapCandidateResource(spec: GapSpec, candidate: CandidateRecord, now: Date): DiscoveredResource {
  if (!COMMIT_SHA.test(candidate.pinnedSha)) throw new Error('FAIL_CLOSED: a gap resource needs a candidate pinned to a 40-hex commit.');
  const months = monthsSincePush(candidate.pushedAt, now);
  return {
    id: `github:${candidate.fullName}@${candidate.pinnedSha}`,
    name: spec.capability,
    kind: 'tool',
    capabilities: [spec.capability],
    license: candidate.spdx,
    auth: 'none',
    hardware: { platform: TIER_PLATFORM[spec.tier] },
    description: describeGapCandidate(spec, candidate),
    acceptanceProof: spec.acceptanceTest.description,
    heavyweight: spec.tier !== '8gb-mac' || spec.memoryBudgetMb > 1024,
    activity: {
      pushedAt: candidate.pushedAt,
      archived: candidate.archived,
      // A missing push date is unknown, never "recent": inactive, months not stated.
      monthsSincePush: months ?? Number.NaN,
      inactive: candidate.inactive || months === null,
    },
    advisories: candidate.openAdvisories,
    scorecard: candidate.scorecard,
    pinnedSha: candidate.pinnedSha,
  };
}

type SpecOutcome = Omit<GapResolution, 'capabilityKey'>;

async function resolveSpec(spec: GapSpec, ctx: ResolverContext): Promise<SpecOutcome> {
  const base = { specKey: spec.key, candidate: null, resource: null, provenance: null };
  const now = ctx.now();
  let ranked: CandidateRecord[] | null = null;
  let searchSource: 'saved-run' | 'new-run' | null = null;
  let runId: string | null = null;
  let savedNote = '';

  // 1. The latest saved run, when fresh: re-ranked from its verified snapshots, pins from its audit row.
  try {
    const saved = latestSearchRun(spec.key, { dataDir: ctx.dataDir });
    const started = saved.length ? Date.parse(saved[0]!.runId) : Number.NaN;
    if (saved.length && Number.isFinite(started) && now.getTime() - started <= ctx.savedRunMaxAgeMs) {
      const savedRunId = saved[0]!.runId;
      const ranking = rankStoredSnapshots(spec, saved, { pins: pinsFromRunAudit(ctx.tenantId, spec.key, savedRunId) }, { dataDir: ctx.dataDir });
      ranked = ranking.ranked;
      searchSource = 'saved-run';
      runId = savedRunId;
    } else if (saved.length) {
      savedNote = ' The saved search run is older than the reuse window.';
    }
  } catch (error) {
    savedNote = ` The saved search run could not be reused: ${errorText(error)}`;
  }

  // 2. Otherwise a new run — only with an approved channel and the operator's request or standing permission.
  if (!ranked) {
    if (!ctx.network.allowed) return { ...base, status: ctx.network.status, why: `${ctx.network.why}${savedNote}`, searchSource: null };
    try {
      const run = await ctx.search(spec, { tenantId: ctx.tenantId, actorId: ctx.actorId, topN: RESOLVER_TOP_N, env: ctx.env, now: ctx.now, dataDir: ctx.dataDir });
      ranked = run.candidates;
      searchSource = 'new-run';
      runId = run.snapshots[0]?.runId ?? null;
    } catch (error) {
      return { ...base, status: isChannelBlock(error) ? 'CHANNEL_OFF' : 'SEARCH_FAILED', why: `The GitHub search failed closed: ${errorText(error)}`, searchSource: null };
    }
  }
  if (ranked.length === 0) {
    return { ...base, status: 'NO_CANDIDATE', why: `The ${searchSource === 'saved-run' ? 'saved' : 'new'} search ranked no candidate for this gap.`, searchSource };
  }

  // 3. The highest-ranked candidate with a pinned commit (pin now when allowed and none is pinned).
  let candidate = ranked.slice(0, RESOLVER_TOP_N).find((entry) => COMMIT_SHA.test(entry.pinnedSha)) ?? null;
  if (!candidate) {
    if (!ctx.network.allowed) {
      return { ...base, status: 'NOT_PINNED', why: `No ranked candidate has a recorded pinned commit, and pinning one needs the network. ${ctx.network.why}`, searchSource };
    }
    const failures: string[] = [];
    for (const entry of ranked.slice(0, RESOLVER_TOP_N)) {
      try {
        const pinned = await ctx.pin(entry, { tenantId: ctx.tenantId, env: ctx.env, now: ctx.now });
        if (COMMIT_SHA.test(pinned.pinnedSha)) { candidate = pinned; break; }
      } catch (error) {
        if (isChannelBlock(error)) return { ...base, status: 'CHANNEL_OFF', why: `Pinning failed closed: ${errorText(error)}`, searchSource };
        failures.push(`${entry.fullName}: ${errorText(error)}`);
      }
    }
    if (!candidate) return { ...base, status: 'NOT_PINNED', why: `No ranked candidate could be pinned to a commit (${failures.join('; ') || 'no pin returned'}).`, searchSource };
  }

  // 4. Advisories are binding: checked now when allowed, else a recent recorded check, else unchecked (= open).
  let advisories: CandidateAdvisory[];
  let advisoryMode: GapResourceProvenance['advisories'];
  if (ctx.network.allowed) {
    try {
      const check = await ctx.checkAdvisories(candidate.fullName, { tenantId: ctx.tenantId, actorId: ctx.actorId, gapKey: spec.key, pinnedSha: candidate.pinnedSha, env: ctx.env, now: ctx.now, dataDir: ctx.dataDir });
      advisories = check.open;
      advisoryMode = 'checked';
    } catch (error) {
      advisories = [uncheckedAdvisory(candidate.fullName, `the check failed: ${errorText(error)}`)];
      advisoryMode = 'unchecked';
    }
  } else {
    const recorded = recordedAdvisories(ctx.tenantId, candidate.fullName, candidate.pinnedSha, now.getTime());
    advisories = recorded ?? [uncheckedAdvisory(candidate.fullName, 'no recent recorded check and no network step allowed')];
    advisoryMode = recorded ? 'recorded' : 'unchecked';
  }

  // 5. Scorecard: optional, only on its own approved channel and only when network steps are allowed.
  let scorecard: CandidateScorecard | null = candidate.scorecard ?? null;
  if (ctx.network.allowed && outboundChannelApproved('openssf-scorecard', ctx.env)) {
    try {
      scorecard = (await ctx.scorecard(candidate.fullName, { tenantId: ctx.tenantId, actorId: ctx.actorId, gapKey: spec.key, env: ctx.env, now: ctx.now, dataDir: ctx.dataDir })).scorecard ?? scorecard;
    } catch (error) {
      logger.warn('capability-gap-specs', 'Scorecard read failed; continuing without it', { gapKey: spec.key, error: errorText(error) });
    }
  }

  const resolved: CandidateRecord = { ...candidate, openAdvisories: advisories, scorecard };
  const resource = gapCandidateResource(spec, resolved, now);
  const provenance: GapResourceProvenance = {
    specKey: spec.key,
    fullName: resolved.fullName,
    pinnedSha: resolved.pinnedSha,
    snapshotSha256: resolved.snapshotSha256,
    score: resolved.score,
    searchRunId: runId,
    searchSource: searchSource ?? 'new-run',
    advisories: advisoryMode,
  };
  const advisoryWhy = advisoryMode === 'checked' ? 'advisories checked now' : advisoryMode === 'recorded' ? 'advisories from a recent recorded check' : 'advisories unchecked (treated as open)';
  return {
    ...base,
    status: 'RESOLVED',
    why: `${resolved.fullName} at ${resolved.pinnedSha.slice(0, 12)} from the ${searchSource === 'saved-run' ? 'saved' : 'new'} search run; ${advisoryWhy}.`,
    searchSource,
    candidate: resolved,
    resource,
    provenance,
  };
}

/**
 * The async pre-phase of a gap scan. Resolves every detected gap (default: detectCapabilityGaps with the
 * same threshold the trigger will use) to a GitHub resource where it can, and says why where it cannot.
 * Never throws for one gap's failure: that gap keeps the native default and its resolution names the reason.
 */
export async function resolveGapResources(input: {
  tenantId: string;
  threshold?: number;
  /** True only when the operator explicitly asked for this search (e.g. a scan request with search: true). */
  operatorRequested?: boolean;
  actorId?: string;
  gaps?: DetectedCapabilityGap[];
  deps?: GapResolverDeps;
}): Promise<GapResourceResolution> {
  const tenantId = requireTenant(input?.tenantId);
  const deps = input.deps ?? {};
  const env = deps.env ?? process.env;
  const network = networkDecision(tenantId, input.operatorRequested === true, env);
  const ctx: ResolverContext = {
    tenantId,
    actorId: String(input.actorId ?? '').trim() || (network.allowed && network.authority === 'standing-permission' ? 'capability-search-standing-permission' : 'capability-gap-resolver'),
    env,
    now: deps.now ?? (() => new Date()),
    dataDir: deps.dataDir,
    savedRunMaxAgeMs: deps.savedRunMaxAgeMs ?? SAVED_RUN_MAX_AGE_MS,
    network,
    search: deps.search ?? runGithubCapabilitySearch,
    pin: deps.pin ?? pinCandidateSha,
    checkAdvisories: deps.checkAdvisories ?? checkRepositoryAdvisories,
    scorecard: deps.scorecard ?? fetchScorecard,
  };

  const gaps = input.gaps ?? detectCapabilityGaps({ tenantId, threshold: input.threshold });
  const bySpec = new Map<string, SpecOutcome>();
  const resolutions: GapResolution[] = [];
  for (const gap of gaps) {
    const curated = curatedFor(gap);
    if (!curated) {
      resolutions.push({ capabilityKey: gap.capabilityKey, specKey: null, status: 'NO_SPEC', why: 'No curated gap spec covers this capability; it needs a test from the owner and is never searched.', searchSource: null, candidate: null, resource: null, provenance: null });
      continue;
    }
    if (!isSearchable(curated)) {
      resolutions.push({ capabilityKey: gap.capabilityKey, specKey: curated.key, status: 'NEEDS_OWNER_TEST', why: (curated as CuratedGapBase & { needsOwnerTest: string }).needsOwnerTest, searchSource: null, candidate: null, resource: null, provenance: null });
      continue;
    }
    let outcome = bySpec.get(curated.key);
    if (!outcome) {
      outcome = await resolveSpec(toGapSpec(curated), ctx);
      bySpec.set(curated.key, outcome);
    }
    resolutions.push({ capabilityKey: gap.capabilityKey, ...outcome });
  }

  const byGap = new Map(resolutions.map((resolution) => [resolution.capabilityKey, resolution]));
  return {
    authority: network.allowed ? network.authority : null,
    networkWhy: network.why,
    resolutions,
    resourceFor: (gap) => byGap.get(gap.capabilityKey)?.resource ?? null,
    provenanceFor: (gap) => byGap.get(gap.capabilityKey)?.provenance ?? null,
  };
}
