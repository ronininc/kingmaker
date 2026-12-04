// CODEGEN -> SCENE SPEC — the script, written from what was actually said.
//
// This is CodeGen's half of the media loop: turn a spoken request into the typed
// SceneSpec that Fabrication builds controls from and Titan renders.
//
// ── THE DISCIPLINE THAT MATTERS HERE ─────────────────────────────────────────
//
// The site-spec work already learned this the expensive way: an archetype with a
// hardcoded palette will happily discard what the operator actually asked for,
// and nobody notices because the output still looks deliberate. So every value
// carries provenance:
//
//   SPOKEN   the operator said it. NEVER overwritten by a later default.
//   DERIVED  inferred from something they said ("noir" -> a low key light).
//   DEFAULT  filler. Nothing in the request implied it.
//
// That distinction is the product. It is what lets the operator see that
// "make it colder" changed the light and did not quietly reset their camera.
//
// ── DETERMINISTIC FIRST, AND HONEST ABOUT THE REST ───────────────────────────
//
// Parsing is deterministic: a phrase table, matched against the request. It runs
// in microseconds, it is inspectable, and it cannot hallucinate a value that was
// never said. What it CANNOT do is understand a request it has no phrase for —
// and in that case it marks the value DEFAULT rather than guessing, so the gap
// is visible instead of disguised as a decision.

import type { SceneSpec, SceneParameter } from './media-production-orchestrator.js';

export interface SceneSpecDraft {
  spec: SceneSpec;
  /** Phrases that were understood, so the operator can see what was heard. */
  matched: Array<{ phrase: string; setParameter: string; to: number | string }>;
  /** Stated in plain words: what the request did not determine. */
  unresolved: string[];
}

type Rule = {
  /** Matched against the lowercased request. */
  test: RegExp;
  parameter: string;
  value: number | string;
  /** The phrase to show the operator, extracted from the match. */
  label?: string;
};

// ── The phrase table ─────────────────────────────────────────────────────────
// Ordered: later rules win, so a more specific phrase can override a general one.

const CAMERA_RULES: Rule[] = [
  { test: /\b(?:wide|establishing|far|distant|pull(?:ed)? back|from afar)\b/i, parameter: 'camera_distance', value: 22 },
  { test: /\b(?:medium shot|mid shot|waist)\b/i, parameter: 'camera_distance', value: 11 },
  { test: /\b(?:close|closer|tight|intimate|close[- ]?up)\b/i, parameter: 'camera_distance', value: 4.5 },
  { test: /\b(?:extreme close|macro|very close)\b/i, parameter: 'camera_distance', value: 2.2 },
];

const HEIGHT_RULES: Rule[] = [
  { test: /\b(?:low angle|from below|looking up|worm'?s eye)\b/i, parameter: 'camera_height', value: 0.6 },
  { test: /\b(?:eye level|straight on)\b/i, parameter: 'camera_height', value: 1.7 },
  { test: /\b(?:high angle|from above|looking down|overhead|bird'?s eye|top down)\b/i, parameter: 'camera_height', value: 8 },
];

const LIGHT_RULES: Rule[] = [
  { test: /\b(?:dark|moody|noir|shadowy|dim|night|midnight)\b/i, parameter: 'key_intensity', value: 380 },
  { test: /\b(?:overcast|grey|gray|muted|soft light)\b/i, parameter: 'key_intensity', value: 900 },
  { test: /\b(?:bright|sunny|daylight|harsh|blazing|noon)\b/i, parameter: 'key_intensity', value: 3200 },
  { test: /\b(?:golden hour|sunset|sunrise|dusk|dawn)\b/i, parameter: 'key_intensity', value: 1400 },
];

const COLOUR_RULES: Rule[] = [
  { test: /\b(?:neon|cyberpunk|synthwave)\b/i, parameter: 'rim_colour', value: '#f20638' },
  { test: /\b(?:cold|cool|blue|icy|clinical|steel)\b/i, parameter: 'rim_colour', value: '#38bdf8' },
  { test: /\b(?:warm|amber|golden|orange|firelight)\b/i, parameter: 'rim_colour', value: '#f59e0b' },
  { test: /\b(?:green|toxic|sickly|emerald)\b/i, parameter: 'rim_colour', value: '#22c55e' },
  { test: /\b(?:purple|violet|magenta)\b/i, parameter: 'rim_colour', value: '#a855f7' },
  { test: /\b(?:golden hour|sunset|sunrise|dusk|dawn)\b/i, parameter: 'rim_colour', value: '#fb923c' },
];

const SURFACE_RULES: Rule[] = [
  { test: /\b(?:snow|snowy|ice|frozen|blizzard)\b/i, parameter: 'surface', value: 'snow' },
  { test: /\b(?:sand|desert|dune|beach)\b/i, parameter: 'surface', value: 'sand' },
  { test: /\b(?:cobble|cobblestone|old town|alley)\b/i, parameter: 'surface', value: 'cobblestone' },
  { test: /\b(?:concrete|brutalist|car park|warehouse|industrial)\b/i, parameter: 'surface', value: 'dry concrete' },
  { test: /\b(?:grass|meadow|field|lawn)\b/i, parameter: 'surface', value: 'grass' },
];

export const SURFACE_OPTIONS = ['wet asphalt', 'dry concrete', 'cobblestone', 'snow', 'sand', 'grass'];

/**
 * Wetness is a STATE a surface is in, not a surface. Modelling it as one made
 * "a rain-slick alley" self-defeating: "rain-slick" set the surface to wet
 * asphalt and "alley" then overwrote it with cobblestone, silently discarding
 * the rain. Two facts about a scene must not compete for one field.
 */
const WETNESS_RULES: Rule[] = [
  { test: /\b(?:rain|wet|rain[- ]?slick|storm|downpour|puddles?|drizzle|damp)/i, parameter: 'wetness', value: 0.85 },
  { test: /\b(?:dry|arid|parched|dusty)\b/i, parameter: 'wetness', value: 0.0 },
];

const ALL_RULES = [...CAMERA_RULES, ...HEIGHT_RULES, ...LIGHT_RULES, ...COLOUR_RULES, ...SURFACE_RULES, ...WETNESS_RULES];

/** Every parameter, with the bounds Fabrication needs to build a real control. */
function baseParameters(): SceneParameter[] {
  return [
    { id: 'camera_distance', label: 'Camera distance', kind: 'NUMBER', value: 11, stage: 'CAMERA', min: 1.5, max: 45, step: 0.1, spokenAliases: ['closer', 'further back', 'pull back', 'wider', 'tighter'] },
    { id: 'camera_height', label: 'Camera height', kind: 'NUMBER', value: 1.7, stage: 'CAMERA', min: 0.2, max: 20, step: 0.1, spokenAliases: ['lower', 'higher', 'from below', 'from above'] },
    { id: 'key_intensity', label: 'Key light', kind: 'NUMBER', value: 1200, stage: 'LIGHTING', min: 0, max: 5000, step: 25, spokenAliases: ['brighter', 'darker', 'moodier'] },
    { id: 'rim_colour', label: 'Rim colour', kind: 'COLOR', value: '#cbd5e1', stage: 'LIGHTING', spokenAliases: ['warmer', 'colder', 'more neon'] },
    { id: 'surface', label: 'Ground surface', kind: 'CHOICE', value: 'dry concrete', stage: 'MATERIAL', options: SURFACE_OPTIONS, spokenAliases: ['ground', 'floor', 'street'] },
    { id: 'fog', label: 'Atmosphere', kind: 'NUMBER', value: 0.15, stage: 'MATERIAL', min: 0, max: 1, step: 0.01, spokenAliases: ['foggy', 'hazy', 'clear'] },
    { id: 'wetness', label: 'Wetness', kind: 'NUMBER', value: 0, stage: 'MATERIAL', min: 0, max: 1, step: 0.01, spokenAliases: ['wet', 'rain-slick', 'dry'] },
  ];
}

/** Which parameters a request must actually determine before it is well specified. */
const SIGNIFICANT = ['camera_distance', 'key_intensity', 'rim_colour', 'surface'];

/**
 * Write the scene script from the request. Deterministic: no model is consulted,
 * so this cannot invent a value the operator never asked for. Values the request
 * does not determine stay DEFAULT and are named in `unresolved`, because a gap
 * the operator can see is worth more than a plausible guess they cannot.
 */
export function writeSceneSpec(request: string, options: { carriedConstraints?: Array<{ parameterId: string; value: number | string }> } = {}): SceneSpecDraft {
  const text = String(request ?? '').trim();
  const parameters = baseParameters();
  const provenance: SceneSpec['provenance'] = {};
  for (const p of parameters) provenance[p.id] = 'DEFAULT';
  const matched: SceneSpecDraft['matched'] = [];

  const set = (id: string, value: number | string, source: 'SPOKEN' | 'DERIVED', phrase?: string) => {
    const p = parameters.find((x) => x.id === id);
    if (!p) return;
    // A SPOKEN value is never downgraded — this is the rule the site work was
    // built to enforce and the reason provenance exists at all.
    if (provenance[id] === 'SPOKEN' && source !== 'SPOKEN') return;
    p.value = value;
    provenance[id] = source;
    if (phrase) matched.push({ phrase, setParameter: id, to: value });
  };

  for (const rule of ALL_RULES) {
    const hit = rule.test.exec(text);
    if (!hit) continue;
    // The operator SAID the phrase; the parameter value is DERIVED from it. The
    // phrase is what gets shown back, so they can see what was heard.
    set(rule.parameter, rule.value, 'DERIVED', hit[0]);
  }

  // Carried decisions from a previous session outrank anything inferred here:
  // the operator settled these deliberately and re-deriving them would undo
  // work they already did.
  for (const c of options.carriedConstraints ?? []) {
    const p = parameters.find((x) => x.id === c.parameterId);
    if (!p) continue;
    p.value = c.value;
    provenance[c.parameterId] = 'SPOKEN';
  }

  const unresolved = SIGNIFICANT
    .filter((id) => provenance[id] === 'DEFAULT')
    .map((id) => {
      const p = parameters.find((x) => x.id === id)!;
      return `${p.label} — nothing in the request implied a value, so it is at its default (${p.value}). Say what you want and it will change.`;
    });

  const beats = deriveBeats(text);
  return {
    spec: {
      title: deriveTitle(text),
      logline: text || 'No request was given.',
      beats,
      parameters,
      provenance,
    },
    matched,
    unresolved,
  };
}

function deriveTitle(text: string): string {
  const cleaned = text.replace(/^(?:make|build|render|give me|show me|create|i want)\s+(?:me\s+)?(?:an?\s+)?/i, '').trim();
  if (!cleaned) return 'Untitled scene';
  const first = cleaned.split(/[.,;]/)[0]!.trim();
  const title = first.length > 70 ? `${first.slice(0, 67)}...` : first;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/**
 * Beats come from the request's own clauses. Deliberately NOT invented: a scene
 * described in one clause gets one beat, because manufacturing three would be
 * putting words in the operator's mouth and they would then have to argue with
 * a story they never asked for.
 */
function deriveBeats(text: string): string[] {
  return text
    .split(/(?:,|\.|;| then | and then )/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 8)
    .slice(0, 8)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1));
}
