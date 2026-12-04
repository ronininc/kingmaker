// ANSWER CONTRACT — the TERSE, deterministic spoken/rendered shape of a standard Solomon answer.
//
// Operator contract (locked 2026-09-02): a standard answer is a CONFIDENCE SCORE, ONE simple
// sentence, and the live sources RENDERED on the surface (globe / evidence wall / evidence box) —
// never explained in prose. Example: "Well, I have limited local data, but synthesis from online
// search shows these 10 companies, which are being shown in your globe for further inspection."
// Then "let me hear the details" — or ANY paraphrase — is a COMMAND that opens the wall of research
// with the relevant sections highlighted. Why: lower compute by talking less; explanations annoy;
// 80% of communication is non-verbal — the highlighted visual paired with a short line carries the
// value, and the evidence boxes are the TV surfaces that prove Solomon worked and did not lie.
//
// This module is PURE and DETERMINISTIC: no model call, no I/O, no clock. Every field derives from
// evidence the turn already PROVED (source states, the evidence-clamped confidence report) and from
// the route's own short texts (a deterministic clock reading, a refusal, an engine's own words). It
// never invents a finding — the "finding clause" is a COUNT of what is rendered, and the full answer
// stays intact in solomonResponse/styledResponse for the details lane and the audit ledger.
//
// WHERE THE SOURCES ARE SAID TO BE mirrors what the client ACTUALLY mounts, rule for rule:
//   - the ONE evidence dashboard (app/src/dashboard/components/EngineCockpitBoard.tsx) mounts only
//     sources that carry an http(s) url — a corpus passage or Solomon's own reasoning has none and
//     never becomes a box, so the line never claims a wall render for them;
//   - the client refuses to open the wall for a LOW-band / guess answer (App.tsx openEvidenceSurfaceOnce)
//     — the orb stays in console mode — so the line says "nothing on the wall yet" for those;
//   - the globe is chosen by the client's PER-SOURCE geospatial predicate (evidence-renderers/
//     match-predicates.ts), ported byte-for-byte below and applied to the same inputs, never to the
//     answer prose (a research answer that merely mentions "coordinates" is not on a globe).
//
// FAIL-SAFE: buildAnswerContract THROWS rather than returning an empty spoken line; the route
// (server/src/routes/conversation.ts) catches and falls back to the legacy spoken composition —
// never to silence, never to a lie.

import type { AnswerContract, AnswerDataBasis, AnswerEvidence, AnswerSurfaceTarget, EvidenceSource } from '../../../contracts/types.js';
import type { OsirisWorldContext } from '../runtime/osiris-world-context.js';

export type { AnswerContract, AnswerDataBasis, AnswerSurfaceTarget };

/**
 * Which shape this turn takes:
 *   standard      — an informational answer, or a MODEL's reasoned prose about the world: the
 *                   count-based template (the prose stays whole on the details lane).
 *   deterministic — a local tool settled it exactly (clock/date/arithmetic): the answer itself, no tail.
 *   refusal       — 'unknown' route ("say it again"): the existing short message, confidence null.
 *   verbatim      — an engine's/dialogue's OWN words (a CRM confirmation, an elicitation question, a
 *                   confirm gate, an engine report, a live weather/map reading): kept whole — templating
 *                   would discard the very words the engine chose, and truncating could drop its
 *                   question. No spoken tail (the number rides on the contract for the surface).
 */
export type AnswerContractMode = AnswerContract['mode'];

export interface ResolveAnswerContractModeInput {
  /** GovernedConversationTurnResult.answerSource ('deterministic' when a local tool settled the turn). */
  answerSource: string;
  workflowRoute: string;
  deterministicExact: boolean;
  awaitingSlotId?: string | null;
  confirmationRequired?: boolean;
  liveWeatherReport?: unknown;
  liveMapReport?: unknown;
  /** A God's Eye turn speaks its own line ("Here is London on God's Eye"). */
  godsEye?: unknown;
  /** A build-loop turn (interview question / build started) speaks its own line. */
  buildLoop?: unknown;
  /** A multi-step / compound chain ("show me London, scan Big Ben and make a cutscene") reports what each
   *  step DID. It is an action, not a sourced answer — the no-sources template ("I could not ground this…
   *  0% confident") must never replace its report (observed 2026-09-27). */
  multiStepPlan?: unknown;
  /** A task-status answer ("how's that poster coming") or a background-task acknowledgement is the
   *  registry's own words — never templated into a sourced-answer shape. */
  taskBoard?: unknown;
  /** THE BRIEFING: a status brief is spoken segment by segment exactly as composed (every figure on its
   *  card) — never templated, never cut to the simple line, whatever the router labelled the utterance. */
  statusBrief?: unknown;
  /** GovernedConversationTurnResult.answerFramework. The new LOCAL lanes settle the turn themselves and are
   *  NOT sourced informational answers: a calculator result is exact (deterministic), and a vision
   *  description / capability overview / labelled ungrounded estimate / the local brain's answer after
   *  a research miss are the lane's own words (verbatim).
   *  Without this they'd be templated into the no-sources "0% confident" line that replaces the real result. */
  answerFramework?: string | null;
}

/**
 * WHICH SHAPE a turn takes, from the turn's own facts — pure, so the rule is provable without a server.
 * Order matters: a deterministic-exact answer beats everything; a refusal keeps its text; an open slot
 * or a confirm gate is a QUESTION Solomon asked (never templated, never cut); a live weather/map reading
 * is an engine's own report (the temperature IS the answer); a MODEL's reasoned prose ('route-reasoned')
 * and the informational answer lane get the template; every other engine word is verbatim.
 */
export function resolveAnswerContractMode(input: ResolveAnswerContractModeInput): AnswerContractMode {
  if (input.deterministicExact) return 'deterministic';
  // The new LOCAL lanes settle the turn and must be kept whole (never the sourced-answer / 0%-confident
  // template): a calculator result is EXACT, and vision / capability-overview / labelled-estimate are the
  // lane's own words. Checked before the informational-answer-lane rule that would otherwise template them.
  const fw = String(input.answerFramework ?? '');
  if (fw.startsWith('calculator-')) return 'deterministic';
  if (fw.startsWith('vision-') || fw === 'capability-overview' || fw === 'informational-reasoned-estimate' || fw === 'local-model-after-research-miss') return 'verbatim';
  // The model-first lane's frameworks belong on the same line: their composed answer IS
  // the route's own words, but dataBasis stays 'none' (a model answer proves no sources)
  // and no research miss is recorded when the lane succeeds — so the simple template
  // spoke the grounding-failure sentence over a stored, substantive answer (4.3
  // routing-fix gauntlet, IMPROVE probe, 2026-10-26: the critique + rewrite sat in the
  // turn record while `say` printed "I could not ground this… 0% confident").
  if (fw === 'local-model-stable' || fw === 'nim-model-stable') return 'verbatim';
  if (input.statusBrief) return 'verbatim';
  if (input.workflowRoute === 'unknown') return 'refusal';
  if (input.awaitingSlotId || input.confirmationRequired === true) return 'verbatim';
  if (input.liveWeatherReport || input.liveMapReport || input.godsEye || input.buildLoop || input.multiStepPlan || input.taskBoard) return 'verbatim';
  if (input.answerSource === 'route-reasoned') return 'standard';
  if (input.answerSource === 'answer-lane' && (input.workflowRoute === 'question' || input.workflowRoute === 'research')) return 'standard';
  return 'verbatim';
}

/**
 * A research turn that came back with nothing usable — told PLAINLY in the one line, not only on the
 * evidence panel. Live 2026-10-05: "what happend in PBDs latest podcast episode" read three off-topic
 * pages and the line said only "I could not ground this from local or online sources, so nothing is
 * shown yet" — the operator: "three live sources came back and were off topic, but it didn't even say
 * any of that." Every field comes from the turn's own research record (informational-engine.ts).
 */
export interface ResearchMiss {
  /** The search actually sent. */
  searched: string;
  /** Results that came back (and were read or screened) before being judged off-topic; 0 = nothing came back. */
  sourcesRead: number;
  outcome: 'off-topic' | 'nothing';
  /** What would settle it, or what the answer is instead, as a clause after "so": "give me a link and I'll read it". */
  next: string;
}

/** The searched words, bounded so the line stays inside SIMPLE_LINE_MAX_WORDS with its next step. */
const MISS_QUERY_MAX_WORDS = 6;

/** "I searched "PBD podcast latest episode" but all 3 results were off-topic, so give me …" — one sentence. */
export function composeResearchMissLine(miss: ResearchMiss): string {
  const words = String(miss.searched || '').replace(/["“”]/g, '').split(/\s+/).filter(Boolean);
  const searched = words.length > MISS_QUERY_MAX_WORDS ? `${words.slice(0, MISS_QUERY_MAX_WORDS).join(' ')}…` : words.join(' ');
  const n = Math.max(0, Math.floor(miss.sourcesRead || 0));
  const found = miss.outcome === 'nothing' || n === 0
    ? 'found nothing usable'
    : n === 1 ? 'the one result was off-topic' : `all ${n} results were off-topic`;
  const next = String(miss.next || '').trim().replace(/[.!?]+$/, '');
  return `I searched "${searched}" but ${found}${next ? `, so ${next}` : ''}.`;
}

/**
 * WHO WROTE THE SPOKEN LINE — the server's marker for the voice path's grounding rail.
 *
 *   system — Solomon authored it from a fixed template: the owner-required refusal, a governance hold
 *            or gate, a deferral, a capability-gap notice, the 'unknown' route's "say it again", the
 *            standard count template ("I couldn't ground that… 0% confident"). No model wrote a word
 *            of it, so it asserts nothing about the world a source could back.
 *   engine — an engine's or local tool's own report (a clock reading, a CRM confirmation).
 *   model  — model-written prose, or anything this rule cannot vouch for. The rail checks it.
 *
 * WHY A MARKER AND NOT STRING MATCHING. The desktop used to decide from the contract's mode alone,
 * and a 'verbatim' contract reads as "an engine's or model's own words". The owner-required refusal
 * rides a verbatim contract (its route is the real classification, e.g. 'crm'), so it was railed as
 * a factual claim and withheld for naming "Settings" — the operator heard nothing, three times
 * (live 2026-10-06 23:34-23:36Z). The facts that make a line system-authored live HERE, on the turn
 * that wrote it: answerSource 'routing-notice' (no engine, no answer lane, no evaluate text produced
 * the words — by construction the line is the route's own template) together with a governance
 * outcome on the turn (authority BLOCKED, the UNVERIFIED_VOICE_OWNER_REQUIRED flag, or a held /
 * blocked / deferred / clarification / confirmation disposition).
 *
 * This marker only relaxes the HALLUCINATION rail for words no model wrote. It never touches a gate:
 * the refusal is still a refusal, nothing is dispatched, and model prose is always 'model'.
 */
export type SpokenLineAuthor = 'system' | 'engine' | 'model';

export interface ResolveSpokenLineAuthorInput {
  mode: AnswerContractMode;
  answerSource: string;
  authority?: string | null;
  governanceFlags?: readonly string[] | null;
  disposition?: string | null;
}

/** Flags that only ever ride a turn whose spoken text is a fixed governance line. */
const SYSTEM_LINE_FLAGS: ReadonlySet<string> = new Set(['UNVERIFIED_VOICE_OWNER_REQUIRED']);
/** Dispositions where Solomon is reporting a governance outcome, not answering. */
const GOVERNANCE_DISPOSITIONS: ReadonlySet<string> = new Set([
  'BLOCKED', 'HELD_FOR_REVIEW', 'DEFERRED', 'CLARIFICATION_REQUIRED', 'AWAITING_CONFIRMATION',
]);

/** Pure: who authored this turn's spokenLine (see SpokenLineAuthor). Unknown → 'model' (railed). */
export function resolveSpokenLineAuthor(input: ResolveSpokenLineAuthorInput): SpokenLineAuthor {
  // The count template is composed here (composeSimpleLine), never by a model.
  if (input.mode === 'standard') return 'system';
  if (input.mode === 'deterministic') return 'engine';
  // A refusal speaks the 'unknown' route's own text — the "which engine?" template when nothing else
  // produced words. If an engine or lane did write it, the line is theirs, not Solomon's template.
  if (input.mode === 'refusal') {
    return input.answerSource === 'routing-notice' ? 'system' : input.answerSource === 'route-engine' ? 'engine' : 'model';
  }
  // verbatim: whose words they are depends on who produced responsePlain.
  if (input.answerSource === 'routing-notice') {
    const flags = Array.isArray(input.governanceFlags) ? input.governanceFlags : [];
    const governanceOutcome = String(input.authority ?? '') === 'BLOCKED'
      || flags.some((flag) => SYSTEM_LINE_FLAGS.has(String(flag)))
      || GOVERNANCE_DISPOSITIONS.has(String(input.disposition ?? ''));
    return governanceOutcome ? 'system' : 'model';
  }
  if (input.answerSource === 'route-engine') return 'engine';
  return 'model';
}

export interface BuildAnswerContractInput {
  /** The operator's transcript — the geospatial predicate reads it (mirrors the client renderer). */
  query: string;
  /** The FULL displayed answer (styledResponse). Only inspected for detailsAvailable / result count. */
  fullAnswer: string;
  /** The server-built evidence the answer stands on (sources + clamped confidence report). */
  answerEvidence: Pick<AnswerEvidence, 'sources' | 'confidenceReport'> | null | undefined;
  mode: AnswerContractMode;
  /** deterministic / refusal / verbatim modes: the route's own text, used as the simpleLine verbatim. */
  verbatimText?: string | null;
  /** A live map report on the turn — geospatial by construction → globe. */
  liveMapReport?: { kind?: string } | null;
  /** The opportunity-map engine answered this turn — renders on the God's-Eye centre → globe surface. */
  liveOpportunityMap?: boolean;
  /** FALSE when this turn's online sources were REPLAYED from learned-source memory (no network read
   *  happened this turn — governed-conversation-service answerSourcesFresh). The basis clause then says
   *  "saved online records" instead of claiming a fresh online synthesis. Undefined = fresh. */
  sourcesFresh?: boolean;
  /** Live OSIRIS world context normalized from a research read. When present with geo-anchored
   *  observations, the answer is honestly routed to the God's-Eye globe (where those pins render) —
   *  WITHOUT inflating confidence. Absent → the contract is byte-identical to today. */
  worldContext?: OsirisWorldContext;
  /** The research came back off-topic or empty: an ungrounded line says what was searched and what next. */
  researchMiss?: ResearchMiss | null;
  /** FALSE when no window can show anything (a headless Solomon with no console attached, turn-feed.ts
   *  displaySurfaceAttached): nothing renders, so the line names no wall, globe or box. Undefined = a display. */
  displaySurfaces?: boolean;
}

export const SIMPLE_LINE_MAX_WORDS = 30;
export const ANSWER_CONTRACT_SCHEMA = 'answer-contract-v1' as const;

// PORTED VERBATIM from app/src/dashboard/evidence-renderers/match-predicates.ts:14-15 — the client's
// God's Eye globe routing rule. Kept byte-identical so the server's surfaceTarget and the client's
// renderer registry can never disagree about what is geospatial.
const GEOSPATIAL_TEXT = /\b(?:submarine cables?|undersea cables?|subsea cables?|sea cables?|geospatial|globe|earth observation|satellite ground ?tracks?|landing points?|latitude|longitude|coordinates|overpass|geojson|map layers?)\b/i;
const GEOSPATIAL_URL = /overpass|submarinecable|\.geojson(?:$|[?#/])/i;

/** Server-side port of the client predicate (same signature, same regexes). */
export function geospatialMatches(query: string, label: string, detail: string, url: string | null): boolean {
  const text = `${query} ${label} ${detail}`;
  return GEOSPATIAL_TEXT.test(text) || GEOSPATIAL_URL.test(url || '');
}

/** A source the ONE evidence dashboard can actually MOUNT as a box: it carries a fetchable http(s) url
 *  (EngineCockpitBoard.tsx researchSources filter). Corpus passages and Solomon's reasoning do not. */
export function isRenderableSource(source: EvidenceSource): boolean {
  return typeof source.url === 'string' && /^https?:\/\//i.test(source.url);
}

/** TRUE when a live map rides the turn, or a RENDERABLE source reads as real-earth geospatial under the
 *  client's per-source predicate (query + label + detail + url — exactly what registry.tsx evaluates).
 *  The answer prose is deliberately NOT consulted: the client never routes by answer text. */
export function isGeospatialAnswer(query: string, sources: EvidenceSource[], liveMapReport?: { kind?: string } | null): boolean {
  if (liveMapReport && String(liveMapReport.kind || '') === 'live-map') return true;
  return sources.some((s) => isRenderableSource(s)
    && geospatialMatches(query, String(s.label || ''), `${String(s.value || '')} ${String(s.detail || '')}`, s.url ?? null));
}

const PROVEN = new Set<EvidenceSource['state']>(['LOCAL_PROVEN', 'ONLINE_PROVEN']);

/** Data basis from the PROVEN source states only — an UNVERIFIED source (model reasoning) grounds nothing. */
export function deriveDataBasis(sources: EvidenceSource[], deterministicExact: boolean): AnswerDataBasis {
  if (deterministicExact) return 'deterministic';
  const proven = sources.filter((s) => PROVEN.has(s.state));
  const hasDeterministicTool = proven.some((s) => s.provenance === 'deterministic_tool');
  const hasOnline = proven.some((s) => s.state === 'ONLINE_PROVEN');
  const hasLocal = proven.some((s) => s.state === 'LOCAL_PROVEN' && s.provenance !== 'deterministic_tool');
  if (hasDeterministicTool && !hasOnline && !hasLocal) return 'deterministic';
  if (hasOnline && (hasLocal || hasDeterministicTool)) return 'mixed';
  if (hasOnline) return 'online';
  if (hasLocal || hasDeterministicTool) return 'local';
  return 'none';
}

/**
 * Where the answer is RENDERED — the client's own mounting rules, mirrored:
 *   box   — a deterministic-exact answer / a single deterministic-tool source (the console's evidence box);
 *   none  — a LOW-band or guess answer (the client keeps the orb in console mode and does NOT open the
 *           wall — App.tsx openEvidenceSurfaceOnce), or no source with an http(s) url (nothing mounts);
 *   globe — a live map, or a renderable source the client's geospatial predicate routes to the globe;
 *   wall  — ≥1 renderable source.
 */
export function deriveSurfaceTarget(input: { query: string; sources: EvidenceSource[]; deterministicExact: boolean; heldAsGuess?: boolean; liveMapReport?: { kind?: string } | null; liveOpportunityMap?: boolean; worldContext?: OsirisWorldContext }): AnswerSurfaceTarget {
  const { sources } = input;
  if (input.deterministicExact) return 'box';
  if (sources.length === 1 && sources[0].provenance === 'deterministic_tool') return 'box';
  if (input.heldAsGuess) return 'none';
  if (input.liveMapReport && String(input.liveMapReport.kind || '') === 'live-map') return 'globe';
  // The opportunity-map engine renders the ops-map in the God's-Eye centre — a geo surface, like a
  // live map — even though its evidence is the OSM opportunity feed rather than a fetched web page.
  if (input.liveOpportunityMap) return 'globe';
  // Geo-anchored live OSIRIS world context renders on the God's-Eye globe — it carries lat/lng pins the
  // globe can place, even when no fetched web source is renderable. Absent world context → worldGeo is
  // false and every branch below is byte-identical to today's behavior. This is a SURFACE honesty change
  // only; it never touches confidence or dataBasis.
  const worldGeo = (input.worldContext?.observations ?? []).some((o) => o.lat !== null && o.lng !== null);
  const renderable = sources.filter(isRenderableSource);
  if (renderable.length === 0) return worldGeo ? 'globe' : 'none';
  if (isGeospatialAnswer(input.query, renderable, null) || worldGeo) return 'globe';
  return 'wall';
}

/**
 * Enumerated items the VISIBLE answer lists ("1. …", "- …", "• …") — a count of STRUCTURE in the
 * answer, not a claim about the world. Only the text BEFORE the [[WHY]] record counts: the digest's
 * "• KEPT — …" / "• THREW OUT — …" bullets live behind [[WHY]] and would count discarded sources as
 * results. Only trusted when the answer carries exactly ONE list block of ≥2 items (blank lines
 * between items are fine; a paragraph or heading between lists is not) — two bullet sections (e.g.
 * "Key Developments" + "Accepted evidence") enumerate nothing the operator would call "N results".
 */
export function countEnumeratedItems(text: string): number {
  const visible = String(text || '').split(/\n*\[\[WHY\]\]\n?/)[0];
  let n = 0;
  let blocks = 0;
  let inList = false;
  for (const raw of visible.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:\d{1,3}[.)]|[-*•])\s+\S/.test(line)) {
      if (!inList) { inList = true; blocks += 1; }
      n += 1;
    } else {
      inList = false;
    }
  }
  return blocks === 1 && n >= 2 ? n : 0;
}

/**
 * Plain speech: drop the [[WHY]] record and PAIRED markdown typography; collapse whitespace. Words
 * unchanged — only paired tokens (**x**, *x*, __x__, _x_, `x`, headings, bullet/quote prefixes,
 * [text](url)) are removed. A bare character is never deleted: "vito_s@gmail.com", "order #123",
 * "margin > 20%", "2 * 3" are an engine's own words and stay exactly as written.
 */
export function plainSpeechText(value: unknown): string {
  return String(value ?? '')
    .split(/\n*\[\[WHY\]\]\n?/)[0]
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countWords(text: string): number {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

/** Hard cap: keep the first `max` words, close the sentence. Deterministic; never adds words. */
/** Headless: a spoken conclusion may run longer than the wall's one-liner (there is nothing else to look at). */
export const HEADLESS_LINE_MAX_WORDS = 130;

/** Pure: an answer's first paragraph as speech, citation marks dropped, whole sentences up to `max` words. */
export function speakableLead(answer: string, max: number): string {
  const first = String(answer ?? '').split(/\n*\[\[WHY\]\]/)[0]!.split(/\n\s*\n/).map((p) => p.trim()).find(Boolean) ?? '';
  const para = plainSpeechText(first).replace(/\s*\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
  if (!para) return '';
  if (para.split(' ').length <= max) return para;
  // Sentence ends: punctuation, a space, then a capital, unless the "sentence" is an initial or an abbreviation ("U.S.").
  const pieces = para.split(/(?<=[.!?…]["”')\]]?)\s+(?=["“(]?[A-Z0-9])/);
  const sentences: string[] = [];
  for (const piece of pieces) {
    const prev = sentences[sentences.length - 1];
    if (prev && /(?:\b[A-Z]\.|\b(?:Mr|Mrs|Ms|Dr|St|Inc|Co|Corp|Ltd|vs|e\.g|i\.e)\.)$/.test(prev)) sentences[sentences.length - 1] = `${prev} ${piece}`;
    else sentences.push(piece);
  }
  let out = '';
  for (const sentence of sentences) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.split(' ').length > max) break;
    out = next;
  }
  out = out || capWords(sentences[0]!, max);
  // A caveat the answer carries is always said, even past the cap (live 2026-10-08: the stocks report's spoken line
  // lost "These are the sources' views, not financial advice." to the word limit).
  const caveat = sentences.filter((t) => CAVEAT.test(t) && !out.includes(t)).pop();
  return caveat ? `${out} ${caveat}` : out;
}
const CAVEAT = /\bnot\s+(?:financial|investment|legal|medical|tax)\s+advice\b/i;

function capWords(text: string, max: number): string {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return text.trim();
  return `${words.slice(0, max).join(' ').replace(/[,;:\s]+$/, '')}.`;
}

function findingClause(n: number): string {
  return n === 1 ? 'one result' : `${n} results`;
}

// Where the sources ARE (a render the client actually performs). 'none' with sources present means
// the client holds them (a guess stays in console mode; a corpus/reasoning source has no box) — the
// line says so instead of claiming a wall render.
const SURFACE_CLAUSE: Record<AnswerSurfaceTarget, string> = {
  globe: 'shown in your globe for inspection',
  wall: 'now on your evidence wall',
  box: 'now in the evidence box',
  none: '',
};
const HELD_CLAUSE = 'nothing on the wall yet';

// Basis clauses — read naturally in speech; each names the data basis, then the finding count follows.
const BASIS_CLAUSE: Record<Exclude<AnswerDataBasis, 'none'>, string> = {
  online: 'I have limited local data, but online synthesis shows',
  local: 'Local records show',
  mixed: 'Local records and online sources show',
  deterministic: 'A local tool settled this with',
};
// The same bases when the online receipts were REPLAYED from memory — no network read this turn.
const REPLAYED_BASIS_CLAUSE: Partial<Record<AnswerDataBasis, string>> = {
  online: 'Saved online records show',
  mixed: 'Local records and saved online records show',
};

/** The one-sentence template for a standard answer. Bounded by construction; hard-capped anyway. */
export function composeSimpleLine(input: { dataBasis: AnswerDataBasis; resultCount: number; surfaceTarget: AnswerSurfaceTarget; sourceCount: number; replayed?: boolean; researchMiss?: ResearchMiss | null; noDisplay?: boolean }): string {
  // No window, no wall: the line says what was found and never where it is "shown".
  const rendered = input.noDisplay ? '' : SURFACE_CLAUSE[input.surfaceTarget];
  let line: string;
  if (input.dataBasis === 'none' && input.researchMiss?.searched) {
    // Nothing proven AND the turn knows why: what was searched, that it missed, and what would settle it.
    line = composeResearchMissLine(input.researchMiss);
  } else if (input.dataBasis === 'none') {
    // Nothing proven. If UNVERIFIED sources are actually mounted, say where they are; otherwise the
    // honest "nothing is shown yet" (a reasoning-only answer has no box on the ONE dashboard).
    line = rendered
      ? `I could not ground this from local or online sources; what I found is ${rendered.replace(/^now /, '')}.`
      : input.noDisplay
        ? 'I could not ground this from local or online sources.'
        : 'I could not ground this from local or online sources, so nothing is shown yet.';
  } else {
    const basis = (input.replayed && REPLAYED_BASIS_CLAUSE[input.dataBasis]) || BASIS_CLAUSE[input.dataBasis];
    const where = rendered || (input.sourceCount > 0 && !input.noDisplay ? HELD_CLAUSE : '');
    line = `${basis} ${findingClause(input.resultCount)}${where ? `, ${where}` : ''}.`;
  }
  return capWords(line.replace(/\s+/g, ' ').trim(), SIMPLE_LINE_MAX_WORDS);
}

function confidenceTail(percent: number | null): string {
  return typeof percent === 'number' && Number.isFinite(percent) ? ` ${Math.round(percent)}% confident.` : '';
}

/**
 * Build the terse answer contract. Pure + deterministic. Throws when it cannot produce a non-empty
 * spoken line (the route then falls back to the legacy composition — fail-safe, never silent).
 */
export function buildAnswerContract(input: BuildAnswerContractInput): AnswerContract {
  const sources: EvidenceSource[] = Array.isArray(input.answerEvidence?.sources) ? input.answerEvidence!.sources : [];
  const report = input.answerEvidence?.confidenceReport ?? null;
  const query = String(input.query || '');
  const fullPlain = plainSpeechText(input.fullAnswer);
  // User-facing "sources" means evidence that actually proved something.
  // Inspectable reasoning and operational receipts are useful diagnostics, but
  // counting them beside "no sources" is contradictory.
  const sourceCount = sources.filter((s) => PROVEN.has(s.state)).length;
  const isDeterministic = input.mode === 'deterministic';
  const isRefusal = input.mode === 'refusal';
  const isVerbatim = input.mode === 'verbatim';

  const reportPercent = report && Number.isFinite(report.percent) ? Math.max(0, Math.min(100, Math.round(report.percent))) : null;
  const confidence: number | null = isRefusal ? null : isDeterministic ? 100 : reportPercent;
  const band: AnswerContract['band'] = isRefusal ? null : isDeterministic ? 'HIGH' : (report?.band ?? null);
  // The client's own rule (App.tsx openEvidenceSurfaceOnce): a guess / LOW answer never opens the wall.
  const heldAsGuess = !isDeterministic && !!report && (report.isGuess === true || report.band === 'LOW');

  // dataBasis stays PROVEN-only by doctrine: a read-only OSIRIS observation arrives UNVERIFIED (see
  // answer-evidence.ts), so it grounds nothing and must not lift dataBasis above what was actually proven —
  // that would inflate the very grounding claim this surface exists to keep honest. World context that WAS
  // proven this turn already flows through `sources` and is reflected here without special handling.
  const dataBasis: AnswerDataBasis = isRefusal ? 'none' : deriveDataBasis(sources, isDeterministic);
  const noDisplay = input.displaySurfaces === false;
  const surfaceTarget: AnswerSurfaceTarget = isRefusal || noDisplay
    ? 'none'
    : deriveSurfaceTarget({ query, sources, deterministicExact: isDeterministic, heldAsGuess, liveMapReport: input.liveMapReport ?? null, liveOpportunityMap: input.liveOpportunityMap ?? false, worldContext: input.worldContext });

  const provenCount = sources.filter((s) => PROVEN.has(s.state)).length;
  const enumerated = countEnumeratedItems(input.fullAnswer);
  const resultCount = isRefusal ? 0 : isDeterministic ? 1 : enumerated > 0 ? enumerated : provenCount > 0 ? provenCount : sourceCount;

  let simpleLine: string;
  let spokenLine: string;
  if (isDeterministic || isRefusal || isVerbatim) {
    // The route's OWN words, verbatim (markdown/[[WHY]] stripped for speech — words unchanged). A clock
    // reading needs no confidence tail; a refusal speaks none; an engine's words keep their own shape.
    simpleLine = plainSpeechText(input.verbatimText ?? '') || (isVerbatim ? fullPlain : '');
    spokenLine = simpleLine;
  } else {
    simpleLine = composeSimpleLine({ dataBasis, resultCount, surfaceTarget, sourceCount, replayed: input.sourcesFresh === false, researchMiss: input.researchMiss, noDisplay });
    // NO DISPLAY, THE LINE IS THE CONCLUSION. The count template points at a wall; with no window there is none, so a
    // voice-only Solomon said "online synthesis shows 4 results" and nothing about them (live 2026-10-08, Sol Ghost's
    // stocks report). Headless and grounded, the answer's own lead paragraph is spoken instead, cut at a sentence.
    if (noDisplay && dataBasis !== 'none') simpleLine = speakableLead(String(input.fullAnswer ?? ''), HEADLESS_LINE_MAX_WORDS) || simpleLine;
    // NO DISPLAY + NOTHING PROVEN + A MISS ON RECORD — but the turn may still have COMPOSED an
    // answer: a clearly-labelled ungrounded estimate ("Best estimate (not grounded in a live
    // source…): …") or a reasoned answer standing behind the miss. The miss template ("I
    // searched "X" but found nothing usable, so give me a link…") then CONTRADICTS the turn —
    // an answer exists and the one spoken line denies it, which is exactly what the headless
    // doors (say / job) printed for every knowledge question whose search came back empty
    // (4.3 gauntlet, 2026-10-25). So on a headless surface the composed answer's own lead is
    // spoken instead — its labelling rides inside the text, and the confidence tail below
    // still states the (low) confidence. When the full answer IS the miss (it opens with the
    // grounding-failure disclosure or the miss line itself) there is nothing to rescue and
    // the template stands.
    if (noDisplay && dataBasis === 'none' && input.researchMiss) {
      const lead = speakableLead(String(input.fullAnswer ?? ''), HEADLESS_LINE_MAX_WORDS);
      if (lead && !/^(?:I (?:couldn’t|could not|couldn't|can’t|cannot|can't) (?:ground|call)\b|I searched\b)/.test(lead)) simpleLine = lead;
    }
    spokenLine = `${simpleLine}${confidenceTail(confidence)}`;
  }

  if (!spokenLine.trim()) throw new Error(`ANSWER_CONTRACT_EMPTY: mode=${input.mode}`);

  const detailsAvailable = fullPlain.length > 0 && fullPlain !== simpleLine;

  return {
    schemaVersion: ANSWER_CONTRACT_SCHEMA,
    mode: input.mode,
    confidence,
    band,
    dataBasis,
    resultCount,
    sourceCount,
    surfaceTarget,
    simpleLine,
    spokenLine,
    detailsAvailable,
  };
}
