// COMPOUND VOICE COMMANDS — one sentence, several verbs, several engines, one ordered chain.
//
// ── WHAT THIS FIXES ──────────────────────────────────────────────────────────
//
// "show me London, scan Big Ben and make a video game cutscene of an action hero landing in front of
// it" names THREE pieces of work. The single-route classifier saw the word "cutscene", sent the whole
// sentence to one lane, replaced the scan with synthetic world generation and dropped "show me London".
//
// Operator doctrine (2026-09-27): the VERB decides the system.
//   SHOW  ("show / pull up / open the map of / let me see / what's happening in")
//         → the LATEST LIVE DATA — God's Eye live globe, live weather, OSIRIS reads. Read-only.
//   SCAN  ("scan / capture / get the geometry of / photogrammetry")
//         → REAL geometry acquisition of a named real place or landmark (OSM building footprints +
//           measured heights through the governed God's Eye geospatial lane). Never synthetic.
//   MAKE  ("make / build / render / animate / create / design / generate")
//         → the GENERATION system. A character/action MAKE sources a REAL rigged, permissively
//           licensed character asset rather than a placeholder, animates it, and renders it around the
//           scanned geometry through the Blender lane.
//
// References are carried across clauses: "it", "there", "in front of it", "about it" resolve to the
// last named landmark/place (or, for a SHOW of data, to that data: "a poster about it" → the weather).
//
// ── WHAT THIS MODULE IS ──────────────────────────────────────────────────────
//
//   planCompoundCommand(transcript)  PURE. Split + classify + resolve. Returns null for anything that
//                                    is not a genuine multi-verb command (single clause, a question,
//                                    an "and" inside a noun phrase), so every existing path is unchanged.
//   executeCompoundHop(spec, ctx, deps)
//                                    Runs ONE clause through the real lane it classified to. Every
//                                    impure edge is an injectable dep so the whole chain is provable
//                                    offline; the defaults are the real implementations.
//
// Gates are never loosened here: SHOW and SCAN are read-only (a scan writes public geometry into the
// local tile cache — reversible), MAKE starts LOCAL generation (build-first). Anything that moves
// money, writes to a merchant/connector, or sends a message is marked gated and keeps the
// propose→confirm→execute walk. An asset that is not on disk is NEVER downloaded automatically — the
// step says so and names the governed download for the operator to approve.

import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { cleanPlace, parseGodsEyeIntent, type GodsEyeDirective } from './gods-eye-voice.js';
import { isLiveWeatherRequest, type LiveWeatherReport, type LiveWeatherResult } from './live-weather-engine.js';
import { isNearMeReference, resolvePlaceOrHome, type DeviceLocationDeps } from './device-location.js';
import { validateHeroTraversalPlan, type HeroTraversalPlan, type TraversalMove } from './cinematic-production.js';
import type { GeospatialEvidence } from './gods-eye-geospatial-evidence.js';
import type { BuildingGeoJson } from './gods-eye-osm-buildings.js';
import type { RenderAsset } from './render-asset-store.js';

// ── Clause vocabulary ────────────────────────────────────────────────────────

export type ClauseVerbClass = 'SHOW' | 'SCAN' | 'MAKE' | 'OTHER';

export type ClauseLane =
  | 'live-weather' // SHOW weather → live-weather engine
  | 'live-gods-eye' // SHOW a place / what's happening → Ronin Atlas live globe (+ live layers)
  | 'geometry-scan' // SCAN a real place/landmark → OSM footprints + heights (governed egress)
  | 'generation-cinematic' // MAKE a character/action cutscene → rigged asset + animate + Blender render
  | 'generation-design' // MAKE a poster/flyer/logo → the create lane
  | 'generation' // MAKE anything else → whichever generation lane the classifier names
  | 'passthrough'; // an ordinary command clause → the existing single-route planner

export type ClauseRunPolicy =
  | 'run-now-read-only' // SHOW: reads live data, changes nothing
  | 'run-now-local-reversible' // SCAN: pulls public geometry into the local cache
  | 'build-first' // MAKE: starts local generation immediately
  | 'gated'; // money / merchant / connector write / outbound message / anything not local → confirm

export interface CompoundStep {
  id: 'read-live' | 'resolve-place' | 'acquire-geometry' | 'source-rigged-character' | 'animate' | 'render-around-scan' | 'compose-design' | 'run-lane';
  description: string;
  /** Plan-time status. The executor re-checks the world (asset on disk, network) at run time. */
  status: 'ready' | 'pending-upstream' | 'needs-asset' | 'blocked' | 'gated';
  detail?: string;
}

/** A declared, permissively licensed source for a RIGGED character — descriptors only, never fetched here. */
export interface RiggedCharacterSource {
  id: string;
  name: string;
  license: 'CC0-1.0';
  page: string;
  /** How the governed download happens. Always operator-approved; never automatic. */
  acquisition: string;
}

/**
 * Rigged/animated character sources that are CC0 (commercial-clean, no attribution needed), from the
 * AAA render pack skill (aaa-render-sources). Mixamo is deliberately absent: Adobe terms, not open.
 */
export const RIGGED_CHARACTER_SOURCES: readonly RiggedCharacterSource[] = [
  {
    id: 'kenney-animated-characters',
    name: 'Kenney — Animated Characters (rigged, with idle/run/jump clips)',
    license: 'CC0-1.0',
    page: 'https://kenney.nl/assets/animated-characters-1',
    acquisition: 'governed download: fetch-asset.py get kenney animated-characters-1 (aaa-render-sources skill), then ingest into the render asset store as category "character" tagged "rigged"',
  },
  {
    id: 'quaternius-animated-characters',
    name: 'Quaternius — animated character packs (rigged men/women/knights)',
    license: 'CC0-1.0',
    page: 'https://quaternius.com',
    acquisition: 'manual itch.io click-through (fetch-asset.py get quaternius <pack> prints the link and logs the licence), then ingest as category "character" tagged "rigged"',
  },
] as const;

export interface CompoundHopSpec {
  verbClass: ClauseVerbClass;
  lane: ClauseLane;
  runPolicy: ClauseRunPolicy;
  /** The clause as spoken (fillers stripped). */
  clause: string;
  /** The clause with cross-clause references resolved ("in front of it" → "in front of Big Ben"). */
  resolved: string;
  /** The real place this clause is about (carried from earlier clauses when not named here). */
  place: string | null;
  /** A landmark within the place ("Big Ben"), when the clause names one. */
  landmark: string | null;
  /** SHOW of data: what was shown ("the weather in Tokyo"), so a later "about it" can use it. */
  dataSubject: string | null;
  /** The earlier clause this one builds on (by index), or null. */
  consumesClause: number | null;
  /** The route label (the lane's owner in the governed router). */
  route: GovernedWorkflowRoute;
  /** Set when the place could not be resolved without asking ("near me" with no known home). */
  askPrompt?: string;
  /** For generation-cinematic: the traversal moves parsed from the action ("landing" → landing). */
  moves?: TraversalMove[];
  steps: CompoundStep[];
}

export interface CompoundClause extends CompoundHopSpec {
  index: number;
  requiresConfirmation: boolean;
  readOnly: boolean;
  proposal: string;
}

export interface CompoundCommandPlan {
  transcript: string;
  clauses: CompoundClause[];
}

// ── Splitting ────────────────────────────────────────────────────────────────

/** Verbs that can START a clause — used only as a zero-width lookahead after a boundary. */
const CLAUSE_START =
  "(?:show|pull\\s+up|bring\\s+up|open|let\\s+me\\s+see|what(?:'s|\\s+is)\\s+happening|take\\s+me|fly|zoom|scan|capture|(?:get|grab|pull)\\s+(?:me\\s+)?the\\s+(?:real\\s+)?(?:3-?d\\s+)?geometry|photogrammetr\\w*|make|build|render|animate|create|design|generate|produce|draw|add|deploy|publish|ship|send|draft|write|research|investigate|find|look\\s+up|schedule|save|update|email|text)";

const FILLER = "(?:please\\s+|also\\s+|now\\s+|then\\s+|and\\s+|go\\s+ahead\\s+and\\s+|i\\s+want\\s+you\\s+to\\s+|i'?d\\s+like\\s+you\\s+to\\s+|let'?s\\s+(?!see)|can\\s+you\\s+|could\\s+you\\s+|would\\s+you\\s+)*";

/**
 * One boundary: a semicolon; a strong sequencer ("and then", "then", "after that"); or a comma / "and"
 * followed by a clause-starting verb. The verb sits behind a lookahead, so "salt and pepper shaker" —
 * "and" followed by a noun — never splits.
 */
const BOUNDARY = new RegExp(
  [
    String.raw`\s*;\s*`,
    String.raw`\s*,?\s*\b(?:and\s+then|then|after\s+that|afterwards|followed\s+by)\s+`,
    `\\s*,\\s*(?:and\\s+)?(?=${FILLER}${CLAUSE_START}\\b)`,
    `\\s+and\\s+(?=${FILLER}${CLAUSE_START}\\b)`,
  ].join('|'),
  'gi',
);

const LEAD_FILLER = new RegExp(`^(?:(?:hey\\s+)?solomon[,.!\\s]+|(?:ok(?:ay)?|alright|so|um+|uh+|well)[,.!\\s]+)*${FILLER}`, 'i');

function normalize(text: string): string {
  return String(text || '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
}

function stripClause(clause: string): string {
  return clause.replace(LEAD_FILLER, '').replace(/[.!]+$/, '').trim();
}

/** Split a transcript into its clauses (fillers stripped). A single-clause transcript returns one element. */
export function splitCompoundClauses(transcript: string): string[] {
  const t = normalize(transcript);
  if (!t) return [];
  return t.split(BOUNDARY).map((s) => stripClause(String(s ?? ''))).filter((s) => s.length > 0);
}

// ── Questions never split into actions ───────────────────────────────────────

const WHAT_IS_HAPPENING = /^what(?:'s|\s+is)\s+(?:happening|going\s+on)\s+(?:in|at|around|near)\b/i;
const INTERROGATIVE = /^(?:what|who|whom|whose|why|when|where|how|which|is|are|was|were|am|do|does|did|can|could|should|would|will|shall|may|might|have|has|had)\b/i;
const POLITE_COMMAND = /^(?:can|could|would|will)\s+you\s+(?:please\s+)?(?=\S)/i;

/** True when the utterance is a question (not a polite command). A question is answered, never actioned. */
export function isQuestionUtterance(transcript: string): boolean {
  const t = normalize(transcript).replace(LEAD_FILLER, '');
  if (!t) return false;
  if (/\?\s*$/.test(t) && !POLITE_COMMAND.test(t)) return true;
  if (POLITE_COMMAND.test(t)) {
    // "can you show me London and make a poster" is a request; "can you make videos" is a capability question.
    const rest = t.replace(POLITE_COMMAND, '');
    return !new RegExp(`^${CLAUSE_START}\\b`, 'i').test(rest);
  }
  if (WHAT_IS_HAPPENING.test(t)) return false;
  return INTERROGATIVE.test(t);
}

// ── Classification ───────────────────────────────────────────────────────────

const SHOW_LEAD = /^(?:show(?:\s+(?:me|us))?|pull\s+up|bring\s+up|open(?:\s+up)?\s+(?:the\s+)?(?:live\s+)?map\s+(?:of|for)|let\s+me\s+see|what(?:'s|\s+is)\s+(?:happening|going\s+on)\s+(?=in\b|at\b|around\b|near\b)|take\s+me\s+to|fly\s+(?:me\s+)?(?:to|over)|zoom\s+(?:in\s+)?(?:to|on))\b\s*/i;
const SCAN_LEAD = /^(?:3-?d\s+scan|scan|capture|(?:get|grab|pull)\s+(?:me\s+)?the\s+(?:real\s+)?(?:3-?d\s+)?geometry\s+(?:of|for)|photogrammetr(?:y|ize)(?:\s+(?:of|on))?)\b\s*/i;
const MAKE_LEAD = /^(?:make|build|render|animate|create|design|generate|produce|draw)\b\s*/i;

/** "scan this document / my inbox / the code" is not a place — never a geometry scan. */
const SCAN_NOT_A_PLACE = /\b(?:document|doc|file|pdf|page|receipt|invoice|qr|barcode|code|repo|repository|project|folder|inbox|email|mail|messages?|network|ports?|system|computer|machine|disk|drive|photo|picture|screenshot|card|passport|contract|screen)s?\b/i;
/** A security scan ("scan example.com for flaws") belongs to the governed Nuclei lane, never here. */
const SECURITY_SCAN = /\b(?:vulnerabilit\w*|flaws?|exploits?|cves?|pentest\w*|nuclei|open\s+ports?|malware|viruses?)\b|\b[a-z0-9-]+\.(?:com|net|org|io|dev|app|co|ai|gov|edu)\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/i;
const CAPTURE_NOT_GEOMETRY = /\b(?:screenshot|screen|image|photo|picture|video|audio|note|lead|payment)s?\b/i;

/**
 * A genuine SHOW clause for the compound lane: its object is a PLACE (or live data — weather,
 * what's-happening, the live layers). A bare "show" whose object is not place-like is
 * show-your-work inside a longer instruction ("show the arithmetic you used to get it") —
 * Ronin Atlas has no such place, and claiming it shredded the whole utterance into a fake
 * plan whose steps ran other engines (4.3 gauntlet, 2026-10-25). Place-likeness is strict:
 * after the article is stripped, at most three words, no sentence punctuation, no pronoun.
 */
export function isGenuineShowClause(clause: string): boolean {
  const c = stripClause(normalize(clause));
  const rest = c.replace(SHOW_LEAD, '').replace(/^(?:me|us)\s+/i, '').trim();
  if (isLiveWeatherRequest(c) || WEATHER_SUBJECT.test(rest)) return true;
  if (WHAT_IS_HAPPENING.test(c)) return true;
  if (/^(?:the\s+)?(?:live\s+)?(?:cameras?|flights?|traffic|satellites?|ships?|vessels?|quakes?|earthquakes?)\b/i.test(rest)) return true;
  const place = (cleanPlace(rest) || '').replace(/^the\s+/i, '').trim();
  if (!place || PRONOUN.test(place)) return false;
  if (place.split(/\s+/).length > 3) return false;
  // A sentence fragment carries its boundary with it ("…get it. Third"); a place name's only
  // period is a leading title abbreviation ("St. Louis", "Mt. Rainier").
  return !place.includes('.') || /^(?:st|mt|ft|dr|mr|mrs|ms)\.\s/i.test(place);
}

/** Classify one clause by its leading verb. */
export function classifyClauseVerb(clause: string): ClauseVerbClass {
  const c = stripClause(normalize(clause));
  if (SHOW_LEAD.test(c)) return 'SHOW';
  if (SCAN_LEAD.test(c)) {
    const target = c.replace(SCAN_LEAD, '');
    if (SCAN_NOT_A_PLACE.test(target)) return 'OTHER';
    if (/^capture\b/i.test(c) && CAPTURE_NOT_GEOMETRY.test(target)) return 'OTHER';
    return 'SCAN';
  }
  if (MAKE_LEAD.test(c)) return 'MAKE';
  return 'OTHER';
}

// ── Reference resolution ─────────────────────────────────────────────────────

const PRONOUN = /^(?:it|this|that|there|here|this\s+place|that\s+place|the\s+(?:place|city|area|landmark|building))$/i;
const WEATHER_SUBJECT = /\b(?:weather|wether|forecast|temperature|rain|snow)\b/i;
const CINEMATIC_NOUN = /\b(?:cut\s*-?\s*scenes?|cinematics?|videos?|movies?|films?|animations?|animated|trailers?|clips?|sequences?|shots?|scenes?)\b/i;
const CHARACTER_NOUN = /\b(?:hero(?:ine)?|super\s*hero|character|man|woman|person|guy|girl|figure|soldier|knight|robot|warrior|astronaut|ninja|agent|villain|avatar|player|mascot|fighter|pilot)s?\b/i;
const DESIGN_NOUN = /\b(?:poster|flyer|logo|banner|card|infographic|postcard|image|picture|illustration|graphic|brochure|thumbnail)s?\b/i;
/** Anything that moves money, touches a merchant/connector, or sends a message — always gated. */
const GATED_WORK = /\b(?:pay(?:ments?|outs?)?|charges?|refunds?|invoices?|purchases?|buy|orders?|transfers?|wire|send|email|sms|post|publish|deploy|ship|clover|stripe|square|merchant|crm|leads?|deals?)\b/i;

function titleCase(s: string): string {
  return s.replace(/\b([a-z])([a-z'’]*)/g, (_m, a: string, b: string) => (['of', 'the', 'and', 'de', 'la', 'del', 'in'].includes(a + b) ? a + b : a.toUpperCase() + b));
}

/** "the weather in Tokyo" → "Tokyo"; "London" → "London". */
function placeAfterPreposition(text: string): string | null {
  const m = /\b(?:in|for|at|around|near|over|of)\s+(.+)$/i.exec(text);
  if (!m) return null;
  const p = cleanPlace(m[1]).replace(/^(?:the\s+)(?=[A-Z])/, '');
  return p || null;
}

interface CarryState {
  place: string | null;
  placeClause: number | null;
  landmark: string | null;
  landmarkClause: number | null;
  dataSubject: string | null;
  dataClause: number | null;
}

/** Resolve a place mention: named wins; "near me"/unspecified → device home (never a hard-coded city). */
function resolvePlace(named: string | null, locationDeps: DeviceLocationDeps | undefined): { place: string | null; ask?: string } {
  if (named && !isNearMeReference(named) && !/^(?:me|here|us|my\s+area)$/i.test(named)) return { place: named };
  const r = resolvePlaceOrHome(null, locationDeps);
  if (r.kind === 'home') return { place: r.home.label ?? `${r.home.lat!.toFixed(3)}, ${r.home.lng!.toFixed(3)}` };
  if (r.kind === 'ask') return { place: null, ask: r.prompt };
  return { place: named };
}

/** Replace "it / there / in front of it / about it" with the carried referent. */
function resolveReferences(clause: string, anchor: string | null): { text: string; replaced: boolean } {
  if (!anchor) return { text: clause, replaced: false };
  let replaced = false;
  let text = clause.replace(/\b(in\s+front\s+of|on\s+top\s+of|next\s+to|close\s+to|around|at|on|near|beside|behind|over|above|about|of|for|into|from|inside|outside|with)\s+(it|there|that|this|the\s+place|the\s+landmark)\b/gi, (_m, prep: string) => { replaced = true; return `${prep} ${anchor}`; });
  text = text.replace(/\bthere\b/gi, () => { replaced = true; return `at ${anchor}`; });
  return { text, replaced };
}

const MOVE_WORDS: Array<[RegExp, TraversalMove]> = [
  [/\b(?:land(?:s|ing|ed)?|touch(?:es|ing)?\s+down|drops?\s+(?:in|down)|arriv(?:es|ing))\b/i, 'landing'],
  [/\b(?:fl(?:y|ies|ying)|soar(?:s|ing)?|glid(?:es|ing))\b/i, 'flight'],
  [/\b(?:div(?:es|ing)|swoop(?:s|ing)?|plung(?:es|ing))\b/i, 'dive'],
  [/\b(?:swing(?:s|ing)?)\b/i, 'swing'],
  [/\b(?:bank(?:s|ing)?|turn(?:s|ing)?)\b/i, 'bank'],
  [/\b(?:launch(?:es|ing)?|jump(?:s|ing)?|leap(?:s|ing)?|tak(?:es|ing)\s+off)\b/i, 'launch'],
];

function parseMoves(text: string): TraversalMove[] {
  const found: TraversalMove[] = [];
  for (const [re, move] of MOVE_WORDS) if (re.test(text) && !found.includes(move)) found.push(move);
  return found.length ? found : ['flight'];
}

function cinematicSteps(landmark: string | null, place: string | null, hasScan: boolean, moves: TraversalMove[]): CompoundStep[] {
  const where = landmark ? `${landmark}${place && place !== landmark ? `, ${place}` : ''}` : (place ?? 'the scene');
  return [
    {
      id: 'source-rigged-character',
      description: 'Source a REAL rigged character asset (CC0) from the local render asset store — no placeholder figure.',
      status: 'ready',
      detail: `If none is on disk: propose the governed download of ${RIGGED_CHARACTER_SOURCES.map((s) => s.name).join(' or ')} — never automatic.`,
    },
    { id: 'animate', description: `Animate it: ${moves.join(' → ')} choreography, anchored at ${where}.`, status: 'ready' },
    {
      id: 'render-around-scan',
      description: `Render it around the ${hasScan ? 'scanned' : 'real'} geometry of ${where} through the Blender lane.`,
      status: hasScan ? 'pending-upstream' : 'blocked',
      detail: hasScan ? 'Waits for the scan step to produce real geometry.' : 'No scan clause names real geometry to render around.',
    },
  ];
}

/**
 * Plan a compound command, or return null when the transcript is not one.
 *
 * Null (→ every existing path runs unchanged) for: a question; a single clause; a split that has no
 * SHOW/SCAN clause (a plain "add a lead and build a site" stays with the existing multi-step planner);
 * or a split that leaves a clause no lane can own.
 */
export function planCompoundCommand(
  transcript: string,
  deps: { location?: DeviceLocationDeps; classify?: (text: string) => GovernedWorkflowRoute } = {},
): CompoundCommandPlan | null {
  const t = normalize(transcript);
  if (!t || isQuestionUtterance(t)) return null;
  const parts = splitCompoundClauses(t);
  if (parts.length < 2) return null;
  const classes = parts.map(classifyClauseVerb);
  // A "show" that shows no place is not a SHOW clause (see isGenuineShowClause): demote it,
  // so a longer instruction that merely contains "show the …" is not claimed as a compound
  // command. With no genuine SHOW/SCAN clause left, the null return below keeps every
  // existing path unchanged.
  for (let i = 0; i < parts.length; i += 1) {
    if (classes[i] === 'SHOW' && !isGenuineShowClause(parts[i])) classes[i] = 'OTHER';
  }
  if (!classes.some((c) => c === 'SHOW' || c === 'SCAN')) return null;
  // A security scan anywhere in the sentence keeps the whole turn on the authorization-gated scan lane.
  if (parts.some((p, i) => /^(?:3-?d\s+)?scan\b/i.test(p) && (classes[i] === 'OTHER' || SECURITY_SCAN.test(p)))) return null;
  // A clause that is itself a question ("… and should I bring an umbrella") means the utterance is a question.
  if (parts.some((p) => isQuestionUtterance(p))) return null;

  const carry: CarryState = { place: null, placeClause: null, landmark: null, landmarkClause: null, dataSubject: null, dataClause: null };
  const clauses: CompoundClause[] = [];

  for (let i = 0; i < parts.length; i += 1) {
    const clause = parts[i];
    const verbClass = classes[i];

    if (verbClass === 'SHOW') {
      const rest = clause.replace(SHOW_LEAD, '').replace(/^(?:me|us)\s+/i, '').trim();
      const isWeather = isLiveWeatherRequest(clause) || WEATHER_SUBJECT.test(rest);
      const happening = WHAT_IS_HAPPENING.test(clause);
      let named: string | null;
      if (isWeather || happening || /^(?:the\s+)?(?:live\s+)?(?:cameras?|flights?|traffic|satellites?|ships?|vessels?|quakes?|earthquakes?)\b/i.test(rest)) {
        named = placeAfterPreposition(rest);
      } else {
        named = cleanPlace(rest) || null;
      }
      if (named && PRONOUN.test(named)) named = carry.landmark ?? carry.place;
      // A SHOW of live data names a PLACE (or the weather / a "what's happening", both resolved
      // above). A "place" that is a whole clause of the speaker's own sentence — many words,
      // addressed to "you" — is not a place at all: it is the shred of a longer instruction the
      // splitter cut at ", and show" ("…tell me the final number, and show the arithmetic you
      // used to get it. Third, write a short poem…"). Planning a compound around that shred
      // turned one instruction into a plan card that executed nothing (4.3 re-gauntlet). The
      // utterance is not a compound command — return null and let the ordinary lanes own it whole.
      if (!isWeather && !happening && named) {
        const namedWords = named.split(/\s+/).filter(Boolean);
        if (namedWords.length > 6 || /\byou\b|\byour\b/i.test(named)) return null;
      }
      const resolvedPlace = resolvePlace(named, deps.location);
      const place = resolvedPlace.place;
      const dataSubject = isWeather ? `the weather in ${place ?? 'your area'}` : place ? `what is live in ${place} right now` : null;
      const lane: ClauseLane = isWeather ? 'live-weather' : 'live-gods-eye';
      const resolved = isWeather ? `show me the weather in ${place ?? 'my area'}` : happening ? `scan ${place ?? 'here'}` : `show me ${place ?? 'my area'}`;
      if (place) { carry.place = place; carry.placeClause = i; }
      carry.dataSubject = dataSubject; carry.dataClause = i;
      clauses.push({
        index: i, verbClass, lane, runPolicy: 'run-now-read-only', clause, resolved, place, landmark: null, dataSubject,
        consumesClause: null, route: 'question', askPrompt: resolvedPlace.ask,
        steps: [{ id: 'read-live', description: isWeather ? `Read the live weather for ${place ?? 'your location'}.` : `Open ${place ?? 'your location'} live on Ronin Atlas${happening ? ' with its live layers (flights, cameras, traffic)' : ''}.`, status: resolvedPlace.ask ? 'blocked' : 'ready' }],
        requiresConfirmation: false, readOnly: true,
        proposal: isWeather
          ? `Show the latest live weather for ${place ?? 'your location'} (read-only).`
          : `Show ${place ?? 'your location'} live on Ronin Atlas${happening ? ' with what is happening there now' : ''} (read-only).`,
      });
      continue;
    }

    if (verbClass === 'SCAN') {
      const rest = clause.replace(SCAN_LEAD, '').trim();
      let landmark: string | null = null;
      let place: string | null = carry.place;
      let ask: string | undefined;
      if (!rest || PRONOUN.test(rest)) {
        landmark = carry.landmark;
        if (!landmark && !place) {
          const r = resolvePlace(null, deps.location);
          place = r.place; ask = r.ask;
        }
      } else if (isNearMeReference(rest)) {
        const r = resolvePlace(rest, deps.location);
        place = r.place; ask = r.ask;
      } else {
        // "the Eiffel Tower in Paris" → landmark "Eiffel Tower", place "Paris".
        const inPlace = /^(.+?)\s+(?:in|at|near)\s+([A-Z].+)$/.exec(rest);
        const target = cleanPlace(inPlace ? inPlace[1] : rest).replace(/^the\s+/i, '');
        if (inPlace) place = cleanPlace(inPlace[2]);
        if (carry.place || inPlace) landmark = target;
        else place = target; // "scan Rome" with no prior place: the place IS the target
      }
      if (landmark && place && landmark.toLowerCase() === place.toLowerCase()) landmark = null;
      const subject = landmark ? `${titleCase(landmark)}${place ? `, ${place}` : ''}` : (place ?? 'your location');
      if (landmark) { carry.landmark = titleCase(landmark); carry.landmarkClause = i; }
      if (place && !carry.place) { carry.place = place; carry.placeClause = i; }
      if (!landmark && place) { carry.placeClause = i; }
      clauses.push({
        index: i, verbClass, lane: 'geometry-scan', runPolicy: 'run-now-local-reversible', clause,
        resolved: `scan ${subject}`, place, landmark: landmark ? titleCase(landmark) : null, dataSubject: null,
        consumesClause: null, route: 'world', askPrompt: ask,
        steps: [
          { id: 'resolve-place', description: `Geocode ${subject}.`, status: ask ? 'blocked' : 'ready' },
          { id: 'acquire-geometry', description: `Acquire REAL geometry of ${subject}: OpenStreetMap building footprints with measured/estimated heights through the governed geospatial lane (cached locally). No synthetic world generation.`, status: ask ? 'blocked' : 'ready' },
        ],
        requiresConfirmation: false, readOnly: true,
        proposal: `Scan ${subject}: pull its real building geometry (OpenStreetMap footprints and heights) — read-only, cached locally.`,
      });
      continue;
    }

    if (verbClass === 'MAKE') {
      const isCinematic = (CINEMATIC_NOUN.test(clause) || /^animate\b/i.test(clause)) && (CHARACTER_NOUN.test(clause) || /\bgame\b/i.test(clause));
      const isDesign = !isCinematic && DESIGN_NOUN.test(clause);
      // Which referent does "it" mean? A design "about it" means the DATA shown; a scene "in front of it" the landmark.
      const aboutData = /\babout\s+(?:it|that|this)\b/i.test(clause) && carry.dataSubject;
      const anchor = aboutData ? carry.dataSubject : (carry.landmark ?? carry.place);
      const anchorClause = aboutData ? carry.dataClause : (carry.landmark ? carry.landmarkClause : carry.placeClause);
      const { text: resolved, replaced } = resolveReferences(clause, anchor);
      const mentionsLandmark = Boolean(carry.landmark && resolved.toLowerCase().includes(carry.landmark.toLowerCase()));
      const consumesClause = replaced || mentionsLandmark ? anchorClause : (isDesign && carry.dataClause !== null ? carry.dataClause : null);
      const scanClause = clauses.find((c) => c.lane === 'geometry-scan' && (consumesClause === c.index));
      const gated = GATED_WORK.test(clause);
      if (isCinematic) {
        const moves = parseMoves(clause);
        clauses.push({
          index: i, verbClass, lane: 'generation-cinematic', runPolicy: gated ? 'gated' : 'build-first', clause, resolved,
          place: carry.place, landmark: carry.landmark, dataSubject: null, consumesClause, route: 'showcase', moves,
          steps: cinematicSteps(carry.landmark, carry.place, Boolean(scanClause), moves),
          requiresConfirmation: gated, readOnly: false,
          proposal: `Build the cutscene: source a real rigged CC0 character, animate it (${moves.join(' → ')}), and render it around ${scanClause ? `the scanned geometry of ${carry.landmark ?? carry.place}` : (carry.landmark ?? carry.place ?? 'the scene')} in Blender.`,
        });
      } else {
        const route: GovernedWorkflowRoute = isDesign ? 'create' : (() => {
          const r = deps.classify ? deps.classify(resolved) : 'create';
          return r === 'question' || r === 'conversation' || r === 'unknown' || r === 'research' || r === 'decision' ? 'create' : r;
        })();
        const localRoute = ['create', 'showcase', 'render', 'world', 'codegen', 'fabrication'].includes(route);
        const g = gated || !localRoute;
        clauses.push({
          index: i, verbClass, lane: isDesign ? 'generation-design' : 'generation', runPolicy: g ? 'gated' : 'build-first', clause, resolved,
          place: carry.place, landmark: carry.landmark, dataSubject: null, consumesClause, route,
          steps: [{ id: isDesign ? 'compose-design' : 'run-lane', description: isDesign && consumesClause !== null && clauses[consumesClause]?.dataSubject ? `Design it from the live data shown in step ${consumesClause + 1} (${clauses[consumesClause].dataSubject}).` : `Run the ${route} generation lane.`, status: consumesClause !== null ? 'pending-upstream' : 'ready' }],
          requiresConfirmation: g, readOnly: false,
          proposal: `${g ? 'Propose' : 'Start building'}: ${resolved}${consumesClause !== null && clauses[consumesClause]?.dataSubject ? ` — using the live data from step ${consumesClause + 1}` : ''}.`,
        });
      }
      continue;
    }

    // OTHER: an ordinary command clause → the existing router, with its own gates intact.
    const route = deps.classify ? deps.classify(clause) : 'unknown';
    if (route === 'conversation' || route === 'unknown') return null;
    const readOnly = route === 'question' || route === 'research' || route === 'decision';
    clauses.push({
      index: i, verbClass, lane: 'passthrough', runPolicy: readOnly ? 'run-now-read-only' : 'gated', clause, resolved: clause,
      place: carry.place, landmark: carry.landmark, dataSubject: null, consumesClause: null, route,
      steps: [{ id: 'run-lane', description: `Hand "${clause}" to the ${route} lane.`, status: readOnly ? 'ready' : 'gated' }],
      requiresConfirmation: !readOnly, readOnly,
      proposal: readOnly ? `Answer: ${clause} (read-only).` : `Propose: ${clause} — waits for your go-ahead.`,
    });
  }

  return { transcript: t, clauses };
}

/** Strip a clause down to the persisted spec (what the chain stores and the executor reads). */
export function compoundHopSpecOf(clause: CompoundClause): CompoundHopSpec {
  const { index: _i, requiresConfirmation: _r, readOnly: _o, proposal: _p, ...spec } = clause;
  return spec;
}

// ── Execution ────────────────────────────────────────────────────────────────

export interface CompoundScanEvidence {
  subject: string;
  latitude: number;
  longitude: number;
  provenance: string;
  live: boolean;
  buildingCount: number;
  measuredHeights: number;
  estimatedHeights: number;
  /** The footprint nearest the geocoded point (the landmark's own building when OSM names it). */
  anchor: { name: string | null; osmId: number; heightMeters: number; heightSource: string } | null;
  attribution: string;
  /** Photoreal 3D tiles (keyed) availability — reported, never pulled here. */
  photorealTiles: string;
}

export interface CompoundHopResult {
  spoken: string;
  executed: boolean;
  artifactId: string | null;
  /** A read-only answer to thread into the next hop as context. */
  answerText: string | null;
  godsEye?: GodsEyeDirective;
  liveWeatherReport?: LiveWeatherReport;
  scan?: CompoundScanEvidence;
  /** True when the chain must STOP here and wait (asked a question, or a gated step needs a yes). */
  halt?: boolean;
  /** A gated follow-up the operator must approve (e.g. a governed asset download). Never auto-run. */
  pendingGate?: { kind: 'asset-download'; sources: readonly RiggedCharacterSource[] } | { kind: 'confirm-route'; route: GovernedWorkflowRoute; transcript: string };
}

export interface CompoundExecContext {
  tenantId: string;
  userId?: string;
  conversationId?: string;
  /** The upstream artifact (the scan) this hop consumes, already evidence-gated by the chain runner. */
  activeArtifactId?: string;
  /** The upstream read-only answer (e.g. the weather) this hop consumes. */
  priorAnswerText?: string;
  /** True when the operator confirmed THIS hop (a gated hop only runs confirmed). */
  confirmed?: boolean;
}

export interface CompoundExecDeps {
  godsEyeHost: () => Promise<{ ready: boolean; url: string; reason?: string }>;
  fetchWeather: (text: string) => Promise<LiveWeatherResult>;
  geocode: (text: string) => Promise<{ name: string; latitude: number; longitude: number } | null>;
  acquireBuildings: (bbox: [number, number, number, number]) => Promise<GeospatialEvidence>;
  isFixturePlace: (lat: number, lon: number) => boolean;
  photorealTilesStatus: () => { available: boolean; reason: string };
  findRiggedCharacters: () => RenderAsset[];
  readArtifactPayload: (artifactId: string, tenantId: string) => unknown;
  persist: (input: { tenantId: string; kind: string; producedBy: string; payload: unknown; metadata?: Record<string, unknown> }) => string | null;
  /** Run an ordinary lane (create/codegen/…) through the real planner: plan → READY → execute. */
  runRoute: (route: GovernedWorkflowRoute, transcript: string, ctx: CompoundExecContext) => Promise<{ kind: 'READY' | 'ANSWER' | 'NEEDS' | 'NONE'; spoken: string; executed: boolean; artifactId: string | null }>;
  /** Whether the Blender hero_traversal worker can import a sealed character + environment (it cannot yet). */
  cinematicAssetImportSupported: () => boolean;
}

/** A ~340 m square around the scan target: the landmark and its immediate neighbours, never the city. */
function scanBbox(lat: number, lon: number): [number, number, number, number] {
  const dLat = 0.0015;
  const dLon = 0.0015 / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

function centroid(ring: Array<[number, number]>): [number, number] {
  let x = 0; let y = 0;
  for (const [lon, lat] of ring) { x += lon; y += lat; }
  return [x / Math.max(1, ring.length), y / Math.max(1, ring.length)];
}

function nearestBuilding(geo: BuildingGeoJson, lat: number, lon: number, landmark: string | null): CompoundScanEvidence['anchor'] {
  const features = Array.isArray(geo?.features) ? geo.features : [];
  if (!features.length) return null;
  const want = landmark ? landmark.toLowerCase() : null;
  const named = want ? features.find((f) => String(f.properties?.name ?? '').toLowerCase().includes(want)) : undefined;
  let best = named;
  if (!best) {
    let bestD = Infinity;
    for (const f of features) {
      const ring = f.geometry?.coordinates?.[0] ?? [];
      const [cx, cy] = centroid(ring);
      const d = (cx - lon) ** 2 + (cy - lat) ** 2;
      if (d < bestD) { bestD = d; best = f; }
    }
  }
  if (!best) return null;
  return { name: best.properties?.name ?? null, osmId: best.properties?.osm_id ?? 0, heightMeters: best.properties?.heightMeters ?? 0, heightSource: String(best.properties?.heightSource ?? 'unknown') };
}

/** A validated traversal plan that ENDS on the parsed action at the landmark anchor (origin = anchor). */
export function cutsceneTraversalPlan(title: string, moves: TraversalMove[]): HeroTraversalPlan {
  const final: TraversalMove = moves.includes('landing') ? 'landing' : moves[moves.length - 1] ?? 'flight';
  const approach: TraversalMove[] = moves.filter((m) => m !== final);
  const frames = 120;
  const keys: HeroTraversalPlan['trajectory'] = [
    { frame: 1, position: [-40, -60, 45], move: approach[0] ?? 'flight', pitchDeg: -12 },
    { frame: 40, position: [-18, -30, 28], move: approach[1] ?? (final === 'landing' ? 'dive' : 'flight'), pitchDeg: -24 },
    { frame: 80, position: [-4, -10, 8], move: approach[2] ?? 'flight', pitchDeg: -6 },
    // The anchor: the ground in front of the scanned landmark (scene origin = landmark front).
    { frame: frames, position: [0, -6, 0], move: final, pitchDeg: 0 },
  ];
  return validateHeroTraversalPlan({
    title: title.slice(0, 120), width: 1280, height: 720, fps: 24, frames,
    trajectory: keys,
    shots: [
      { startFrame: 1, endFrame: 40, mode: 'aerial', lensMm: 35, distance: 22 },
      { startFrame: 41, endFrame: 90, mode: 'pursuit', lensMm: 40, distance: 10 },
      { startFrame: 91, endFrame: frames, mode: 'close', lensMm: 50, distance: 5 },
    ],
    cape: { enabled: false, windStrength: 4, quality: 4 },
    city: { blocks: 4, traffic: 0, seed: 1 },
  });
}

/** Run ONE compound clause through its real lane. Honest at every branch; never fabricates. */
export async function executeCompoundHop(spec: CompoundHopSpec, ctx: CompoundExecContext, deps: CompoundExecDeps): Promise<CompoundHopResult> {
  if (spec.askPrompt) {
    return { spoken: spec.askPrompt, executed: false, artifactId: null, answerText: null, halt: true };
  }

  // ── SHOW: latest live data ──
  if (spec.lane === 'live-weather') {
    try {
      const w = await deps.fetchWeather(spec.resolved);
      return { spoken: w.answer, executed: false, artifactId: null, answerText: `${spec.dataSubject ?? 'Live weather'}: ${w.answer}`, liveWeatherReport: w.report };
    } catch (error) {
      const why = (error as Error)?.message ?? 'unknown error';
      return { spoken: `I could not read live weather for ${spec.place ?? 'that place'} (${why}). Nothing was guessed.`, executed: false, artifactId: null, answerText: null };
    }
  }
  if (spec.lane === 'live-gods-eye') {
    const intent = parseGodsEyeIntent(spec.resolved, null);
    const commands = intent?.commands ?? (spec.place ? [{ tool: 'fly_to_location', args: { query: spec.place } }] : []);
    const host = await deps.godsEyeHost().catch((e: Error) => ({ ready: false, url: '', reason: e?.message ?? 'unavailable' }));
    const godsEye: GodsEyeDirective = { url: host.url, ready: host.ready, kind: intent?.kind ?? 'show', place: spec.place, commands, reason: host.reason };
    const spoken = host.ready
      ? `Here is ${spec.place ?? 'your location'} live on Ronin Atlas.`
      : `Ronin Atlas is not available right now (${host.reason ?? 'not running'}), so I could not show ${spec.place ?? 'that place'} live.`;
    return { spoken, executed: false, artifactId: null, answerText: host.ready ? `Live view of ${spec.place} on Ronin Atlas.` : null, godsEye };
  }

  // ── SCAN: real geometry acquisition ──
  if (spec.lane === 'geometry-scan') {
    const subject = spec.landmark ? `${spec.landmark}${spec.place ? `, ${spec.place}` : ''}` : (spec.place ?? '');
    const point = subject ? await deps.geocode(subject).catch(() => null) : null;
    if (!point) {
      return { spoken: `I could not locate ${subject || 'that place'} to scan (no geocoder result — Online Mode may be off). No geometry was faked.`, executed: false, artifactId: null, answerText: null };
    }
    const evidence = await deps.acquireBuildings(scanBbox(point.latitude, point.longitude));
    const realGeometry = evidence.provenance === 'LIVE_OSM' || evidence.provenance === 'CACHED_OSM' || deps.isFixturePlace(point.latitude, point.longitude);
    if (!realGeometry) {
      const why = evidence.routedThroughGate ? `the live OpenStreetMap pull failed (${evidence.reason})` : 'Online Mode is off';
      return { spoken: `I could not pull real geometry for ${subject} — ${why}. I will not substitute a sample or a synthetic model and call it ${subject}.`, executed: false, artifactId: null, answerText: null };
    }
    const geo = evidence.geojson as unknown as BuildingGeoJson;
    const features = Array.isArray(geo?.features) ? geo.features : [];
    if (!features.length) {
      return { spoken: `I reached ${subject} but OpenStreetMap has no building footprints there to scan.`, executed: false, artifactId: null, answerText: null };
    }
    const measured = features.filter((f) => f.properties?.heightSource === 'measured').length;
    const tiles = deps.photorealTilesStatus();
    const scan: CompoundScanEvidence = {
      subject, latitude: point.latitude, longitude: point.longitude, provenance: evidence.provenance, live: evidence.live,
      buildingCount: features.length, measuredHeights: measured, estimatedHeights: features.length - measured,
      anchor: nearestBuilding(geo, point.latitude, point.longitude, spec.landmark), attribution: evidence.attribution,
      photorealTiles: tiles.available ? 'photoreal 3D tiles key present (not pulled by this step)' : `photoreal 3D tiles unavailable: ${tiles.reason}`,
    };
    const artifactId = deps.persist({
      tenantId: ctx.tenantId, kind: 'evidence_packet', producedBy: 'evidence',
      payload: { type: 'geometry-scan', scan, geojson: geo },
      metadata: { title: `Geometry scan · ${subject}`, lane: 'geometry-scan', provenance: evidence.provenance },
    });
    const anchorNote = scan.anchor ? ` Anchor footprint: ${scan.anchor.name ?? `OSM ${scan.anchor.osmId}`} (${Math.round(scan.anchor.heightMeters)} m, ${scan.anchor.heightSource}).` : '';
    const spoken = `Scanned ${subject}: ${scan.buildingCount} real OpenStreetMap building footprints (${measured} measured heights, ${scan.estimatedHeights} estimated) from ${evidence.provenance === 'LIVE_OSM' ? 'a live pull' : evidence.provenance === 'CACHED_OSM' ? 'the local tile cache' : 'the committed sample of this exact place'}.${anchorNote} This is footprint massing, not a photogrammetry mesh.`;
    return { spoken, executed: Boolean(artifactId), artifactId, answerText: null, scan };
  }

  // ── MAKE: generation ──
  if (spec.lane === 'generation-cinematic') {
    const moves = spec.moves?.length ? spec.moves : ['flight' as TraversalMove];
    const upstream = ctx.activeArtifactId ? deps.readArtifactPayload(ctx.activeArtifactId, ctx.tenantId) as { type?: string; scan?: CompoundScanEvidence } | null : null;
    const scan = upstream?.type === 'geometry-scan' ? upstream.scan ?? null : null;
    const anchor = scan?.subject ?? spec.landmark ?? spec.place ?? 'the scene';
    const plan = cutsceneTraversalPlan(`Cutscene · ${anchor}`, moves);
    const riggedOnDisk = deps.findRiggedCharacters();
    const character = riggedOnDisk[0] ?? null;
    const importSupported = deps.cinematicAssetImportSupported();
    const renderBlocker = !scan
      ? 'no real scanned geometry was handed to this step'
      : !character
        ? 'no rigged character is on disk yet'
        : !importSupported
          ? 'the Blender hero_traversal worker verifies sealed assets but does not import them yet (it renders its procedural qualification figure and a procedural city) — rendering now would show a stand-in, not this character at this landmark'
          : null;
    const production = {
      type: 'cinematic-production-plan',
      request: spec.resolved,
      anchor: scan ? { subject: scan.subject, latitude: scan.latitude, longitude: scan.longitude, footprint: scan.anchor, scanArtifactId: ctx.activeArtifactId ?? null } : null,
      character: character
        ? { status: 'on-disk', assetId: character.id, name: character.name, path: character.sourcePath, license: character.license }
        : { status: 'missing', proposedSources: RIGGED_CHARACTER_SOURCES },
      choreography: { moves, plan },
      render: { lane: 'blender:hero_traversal', status: renderBlocker ? 'blocked' : 'ready', blocker: renderBlocker },
    };
    const artifactId = deps.persist({
      tenantId: ctx.tenantId, kind: 'titan_media', producedBy: 'titan', payload: production,
      metadata: { title: `Cutscene plan · ${anchor}`, lane: 'generation-cinematic', rendered: false },
    });
    const parts: string[] = [
      `Started the cutscene build at ${anchor}: a validated ${plan.frames}-frame ${moves.join(' → ')} choreography ending in front of it${scan ? ', anchored on the scanned footprint' : ''}.`,
    ];
    if (character) parts.push(`Character: ${character.name} (${character.license ?? 'licence on record'}), rigged, from the local asset store.`);
    else parts.push(`No rigged character is on disk, so I did not substitute a placeholder. Sourcing one needs a governed download you approve: ${RIGGED_CHARACTER_SOURCES.map((s) => `${s.name} (${s.license})`).join(' or ')}, fetched with the aaa-render-sources fetcher and ingested as a rigged character. That download is not a voice action yet, and I did not download anything.`);
    if (renderBlocker) parts.push(`Render not started: ${renderBlocker}. No video was produced.`);
    return {
      spoken: parts.join(' '), executed: false, artifactId, answerText: null,
      halt: !character,
      pendingGate: character ? undefined : { kind: 'asset-download', sources: RIGGED_CHARACTER_SOURCES },
    };
  }

  if (spec.lane === 'generation-design' || spec.lane === 'generation' || spec.lane === 'passthrough') {
    if (spec.runPolicy === 'gated' && !ctx.confirmed) {
      return { spoken: `${spec.resolved} needs your go-ahead before it runs.`, executed: false, artifactId: null, answerText: null, halt: true, pendingGate: { kind: 'confirm-route', route: spec.route, transcript: spec.resolved } };
    }
    // A design built on live data carries that data into the brief ("a poster about it" → the real weather).
    const data = ctx.priorAnswerText ? String(ctx.priorAnswerText).replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    const transcript = data && spec.consumesClause !== null ? `${spec.resolved}. Use this live data: ${data}` : spec.resolved;
    const r = await deps.runRoute(spec.route, transcript, ctx);
    if (r.kind === 'NEEDS') return { spoken: r.spoken, executed: false, artifactId: null, answerText: null, halt: true };
    if (r.kind === 'NONE') return { spoken: `No Solomon engine handles: "${spec.resolved}".`, executed: false, artifactId: null, answerText: null };
    return { spoken: r.spoken, executed: r.executed, artifactId: r.artifactId, answerText: r.kind === 'ANSWER' ? r.spoken : null };
  }

  return { spoken: `No lane handles: "${spec.clause}".`, executed: false, artifactId: null, answerText: null };
}

/** The real implementations. Loaded lazily so planning (and the tests) never pull the egress/render stack. */
export async function defaultCompoundExecDeps(runRoute: CompoundExecDeps['runRoute']): Promise<CompoundExecDeps> {
  const [{ ensureGodsEyeRunning }, { fetchLiveWeather }, world, { isWorldFixturePlace }, { google3dTilesLiveStatus }, store, substrate] = await Promise.all([
    import('./gods-eye-host.js'),
    import('./live-weather-engine.js'),
    import('./world-scene-lane.js'),
    import('./gods-eye-world-fixture.js'),
    import('./google-3d-tiles.js'),
    import('./render-asset-store.js'),
    import('../storage/artifact-substrate.js'),
  ]);
  const worldDeps = world.defaultWorldSceneDeps();
  return {
    godsEyeHost: () => ensureGodsEyeRunning(),
    fetchWeather: (text) => fetchLiveWeather(text),
    geocode: (text) => worldDeps.geocode(text),
    acquireBuildings: (bbox) => worldDeps.acquireBuildings(bbox, worldDeps.buildingsFixture),
    isFixturePlace: (lat, lon) => isWorldFixturePlace(lat, lon),
    photorealTilesStatus: () => { const s = google3dTilesLiveStatus(); return { available: s.available, reason: s.reason }; },
    findRiggedCharacters: () => store.findAssets({ category: 'character' }).filter((a) =>
      (a.format === 'glb' || a.format === 'gltf') && Boolean(a.sourcePath)
      && (a.tags.some((t) => /^(?:rigged|animated|armature)$/i.test(t)) || a.meta?.rigged === true)),
    readArtifactPayload: (id, tenantId) => substrate.getArtifact(id, tenantId)?.payload ?? null,
    persist: (input) => { try { return substrate.putArtifact(input); } catch { return null; } },
    runRoute,
    cinematicAssetImportSupported: () => false,
  };
}
