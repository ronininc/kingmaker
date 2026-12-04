// ANSWER EVIDENCE — the AUTHORITATIVE, server-side construction of what an answer is grounded on.
//
// This used to live only in the browser (app/src/dashboard/answerEvidence.ts), which meant the
// evidence beside an answer was assembled by the surface that DISPLAYS it rather than by the
// runtime that KNOWS what actually happened. That is exactly backwards: the client cannot know
// whether the internet was really reached, and a voice turn has no browser at all, so spoken
// answers could carry no evidence whatsoever. Evidence is now emitted where the truth is.
//
// Doctrine (operator):
//   * EVERYTHING is a source — a deterministic local tool included. The system clock is not a
//     special disconnected widget; it is ONE `deterministic_tool` source (a fixed variable →
//     exactly one source spot).
//   * SUFFICIENCY IS ABOUT THE CONCLUSION, NEVER THE COUNT. A time answer with one deterministic
//     source is fully grounded; a decision answer with 40 web hits and no literature or studies is
//     only `partial`.
//   * Truthful states only. A local tool is LOCAL_PROVEN, a fetched source ONLINE_PROVEN, and
//     model-only inference is UNVERIFIED — never dressed up as a source that was checked.
//
// The deterministic check is DELEGATED to resolveDeterministicAnswer() rather than re-implemented,
// so "what counts as deterministic" has exactly one definition in the system. A second regex here
// would drift from the engine's and silently mislabel answers.

import { resolveDeterministicAnswer } from './deterministic-answers.js';
import { assessSourceForQuestion } from './domain-authority.js';
import type { OsirisWorldContext } from '../runtime/osiris-world-context.js';
import type { AnswerEvidence, ConfidenceReport, EvidenceProvenance, EvidenceSource, EvidenceSynthesis, EvidenceSynthesisClaim } from '../../../contracts/types.js';

export type { AnswerEvidence, ConfidenceReport, EvidenceProvenance, EvidenceSource };

/**
 * Build the corroboration/confidence report — the glanceable evidence box that replaced the
 * "Straight answer." flourish.
 *
 * The report's percentage is a TRUTHFULNESS rank, and the evidence layer's `sufficiency` — not the
 * model's bare self-estimate — is the authority on whether the CONCLUSION is supported. So the two are
 * reconciled here. `percent` arrives already ceiling-clamped by confidenceSupportedByEvidence (which
 * stops the model OVERclaiming); this applies the complementary FLOOR so groundedness is honoured in
 * BOTH directions:
 *   • grounded   → the evidence certified the conclusion; a pessimistic model number cannot drag it into
 *                  "guess" territory. (The deterministic clock read `grounded` yet self-rated 35% — that
 *                  must never surface as a "35% low-confidence guess".) Floored into the HIGH band.
 *   • partial    → real but incomplete support → held in MODERATE; never HIGH, never a guess.
 *   • ungrounded → model-only inference → capped at 35, a guess by construction.
 * Deterministic + fail-safe.
 */
export function buildConfidenceReport(_selfRatedPercent: number, evidence: AnswerEvidence, transcript: string): ConfidenceReport {
  // EVIDENCE-CALIBRATED CONFIDENCE. The number Solomon SPEAKS is a function of the evidence it actually
  // holds — not a flat floor, and not the model's self-rating (deliberately unused; it inflates). It
  // scales with the COUNT, DEPTH, and AUTHORITY of independent corroborating sources with diminishing
  // returns: one ordinary source is MODERATE and HIGH is EARNED by corroboration, but a field-authority
  // source (an SEC filing for a markets question, a .gov record, a standards body) corroborates HARDER
  // than a homepage or a forum. The old code floored any grounded answer with one source to 85% HIGH.
  const proven = evidence.sources.filter((s) => s.state === 'ONLINE_PROVEN' || s.state === 'LOCAL_PROVEN');
  const corroboratingSources = proven.length;
  // authorityWeight maps the source-quality rank (0..5) to ~0.4 (social) .. ~1.6 (OFFICIAL); an unranked
  // source is neutral at 1.0. A snippet-only read counts ~0.4 of a full page read.
  const authorityWeight = (rank?: number): number => (typeof rank === 'number' ? Math.max(0.4, Math.min(1.6, 0.4 + 0.24 * rank)) : 1);
  const depth = evidence.snippetOnly === true ? 0.4 : 1;
  const effective = proven.reduce((sum, s) => sum + authorityWeight(s.authority?.rank) * depth, 0);
  const saturating = (base: number, span: number, k: number): number => Math.round(base + span * (1 - Math.exp(-k * effective)));
  let clamped: number;
  if (evidence.sufficiency === 'grounded') {
    // ~50 (grounded, no proven source) → ~68 (1 deep) → ~78 (2) → ~89 (5+). One source cannot reach HIGH.
    clamped = saturating(50, 42, 0.55);
  } else if (evidence.sufficiency === 'partial') {
    clamped = saturating(38, 24, 0.6); // 38..~62 — partial support never reaches HIGH
  } else {
    clamped = 20; // ungrounded — nothing stands behind it → LOW
  }
  // NO PROVEN SOURCE = 0%. An answer nothing stands behind scored 20% (ungrounded) or ~50% (a "grounded"
  // label with zero proven sources); the operator's rule is zero, followed by a diagnosis and fix
  // (grounding-diagnosis.ts), never a passing-looking number.
  if (corroboratingSources === 0) clamped = 0;
  clamped = Math.max(0, Math.min(evidence.snippetOnly ? 60 : 100, clamped));
  const band: ConfidenceReport['band'] = clamped >= 70 ? 'HIGH' : clamped >= 40 ? 'MODERATE' : 'LOW';
  // A guess is an answer with NO grounded support: ungrounded, or a non-grounded answer that even after
  // the floor still lands low. A GROUNDED conclusion is never a guess, whatever the model self-rated.
  const isGuess = evidence.sufficiency === 'ungrounded' || (evidence.sufficiency !== 'grounded' && clamped < 40);
  // BIAS/DIVERSITY BASIS — the plain "why this number" the operator asked for, measured as independent
  // VIEWPOINT spread (never a political label): how many independent OWNERS corroborate, across how many
  // source TYPES, and a CONCENTRATION flag when several sources share one owner (= one viewpoint).
  const owners = new Set(proven.map((s) => registrableDomainOf(s.url)).filter(Boolean));
  const typeLabel = (c?: string): string =>
    c === 'OFFICIAL' ? 'official records' : c === 'REFERENCE' ? 'reference' : c === 'PUBLICATION' ? 'news'
    : c === 'USER_FORUM' ? 'community' : c === 'SEO_LISTICLE' ? 'listicles' : c === 'VENDOR' ? 'vendor pages' : 'other';
  const types = new Set(proven.map((s) => typeLabel(s.authority?.class)));
  const basis =
    corroboratingSources === 0 ? 'no proven source stands behind this yet'
    : corroboratingSources === 1 ? 'a single source, not independently corroborated'
    : owners.size <= 1 ? `${corroboratingSources} sources but one owner — treat as one viewpoint`
    : types.size >= 2 ? `${owners.size} source domains across ${[...types].slice(0, 3).join(', ')} — diversity alone does not establish agreement or low bias`
    : `${owners.size} independent sources of the same type`;
  return {
    percent: clamped,
    corroboratingSources,
    sufficiency: evidence.sufficiency,
    band,
    isGuess,
    suggestions: isGuess ? refineQuestionSuggestions(transcript) : [],
    basis: evidence.snippetOnly ? `Headline or summary evidence only; article details not verified. ${basis}` : basis,
  };
}

/** A terse SPOKEN confidence phrase — Solomon reports the confidence score out loud, not only in the box.
 *  A guess keeps its refine-the-question nudge; a grounded answer names the number + band succinctly. Returns
 *  '' when there is nothing to voice (no report). See tss-reasoning-as-inspectable-source. */
export function spokenConfidencePhrase(report: ConfidenceReport | null | undefined): string {
  if (!report) return '';
  if (report.percent === 0 && report.diagnosis) {
    return `No proven source stands behind that: ${report.diagnosis.cause}. Fix: ${report.diagnosis.fix}`;
  }
  const bandWord = report.band === 'HIGH' ? 'high' : report.band === 'MODERATE' ? 'moderate' : 'low';
  if (report.isGuess) {
    return `That is a ${report.percent}% low-confidence guess; ask a more specific version and I can corroborate it.`;
  }
  const basisPhrase = report.basis
    ? ` — ${report.basis}`
    : report.corroboratingSources > 0
      ? ` across ${report.corroboratingSources} corroborating source${report.corroboratingSources === 1 ? '' : 's'}`
      : '';
  return `I'm ${report.percent}% confident, ${bandWord}${basisPhrase}.`;
}

// Deterministic "better version of the question" hints, shaped by what the query is missing (a
// specific subject, a timeframe). Shown only on a low-confidence answer to guide the operator toward a
// question Solomon can corroborate. A fast, honest first pass; an intent-model refinement is a follow-up.
function refineQuestionSuggestions(transcript: string): string[] {
  const q = String(transcript || '').trim();
  if (!q) return [];
  const topicWords = q.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4);
  const topic = topicWords.slice(0, 4).join(' ') || 'the subject';
  const hasTimeframe = /\b(today|yesterday|this week|last week|this month|this year|in \d{4}|on \w+ \d|recent|latest|current)\b/i.test(q);
  const out = [`Name a specific subject: e.g. "What are the confirmed facts about ${topic}?"`];
  if (!hasTimeframe) out.push(`Add a timeframe so I can pull current, corroborated sources — e.g. "${q} — as of this week?"`);
  out.push('Ask one thing at a time, so each part can be verified on its own.');
  return out.slice(0, 3);
}

export interface RetrievalSourceLike {
  title?: string;
  url?: string;
  domain?: string;
  publisher?: string;
  relevantPassage?: string;
  extractedRelevantPassage?: string;
  extractedTextSample?: string;
  sourceExtract?: string;
  /** Corpus/pane passage text (inquiry-engine) and fetched web content. Both carry the passage to show. */
  extract?: string;
  content?: string;
  /** Explicit origin from a producer; when absent it is inferred from the ref (corpus:/path ⇒ local). */
  origin?: 'local' | 'online';
  previewUrl?: string;
  screenshotUrl?: string;
  proofId?: string;
}

export interface UploadedSourceLike {
  id?: string;
  filename?: string;
  summary?: string;
  status?: string;
  extractionStatus?: string;
  extractedFields?: Array<{ field?: string; value?: string | number }>;
}

/**
 * Structural view of a GroundedResponsePacket EvidenceNode. Declared structurally rather than
 * imported so this module stays decoupled from the runtime orchestrator — the packet already
 * carries the real `source` nodes the hologram renders, and those ARE evidence. Projecting them
 * here means the answer board and the evidence graph never disagree about what backed an answer.
 */
export interface PacketEvidenceNodeLike {
  kind?: string;
  label?: string;
  accessibleText?: string;
  sourceRef?: string;
}

export interface BuildAnswerEvidenceInput {
  /** Live reads from the operator's OWN connected systems (e.g. the Ronin CRM over MCP) that this answer was
   *  built from. Proven: the read happened this turn over an authenticated channel — it is the record itself. */
  connectorReads?: Array<{ label: string; value: string; detail?: string }> | null;
  query: string;
  /** Sources the reasoning turn actually fetched, if any. */
  retrievalSources?: RetrievalSourceLike[] | null;
  /** Signed clean derivatives that this reasoning turn actually used. */
  uploadedSources?: UploadedSourceLike[] | null;
  /** `source`-kind nodes lifted from the packet's renderPlan. */
  packetNodes?: PacketEvidenceNodeLike[] | null;
  /** Truthful connectivity from the turn's truthState — NOT an assumption. */
  internetUsed?: boolean;
  /** TRUE when the retrieval was SUMMARIES ONLY (snippet fallback — no page body was read). The
   *  sources are still real and attributed, but this is a SHALLOW read: it must not be presented as
   *  the full deep-read grounding a page fetch earns, so the confidence floor is held lower. */
  snippetOnly?: boolean;
  /** The composed answer, used only to describe model-only reasoning truthfully. */
  answerText?: string | null;
  /** Solomon's OWN reasoning for this turn (the decision-reasoner's reasonedAnalysis). When present it is
   *  surfaced as a first-class INSPECTABLE evidence source — selectable/enlargeable like any other box —
   *  but always UNVERIFIED: it is Solomon's inference, advisory and never certified, so it never grounds a
   *  conclusion or anchors the lead. See tss-reasoning-as-inspectable-source. */
  reasonedAnalysis?: string | null;
  /** A timeout/unavailable receipt describes pipeline state, not evidence. */
  operationalFailure?: boolean;
  /** Supply the deterministic source DIRECTLY instead of letting resolveDeterministicAnswer run. Set when a
   *  newer local lane (the calculator) settled the turn: it both avoids the legacy evaluator's disagreeing
   *  value ("4" for "-2^2") AND gives the calculation its own LOCAL_PROVEN proof, so the turn is grounded at
   *  100% rather than left sourceless (which would add a "Model reasoning" entry and cap confidence at 35%). */
  deterministicOverride?: { label: string; value: string; detail: string } | null;
  /** Live OSIRIS world context normalized from a research read. When present, its geo-anchored
   *  observations are added to the evidence spread as additional sources — UNVERIFIED unless the same
   *  URL was already proven this turn. Absent → the evidence is byte-identical to today. */
  worldContext?: OsirisWorldContext;
  now?: Date;
}

// Internal runtime bookkeeping that the packet models as a `source` node — the echo of the
// operator's own input, trace handles, session ids. These are real graph nodes but they are NOT
// evidence: citing "runtime:conv_xyz:input" back to the operator as a source for the answer is
// noise at best and misleading at worst, since it dresses up the question as support for itself.
const INTERNAL_REF = /^(?:runtime|trace|session|conv|mission|packet|local-tool|local-proof):/i;

/**
 * Lift the `source` nodes out of a packet's renderPlan, in commit order, discarding internal
 * runtime handles. Only things that could actually back a claim survive.
 */
export function packetSourceNodes(
  packet: { renderPlan?: Array<{ nodes?: PacketEvidenceNodeLike[] }> } | null | undefined,
): PacketEvidenceNodeLike[] {
  const commits = packet?.renderPlan;
  if (!Array.isArray(commits)) return [];
  const out: PacketEvidenceNodeLike[] = [];
  for (const commit of commits) {
    for (const node of commit?.nodes ?? []) {
      if (node?.kind !== 'source') continue;
      const ref = String(node.sourceRef || '').trim();
      const label = String(node.label || '').trim();
      if (INTERNAL_REF.test(ref) || INTERNAL_REF.test(label)) continue;
      out.push(node);
    }
  }
  return out;
}

// Questions whose conclusion depends on synthesis ACROSS evidence types, not a lone fact lookup.
const COMPLEX_QUERY =
  /\b(code|coding|build|implement|develop|design|architect|debug|refactor|should\s+i|compare|evaluat|analy[sz]e|assess|strateg|research|invest|migrat|which\s+.*\b(better|best)\b|pros\s+and\s+cons|trade-?offs?|recommend|decide|diagnos)\b/i;

/** Classify a source's PROVENANCE from its domain/url so the evidence spread is legible. */
export function classifyProvenance(domainOrUrl: string): EvidenceProvenance {
  const d = String(domainOrUrl || '').toLowerCase();
  if (/arxiv|scholar\.google|semanticscholar|jstor|ssrn|researchgate|acm\.org|ieee|springer|sciencedirect|doi\.org|nature\.com|plos|biorxiv/.test(d)) return 'literature';
  if (/pubmed|ncbi|nih\.gov|who\.int|cdc\.gov|census|clinicaltrials|\.gov\b|worldbank|oecd/.test(d)) return 'study';
  if (/reuters|apnews|bloomberg|nytimes|wsj|bbc|theguardian|cnn|npr|axios|politico|ft\.com|cnbc|techcrunch|\bnews\b/.test(d)) return 'news';
  return 'web';
}

function hostLabel(domainOrUrl: string): string {
  const s = String(domainOrUrl || '');
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.replace(/^www\./, '');
  } catch {
    return s.replace(/^www\./, '') || 'source';
  }
}

function isNonAuthoritativeReferenceIndex(domainOrUrl: string): boolean {
  try {
    const value = String(domainOrUrl || '');
    const host = new URL(value.includes('://') ? value : `https://${value}`).hostname.replace(/^www\./i, '').toLowerCase();
    return host === 'wikipedia.org' || host.endsWith('.wikipedia.org');
  } catch {
    return false;
  }
}

function sourceExcerpt(source: RetrievalSourceLike): string {
  return String(
    source.relevantPassage
      || source.extractedRelevantPassage
      || source.sourceExtract
      || source.extractedTextSample
      || source.extract
      || source.content
      || '',
  ).replace(/\s+/g, ' ').trim().slice(0, 480);
}

/** A source that came from the on-disk knowledge library (corpus:… id or a file path), not a fetched URL. */
function isLocalCorpusSource(source: RetrievalSourceLike, excerpt: string): boolean {
  if (source.origin === 'local') return true;
  if (source.origin === 'online') return false;
  const ref = String(source.url || source.domain || '').trim();
  return Boolean(excerpt) && (/^corpus:/i.test(ref) || ref.startsWith('/'));
}

/**
 * Build the unified evidence an answer stands on.
 *
 * Never invents a source. When nothing was reached, it emits ONE truthful `reasoning` source marked
 * UNVERIFIED and reports `ungrounded` — an empty board would read as "no claim made", whereas the
 * honest statement is "a claim was made with nothing behind it".
 */
/**
 * WHY a source earned its place in the evidence. Deterministic and derived only
 * from provenance + proven state — never a model claim, so the operator can ask
 * "why is this source here?" and get an answer that is auditable.
 */
export function acceptanceReason(provenance: EvidenceProvenance, state: EvidenceSource['state'], detail?: string): string {
  if (provenance === 'deterministic_tool') {
    return 'Accepted: answered by a deterministic local tool, so the value is computed rather than claimed.';
  }
  if (provenance === 'uploaded_file') {
    return 'Accepted: a signed clean derivative of a file you supplied, scanned and catalogued locally.';
  }
  if (provenance === 'corpus') {
    return 'Accepted: a passage from your local knowledge library — known bytes, known origin, verified by provenance and read offline.';
  }
  if (provenance === 'connector') {
    return 'Accepted: a live, authenticated read from a system you connected — your own records, read this turn, not a claim about them.';
  }
  if (state === 'UNVERIFIED') {
    return 'NOT yet accepted as proof: reached but not verified this turn, so it cannot carry the answer on its own.';
  }
  const host = String(detail || '').trim();
  const where = host ? ` (${host.replace(/^https?:\/\//i, '').split('/')[0]})` : '';
  if (provenance === 'study') return `Accepted: research or institutional source${where}, fetched this turn. Peer review is not established by its domain.`;
  if (provenance === 'literature') return `Accepted: reference literature${where} — an editorially maintained work, fetched this turn.`;
  if (provenance === 'news') return `Accepted: news reporting${where} — fetched this turn; corroborate before acting on it alone.`;
  if (provenance === 'reasoning') return 'Accepted as REASONING only: no external source backs this line — it is Solomon\u2019s own inference, not proof.';
  return `Accepted: retrieved source evidence${where}. A page capture is a separate check.`;
}

// ── LEAD RENDER + CROSS-VIEWPOINT SYNTHESIS HELPERS ────────────────────────────────────────────
// Registrable domain (last two labels) — the unit of INDEPENDENCE for corroboration: two pages on
// one site are one voice; two different sites are two.
function registrableDomainOf(url?: string): string {
  try {
    const host = new URL(String(url ?? '')).hostname.toLowerCase();
    const parts = host.split('.');
    return parts.length >= 2 ? parts.slice(-2).join('.') : host;
  } catch { return ''; }
}

// The prudent SPAN within an excerpt — the sentence that carries the query-relevant point, so the box
// highlights the load-bearing portion (and a live iframe can Scroll-To-Text straight to it) rather
// than the whole passage. Falls back to the whole excerpt when it is short or nothing scores.
function prudentSpan(excerpt: string, query: string): { start: number; end: number } {
  const terms = String(query).toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  if (terms.length === 0 || excerpt.length <= 160) return { start: 0, end: excerpt.length };
  let best = { start: 0, end: excerpt.length, score: -1 };
  const re = /[^.!?]+[.!?]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(excerpt)) !== null) {
    const lower = m[0].toLowerCase();
    const score = terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
    if (score > best.score) best = { start: m.index, end: m.index + m[0].length, score };
  }
  return best.score > 0 ? { start: best.start, end: best.end } : { start: 0, end: excerpt.length };
}

// The visible proof of HOW the conclusion was reached: which sources AGREE (corroboration across
// INDEPENDENT domains) and which DIVERGE (contradiction). Corroboration is measured exactly; a
// contradiction is flagged ONLY on a real opposing signal, never fabricated. Where the anchor/official
// source diverges from the pattern, that divergence is surfaced, not hidden — the pattern decides.
export function buildEvidenceSynthesis(sources: EvidenceSource[], query: string, answerText?: string): EvidenceSynthesis | undefined {
  const proven = sources.filter((s) => (s.state === 'ONLINE_PROVEN' || s.state === 'LOCAL_PROVEN') && (s.excerpt || s.value));
  if (proven.length === 0) return undefined;
  const claimText = String(answerText || query).split(/[.!?]/)[0].trim().slice(0, 200);
  const claimTerms = claimText.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  const threshold = Math.max(1, Math.ceil(claimTerms.length * 0.25));
  const supports = (s: EvidenceSource): boolean => {
    const ex = String(s.excerpt || s.value || '').toLowerCase();
    return claimTerms.filter((t) => ex.includes(t)).length >= threshold;
  };
  // Strong, unambiguous contradiction signals only — weak connectives (however/but) over-trigger.
  const CONTRA = /\b(?:denied|disputed?|refut\w*|debunk\w*|unfounded|incorrect|contradict\w*|no evidence|not true|false claim|misleading)\b/i;
  // A source that repeats the claim's terms while REFUTING it (a contradiction signal) supports nothing —
  // it must NOT count toward corroboration even though it is real evidence on the board. Excluding it from
  // `agreeing` keeps it out of agreeingDomains (so a refuting domain can't inflate "N domains corroborate")
  // and prevents the same source being listed as BOTH agreement and contradiction.
  const contradicts = (s: EvidenceSource): boolean => CONTRA.test(String(s.excerpt || s.value || ''));
  const agreeing = proven.filter((s) => supports(s) && !contradicts(s));
  // CORROBORATION IS MEASURED ON AGREEING SOURCES ONLY. `independentDomains` is the count of distinct
  // registrable domains that actually SUPPORT the claim — not every proven source. A proven source
  // that was fetched but does not support the claim is real evidence on the board, yet it corroborates
  // nothing; counting its domain would inflate "N independent domains corroborate" with sources that
  // don't. Independence is still per registrable domain, so two agreeing pages on one site count once.
  const agreeingDomains = new Set(agreeing.map((s) => registrableDomainOf(s.url)).filter(Boolean));
  const diverging = proven.filter((s) => supports(s) && contradicts(s));
  const official = proven.find((s) => s.isLead || s.authority?.class === 'OFFICIAL');
  const claim: EvidenceSynthesisClaim = {
    statement: claimText || 'the answer',
    agreement: agreeing.map((s) => s.label),
    contradiction: diverging.map((s) => s.label),
    ...(official ? { officialPosition: String(official.excerpt || official.value || '').slice(0, 200) } : {}),
    ...(official && diverging.length > 0
      ? { divergence: `${diverging.length} source(s) diverge from the official account — shown, not hidden, so the pattern decides, not the anchor.` }
      : {}),
  };
  return {
    claims: [claim],
    independentDomains: agreeingDomains.size,
    contradictionsFound: diverging.length,
    note: `${agreeingDomains.size} independent domain(s) corroborate; ${diverging.length} divergence(s) flagged. Truth is this cross-referenced pattern, not any single source.`,
  };
}

export function buildAnswerEvidence(input: BuildAnswerEvidenceInput): AnswerEvidence {
  const query = String(input.query || '');
  const now = input.now ?? new Date();
  const sources: EvidenceSource[] = [];

  // 1. Deterministic local tool → exactly one source. A caller that already settled the turn with a newer
  //    local evaluator (the calculator) supplies the source directly via deterministicOverride — both to
  //    avoid the legacy matcher's disagreeing value AND to give the calculation its own LOCAL_PROVEN proof.
  //    Otherwise it is delegated to resolveDeterministicAnswer, never re-detected here.
  const deterministic = input.deterministicOverride
    ? { kind: 'calculated', sourceLabel: input.deterministicOverride.label, reading: input.deterministicOverride.value, detail: input.deterministicOverride.detail }
    : resolveDeterministicAnswer(query, now);
  if (deterministic) {
    sources.push({
      provenance: 'deterministic_tool',
      label: deterministic.sourceLabel,
      value: deterministic.reading,
      detail: deterministic.detail,
      state: 'LOCAL_PROVEN',
      acceptedBecause: acceptanceReason('deterministic_tool', 'LOCAL_PROVEN', deterministic.detail),
    });
  }

  // 1b. Live reads from the operator's own connected systems (CRM records, engine snapshots).
  for (const read of input.connectorReads ?? []) {
    const label = String(read?.label || '').trim();
    if (!label) continue;
    const detail = String(read?.detail || 'Live read over an authenticated connector').trim();
    sources.push({
      provenance: 'connector',
      label,
      value: String(read?.value || '').slice(0, 240),
      detail,
      state: 'ONLINE_PROVEN',
      acceptedBecause: acceptanceReason('connector', 'ONLINE_PROVEN', detail),
    });
  }

  // 2. Signed clean uploaded derivatives the turn actually used. They are
  //    locally proven sources, not web claims and not model reasoning.
  for (const source of input.uploadedSources ?? []) {
    const filename = String(source?.filename || '').trim();
    if (!filename) continue;
    const extractionState = String(source?.extractionStatus || source?.status || 'CATALOGED').trim();
    const fields = (source?.extractedFields ?? [])
      .map((field) => `${String(field?.field || '').trim()}=${String(field?.value ?? '').trim()}`)
      .filter((field) => field !== '=')
      .slice(0, 12);
    sources.push({
      provenance: 'uploaded_file',
      label: 'Uploaded source',
      value: filename,
      detail: [`Signed clean derivative`, extractionState, String(source?.summary || '').trim(), fields.join('; ')].filter(Boolean).join(' · ').slice(0, 480),
      state: 'LOCAL_PROVEN',
      acceptedBecause: acceptanceReason('uploaded_file', 'LOCAL_PROVEN', filename),
    });
  }

  // 3. Online sources the turn actually fetched, each classified by provenance.
  // Authority LEAD — presentation, not truth, and RELATIVE TO THE QUESTION'S FIELD. The primary
  // authority for THIS question (a regulator for an aviation crash, the official docs for a coding
  // question, the field's flagship institutions for film) floats to source[0] to anchor the center
  // box, stable within a rank so the retrieval's own order still carries. Truth is decided by the
  // cross-source synthesis downstream — a hostname earns the LEAD in its field, never the verdict.
  const attached = (Array.isArray(input.retrievalSources) ? input.retrievalSources : [])
    .map((s, index) => ({ s, index, rank: assessSourceForQuestion({ url: String(s?.url || s?.domain || '') }, query).rank }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.s);
  for (const s of attached.slice(0, 12)) {
    const dom = String(s?.domain || s?.url || '');
    const title = String(s?.title || s?.url || '').trim();
    if (!title) continue;
    const url = String(s?.url || '').trim();
    const excerpt = sourceExcerpt(s);
    const publisher = String(s?.publisher || '').trim();
    const assessed = assessSourceForQuestion({ url: url || String(dom || '') }, query);
    // A reference index (e.g. Wikipedia) is normally skipped in favour of a primary
    // source. But when the turn ACTUALLY fetched it and extracted a passage, dropping it
    // outright leaves an encyclopedic answer (Oregon, a definition, a "who is X") with
    // EMPTY evidence boxes — while the narration still claims the sources are on screen.
    // Keep it as an inspectable source whenever it carries a real passage; only skip a
    // bare index hit that has nothing to inspect. Provenance/sufficiency downstream still
    // treats it as a single reference source, not corroborated top-authority.
    if ((isNonAuthoritativeReferenceIndex(dom) || isNonAuthoritativeReferenceIndex(url)) && !excerpt) continue;
    // A source from the on-disk knowledge library is LOCAL_PROVEN — corpus-first already verified it by
    // provenance (known bytes, known origin). It has a passage but no fetchable URL, so it anchors the
    // center box as a LOCAL live render (the passage in context), not an iframe. Reaching the internet is
    // not required for it, so it must NOT be forced to UNVERIFIED like an unfetched online claim.
    const local = isLocalCorpusSource(s, excerpt);
    const state = local ? 'LOCAL_PROVEN' : (input.internetUsed === true ? 'ONLINE_PROVEN' : 'UNVERIFIED');
    // A snippet-only online source is a search-result SUMMARY, not a page-body read — its acceptance
    // reason says so, so the provenance on the card is honest about the shallower read.
    const snippetShallow = input.snippetOnly === true && state === 'ONLINE_PROVEN';
    const baseReason = acceptanceReason(local ? 'corpus' : classifyProvenance(dom), state, url || String(dom || ''));
    sources.push({
      provenance: local ? 'corpus' : classifyProvenance(dom),
      label: title,
      value: excerpt || publisher || (dom ? hostLabel(dom) : local ? 'Knowledge library' : 'Verified source'),
      detail: url || String(dom || ''),
      url: /^https?:\/\//i.test(url) ? url : undefined,
      excerpt: excerpt || undefined,
      previewUrl: String(s?.previewUrl || s?.screenshotUrl || '').trim() || undefined,
      proofId: String(s?.proofId || '').trim() || undefined,
      state,
      acceptedBecause: snippetShallow
        ? `${baseReason} Search-result summary only — the full page body was not read, so this is a shallow read.`
        : baseReason,
      authority: { class: assessed.sourceClass, domain: assessed.domain, rank: assessed.rank },
    });
  }

  // 4. `source` nodes the governed packet already committed. These are the same nodes the
  //    evidence hologram renders, so the board and the graph cite identical backing. A node is
  //    ONLINE_PROVEN only when the turn truthfully reached the internet AND the node names a URL —
  //    otherwise it is an asserted source we did not verify, and it says so.
  for (const node of input.packetNodes ?? []) {
    const label = String(node?.label || '').trim();
    const ref = String(node?.sourceRef || '').trim();
    if (!label && !ref) continue;
    const isUrl = /^https?:\/\//i.test(ref) || /\.[a-z]{2,}(\/|$)/i.test(ref);
    const verified = input.internetUsed === true && isUrl && !isNonAuthoritativeReferenceIndex(ref);
    // A local lane's own record comes back as a packet node whose ref is that record's proof id
    // ("connector:github", "failure:turn:…"); it is the same source, not an extra advisory one.
    const already = sources.some((s) => s.detail === ref && ref) || sources.some((s) => s.value === label && label)
      || sources.some((s) => Boolean(ref) && s.proofId === ref);
    if (already) continue;
    sources.push({
      provenance: isUrl ? classifyProvenance(ref) : 'reasoning',
      label: ref && isUrl ? hostLabel(ref) : label || 'source',
      value: String(node?.accessibleText || label || ref).slice(0, 240),
      detail: ref || undefined,
      url: /^https?:\/\//i.test(ref) ? ref : undefined,
      state: verified ? 'ONLINE_PROVEN' : 'UNVERIFIED',
    });
  }

  // 4b. OSIRIS world context — geo-anchored live observations that grounded the turn's WORLD picture.
  // Additive: only when the caller threaded a normalized world context (osiris-world-context.ts). Each is
  // a real, inspectable source, but UNVERIFIED by default — an OSIRIS read is a read-only observation, not
  // an independently corroborated conclusion. If the SAME url is already a proven source this turn it is
  // left untouched (never duplicated), which is the "unless already proven" rule. Because these are
  // UNVERIFIED, the proven-only sufficiency below is unmoved — the spread widens without inflating grounding.
  for (const obs of input.worldContext?.observations ?? []) {
    const ref = String(obs.sourceUrl || obs.liveUrl || obs.previewUrl || '').trim();
    const label = String(obs.label || '').trim() || (ref ? hostLabel(ref) : 'OSIRIS observation');
    const duplicate = sources.some((s) => (ref && (s.url === ref || s.detail === ref)) || (!ref && s.value === label));
    if (duplicate) continue;
    const place = String(obs.place || '').trim();
    const coord = obs.lat !== null && obs.lng !== null ? `${obs.lat}, ${obs.lng}` : '';
    const detail = [place, coord, ref].filter(Boolean).join(' · ');
    sources.push({
      provenance: ref ? classifyProvenance(ref) : 'web',
      label,
      value: [place || label, coord].filter(Boolean).join(' — ').slice(0, 240),
      detail: detail || undefined,
      url: /^https?:\/\//i.test(ref) ? ref : undefined,
      previewUrl: String(obs.previewUrl || '').trim() || undefined,
      state: 'UNVERIFIED',
      acceptedBecause: `Reached: a read-only OSIRIS live world observation${place ? ` at ${place}` : ''} — a geo-anchored source, not independently verified this turn.`,
    });
  }

  // Solomon's OWN reasoning is one more INSPECTABLE source, alongside grounded evidence — not a separate
  // free-text field and not only a no-external fallback. Added here (before the branches) so EVERY return
  // path carries it. Always UNVERIFIED: it is advisory inference, so `proven`/`renderable` below exclude it
  // (it never grounds a conclusion or anchors the lead), yet the operator can select/enlarge/interrogate it
  // like any web page or document. Only added when reasoning text is present and not already represented.
  const reasoned = String(input.reasonedAnalysis ?? '').trim();
  // Dedupe by CONTENT, not by the broad 'reasoning' provenance. A non-URL packet receipt
  // (repair:proposal:*, the local-tool:* fallback) is also classified 'reasoning' above, but it is an
  // opaque pointer — NOT the model's narration. Rejecting the threaded reasonedAnalysis whenever ANY such
  // receipt is present left the reasoning exhibit with only an opaque receipt and no narration to inspect.
  // Only skip when THIS reasoning text is already represented as a source.
  const reasonedAlreadyPresent = sources.some(
    (s) => s.provenance === 'reasoning' && ((s.excerpt ?? '').trim() === reasoned || (s.value ?? '').trim() === reasoned),
  );
  if (reasoned && !input.operationalFailure && !reasonedAlreadyPresent) {
    sources.push({
      provenance: 'reasoning',
      label: "Solomon's reasoning",
      value: reasoned.length > 200 ? `${reasoned.slice(0, 197)}…` : reasoned,
      detail: "Solomon's own inference for this turn — advisory, never certified. Inspect it like any source; it does not ground the conclusion.",
      excerpt: reasoned,
      state: 'UNVERIFIED',
    });
  }

  // 5. Deterministic answers are settled — one exact reading fully closes a fixed variable.
  if (deterministic) {
    return {
      sources,
      sufficiency: 'grounded',
      rationale: `A ${deterministic.kind} value is a fixed variable — one deterministic local source settles it exactly.`,
    };
  }

  // SUFFICIENCY IS JUDGED ON PROVEN SOURCES ONLY. An UNVERIFIED entry is still shown — the operator
  // should see what the model leaned on — but it cannot ground a conclusion, because "the model
  // asserted a source" is not the same as "a source was checked". Counting unverified nodes toward
  // groundedness is precisely the fake-readiness this whole surface exists to prevent.
  const proven = sources.filter((s) => s.state === 'LOCAL_PROVEN' || s.state === 'ONLINE_PROVEN');

  // 6. Nothing proven ⇒ say so plainly.
  if (proven.length === 0) {
    if (sources.length === 0 && !input.operationalFailure) {
      const answer = String(input.answerText || '').trim();
      sources.push({
        provenance: 'reasoning',
        label: 'Model reasoning',
        value: answer ? answer.slice(0, 160) : 'Composed from the model without external grounding',
        detail: input.internetUsed === true
          ? 'The internet was reached for this turn but returned no usable source.'
          : 'No external source was reached for this turn.',
        state: 'UNVERIFIED',
      });
    }
    return {
      sources,
      sufficiency: 'ungrounded',
      rationale: sources.length > 1
        ? `${sources.length} asserted sources, none verified — this answer is model-only reasoning, not grounded evidence.`
        : 'No verified source backs this answer — it is model-only reasoning, not grounded evidence.',
    };
  }

  // ── ANCHOR THE LEAD + ATTACH THE VISIBLE SYNTHESIS ──────────────────────────────────────────
  // Prove-before-speak: the most-authoritative source for THIS field anchors the center box (isLead +
  // live render + highlighted span) so the operator SEES the proof without clicking, and the
  // cross-viewpoint synthesis shows HOW the conclusion was reached. Mutates the shared `sources`
  // reference (so every grounded return carries the anchor) and exposes leadSourceUrl/synthesis below.
  // Renderable = a proven source the center box can show live: an ONLINE source with a fetchable URL
  // (iframed), OR a LOCAL corpus source with a passage (rendered in place — the passage in context, no
  // iframe). The most-authoritative renderable anchors the box.
  const renderable = sources.filter((s) => (s.state === 'ONLINE_PROVEN' || s.state === 'LOCAL_PROVEN') && (Boolean(s.url) || Boolean(s.excerpt)));
  let leadSourceUrl: string | undefined;
  if (renderable.length > 0) {
    const lead = renderable[0];
    lead.isLead = true;
    if (lead.excerpt) lead.highlightSpan = prudentSpan(lead.excerpt, query);
    if (lead.url && /^https?:\/\//i.test(lead.url)) {
      lead.renderMode = 'live';        // fetchable web page → iframe with #:~:text= highlight
      leadSourceUrl = lead.url;
    } else {
      lead.renderMode = 'live-local';  // knowledge-library passage → render excerpt + highlightSpan in the box
    }
  }
  const synthesis = buildEvidenceSynthesis(sources, query, input.answerText ?? undefined);
  // Summaries-only grounding is tiered below a full deep read by the confidence report — but only
  // when the grounding actually rests on an online-proven source (a deterministic/uploaded answer is
  // never "snippet-only"). Surfaced at the top level so consumers need not inspect every source.
  const snippetOnly = input.snippetOnly === true && proven.some((s) => s.state === 'ONLINE_PROVEN');
  if (snippetOnly) return {
    sources, leadSourceUrl, synthesis, snippetOnly, sufficiency: 'partial',
    rationale: `Retrieved ${proven.length} headline or search summaries. Full article content and cross-source agreement are not verified.`,
  };

  // 7. Complex conclusions need MODALITY spread, not volume.
  if (COMPLEX_QUERY.test(query)) {
    const kinds = [...new Set(proven.map((s) => s.provenance))];
    if (kinds.length >= 2) {
      return {
        sources,
        leadSourceUrl,
        synthesis,
        snippetOnly,
        sufficiency: 'grounded',
        rationale: `Grounded across ${kinds.length} verified evidence types (${kinds.join(', ')}) — a complex conclusion needs more than one modality.`,
      };
    }
    return {
      sources,
      leadSourceUrl,
      synthesis,
      snippetOnly,
      sufficiency: 'partial',
      rationale: `Only ${kinds[0]} sources (${proven.length} verified) — a complex question also needs literature, current news, and studies, not just more of one kind.`,
    };
  }

  // 8. A straightforward lookup backed by real verified sources.
  return {
    sources,
    leadSourceUrl,
    synthesis,
    snippetOnly,
    sufficiency: 'grounded',
    rationale: `Backed by ${proven.length} verified source${proven.length === 1 ? '' : 's'}.`,
  };
}
