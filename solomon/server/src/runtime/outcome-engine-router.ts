// OUTCOME → ENGINE ROUTER — decide WHICH engines wake for a media turn, and enforce the
// GOD'S EYE ⊕ WORLD-GEN switch (never two world sources for one job).
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
// The canonical media pipeline (canonical-media-pipeline.ts) currently fires most stages
// unconditionally: generateGameWorld ALWAYS runs (buildScene), and God's Eye evidence only
// runs when a caller hands in request.geo. So on a real-world subject the system can end up
// paying for BOTH world sources — the synthetic generator AND the real geospatial pull — for
// one "what does the world look like" slot. On an 8 GB box that redundancy, multiplied across
// every stage firing every turn, is the difference between "runs" and "can't keep up".
//
// This module is the pure decision layer that fixes both:
//   1. It classifies the OUTCOME the operator actually asked for (a reel? a still? a playable
//      world? an investigation?), and from that decides which relay stages wake and which stay
//      DARK. Not every engine on every turn — only the chain the outcome needs.
//   2. It resolves the world source as an EXCLUSIVE OR: a real place → God's Eye (real ground
//      truth); an invented subject → the synthetic generator. Never both. Blender always adds
//      the originality on top of whichever base wins.
//
// ── DOCTRINE ─────────────────────────────────────────────────────────────────
// Pure and deterministic (no I/O, no clock, no network) — a routing prior, exactly like
// runtime-engine-ensemble.ts. It decides; the adapters downstream execute and prove. It never
// fabricates geo: when a real place is detected but no bbox has been resolved yet, it says so
// (needsGeoResolve) and leaves the resolve-or-fall-back call to the caller, rather than pulling
// a made-up location. (prove-before-speak / fails-closed-on-missing-proof.)

import type { MediaIntent } from './media-intent.js';

/** The media-relay engines this router routes over. Distinct from KnowledgeEngineId: it names
 *  the two world SOURCES (gods-eye / world-gen) separately, which is the whole point of the XOR. */
export type RelayEngine =
  | 'conductor'
  | 'gods-eye'
  | 'world-gen'
  | 'blender'
  | 'godot'
  | 'ltx'
  | 'openaleph'
  | 'evidence'
  | 'fabrication'  // CAD geometry, materials, tolerance, the assembly tree (BOM)
  | 'codegen'      // real software — the on-screen UI, or a whole program built live
  | 'sandbox';     // admission gate: generated code is contained before it renders

export type MediaOutcome =
  | 'REAL_WORLD_REEL'    // motion of a real place → Ronin Atlas base
  | 'IMAGINED_SCENE'     // motion of an invented subject → synthetic base
  | 'INTERACTIVE_WORLD'  // Godot stays LIVE; no video render, no neural finish
  | 'BUILDABLE_DEVICE'   // a multi-part product/device rendered CAD-style, inspectable and pick-apart
  | 'BUILDABLE_SOFTWARE' // a program/dashboard built live, each component rendered as it assembles
  | 'STILL_IMAGE'        // single frame → image lane; no Godot, no round-trip
  | 'MODEL_3D'           // a single .glb mesh → Blender only
  | 'INVESTIGATION';     // documents/entities → OpenAleph + Evidence; media dark

/** Exclusive world source. NONE = the outcome needs no world base (a still, a bracket, a case). */
export type WorldSource = 'GODS_EYE' | 'WORLD_GEN' | 'NONE';

export interface RouteOptions {
  /** Full utterance, if richer than intent.subject — sharpens place/interaction/investigation cues. */
  transcript?: string;
  /** The caller has ALREADY resolved a real bounding box (God's Eye can fire this turn). */
  hasGeoBbox?: boolean;
  /** Operator explicitly wants to explore/walk/play the world rather than watch a clip. */
  interactiveRequested?: boolean;
  /** Force the investigation lane (e.g. router upstream already classified a research turn). */
  investigation?: boolean;
  /** If a real place is detected but unresolved, fall back to synthetic rather than stalling. Default true. */
  fallbackWorldGenIfUnresolved?: boolean;
}

export interface EngineActivationPlan {
  outcome: MediaOutcome;
  worldSource: WorldSource;
  /** GODS_EYE chosen but no bbox yet → caller must geocode (resolvePlace) or accept the fallback. */
  needsGeoResolve: boolean;
  stages: {
    evidence: boolean;      // Ronin Atlas geospatial pull OR OpenAleph/scene-context/reference evidence
    sceneGraph: boolean;    // generateGameWorld (the synthetic world source)
    roundTrip: boolean;     // Blender ⇄ Godot bake (geometry)
    videoRender: boolean;   // Godot Movie Maker → h264 mp4
    neuralFinish: boolean;  // LTX finish is ELIGIBLE (downstream still gates on materialized weights)
    interactive: boolean;   // Godot stays LIVE — mutually exclusive with videoRender
    fabrication?: boolean;  // Fabrication owns CAD geometry + the assembly/BOM tree (buildable device)
    codegen?: boolean;      // CodeGen builds real software (a live program, or a device's screen UI)
  };
  /** Engines that should wake this turn. */
  wake: RelayEngine[];
  /** Engines explicitly held DARK this turn (the anti-bloat record — what we did NOT spin up). */
  dark: RelayEngine[];
  /** Human-readable decisions, threaded into the evidence seal so the choice is auditable. */
  rationale: string[];
}

// ── PLACE DETECTION (deterministic prior; a geocoder proves it later) ─────────
const LOCATIVE_PROPER = /\b(?:in|at|near|around|over|through|across|on|above)\s+(?:the\s+)?([A-Z][\w'’.-]+(?:\s+(?:of\s+|the\s+)?[A-Z][\w'’.-]+){0,3})\b/;
const LATLONG = /\b-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/;
const EGOCENTRIC_PLACE = /\b(?:near me|my location|nearby|current location|around here|this address|where i am)\b/i;
const PLACE_LEXICON = /\b(?:street|avenue|boulevard|downtown|skyline|airport|harbou?r|bridge|highway|freeway|neighbou?rhood|district|coastline|intersection|zip\s?code|postcode)\b/i;
// "map" is a place request only as an ACTION ("map downtown Mesa", "can you map out the canyon") or as
// "a map of/for X". As a compound noun it names a thing: "what is a shadow map in real-time rendering"
// and "how does a normal map work" were routed to the 3-D OpenStreetMap world builder (measured 2026-09-27).
export const MAP_AS_ACTION = /(?:^|[.,;:!?]\s*|\b(?:please|you|to|and|then|me|us|lets|let's|can|could|would|will)\s+)map\b|\bmap\s+(?:of|for|around|out)\b/i;
const MAP_INTENT_OTHER = /\b(?:directions?|navigate|satellite|terrain|aerial|street\s?view|drone\s?over)\b/i;
const MAP_INTENT = { test: (t: string) => MAP_AS_ACTION.test(t) || MAP_INTENT_OTHER.test(t) };

// TYPED/STT REALITY: transcripts and typed commands are usually LOWERCASE, so a capital-letter proper-
// noun gate can never see "show me london" — an observed routing failure. The direct-object rule below
// captures a SHORT view-verb utterance's trailing object ("show me london", "render tokyo downtown")
// case-insensitively; the geocoder remains the authority (a false positive geocode-misses and the lane
// answers honestly — no fabricated location is ever emitted). UI/data nouns are screened out so surface
// and data asks ("show me the dashboard", "show me the sales numbers") never read as places.
const DIRECT_PLACE_OBJECT = /^(?:show|render|build|construct|model|visuali[sz]e|explore|view|see)\s+(?:me\s+|us\s+)?(?:the\s+)?([a-z][a-z'’.-]{2,}(?:\s+[a-z'’.-]{2,}){0,2})$/i;
// The stop-screen carries the operator's ACTUAL vocabulary — UI surfaces, business data, documents,
// and time words — so "show me the pipeline", "walk me through the proposal", and "sales in q3" can
// never read as places. (Both loose rules run this screen; the geocoder stays the final authority for
// everything that passes.)
const NON_PLACE_OBJECT = /\b(?:folders?|files?|desktop|downloads|zip|accounts?|blender|godot|comfyui|openart|dashboard|board|console|evidence|crm|codegen|titan|fabrication|settings|orb|screen|task|tasks|status|sales|revenue|numbers?|report|reports|email|emails|ticket|tickets|code|render|globe|map|menu|list|feed|activity|sources?|calendar|schedule|appointments?|pipeline|inventory|pricing|prices?|invoices?|leads?|customers?|orders?|payroll|margins?|proposals?|contracts?|plans?|process|onboarding|meetings?|budgets?|backlog|briefing|library|workflow|steps?|options?|details?|data|results?|twin|twins|digital|model|models|engine|engines|hud|cockpit|poster|logo|flyer|design|weather|wether|wheather|forecast|forcast|temperature|morning|afternoon|evening|night|today|tomorrow|week|month|quarter|year|q[1-4]|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
const LOCATIVE_ANYCASE = /\b(?:in|at|near|around|over|through|across|above)\s+(?:the\s+)?([a-z][\w'’.-]+(?:\s+[\w'’.-]+){0,3})\b/i;

/** Deterministic heuristic: does the subject name a REAL place? Returns the triggering signal so the
 *  decision is explainable. A false positive fails safe — it triggers a geocode that either resolves
 *  (accurate) or misses and falls back to synthetic (no fabricated location is ever emitted). */
export function subjectReferencesRealPlace(text: string): { real: boolean; signal: string } {
  const t = String(text || '');
  if (LATLONG.test(t)) return { real: true, signal: 'explicit lat/long' };
  if (EGOCENTRIC_PLACE.test(t)) return { real: true, signal: 'egocentric location ("near me")' };
  if (MAP_INTENT.test(t)) return { real: true, signal: 'map/aerial intent' };
  const m = LOCATIVE_PROPER.exec(t);
  // The word right after the name counts too: "in the Backups folder", "in the Finance account" name a container, not a place.
  const nextWord = m ? (/^\s+([a-z][\w'’-]*)/i.exec(t.slice(m.index + m[0].length))?.[1] ?? '') : '';
  if (m && !NON_PLACE_OBJECT.test(m[1]) && !NON_PLACE_OBJECT.test(nextWord)) return { real: true, signal: `locative proper noun ("${m[1].slice(0, 40)}")` };
  if (PLACE_LEXICON.test(t)) return { real: true, signal: 'place lexicon' };
  const direct = DIRECT_PLACE_OBJECT.exec(t.trim());
  if (direct && !NON_PLACE_OBJECT.test(direct[1])) {
    return { real: true, signal: `view-verb direct object ("${direct[1].slice(0, 40)}") — geocoder decides` };
  }
  const locative = LOCATIVE_ANYCASE.exec(t);
  // A possessive or determiner opens a noun phrase, not a place name: "in their own folder", "in his car", "in each one".
  // (Live 2026-10-08: "in their own folder labeled Ronin Programs" was read as a place and offered a 3-D model.)
  if (locative && !NON_PLACE_OBJECT.test(locative[1]) && !/^(a|an|the|my|this|that|it|them|our|your|their|his|her|its|own|one|ones|some|any|each|every|these|those|which|what|another|other)\b/i.test(locative[1])) {
    return { real: true, signal: `locative phrase ("${locative[1].slice(0, 40)}") — geocoder decides` };
  }
  return { real: false, signal: 'no place signal' };
}

const INVESTIGATE = /\b(?:investigate|ownership|relationship|entit(?:y|ies)|network|who owns|shell compan|documents?|case file|cross[- ]reference|dossier|leak|filing)\b/i;
const INTERACT_CUE = /\b(?:walk (?:around|through|it)|explore|roam|playable|play it|first[- ]person|move around|let me (?:walk|explore|drive)|navigate the|tour it)\b/i;

// A physical thing to build. Only becomes BUILDABLE_DEVICE when paired with a pick-apart/model cue,
// so "a reel of the new phone" stays a reel while "build a phone I can take apart" becomes an assembly.
const DEVICE = /\b(?:phone|smartphone|handset|laptop|tablet|smart-?watch|watch|headset|earbuds?|drone|gadget|enclosure|chassis|device|hardware|wearable|appliance|robot|pcb|circuit board)\b/i;
const PICK_APART = /\b(?:pick (?:it |them )?apart|take (?:it )?apart|exploded?(?: view)?|teardown|tear (?:it )?down|inspect|disassembl\w+|every (?:part|component|piece)|each (?:part|component|piece)|components?|internals?|\bcad\b|cross[- ]section|blow(?:n)? apart)\b/i;
// A software thing to build. Its render IS the running program assembling itself, component by component.
const SOFTWARE = /\b(?:dashboard|app|application|web ?site|web ?app|program|software|tool|ui|interface|portal|admin panel|control panel|landing page|home ?page|web ?page|\bpage\b|feature|\bapi\b|script|\bcli\b|form)\b/i;
const BUILD_VERB = /\b(?:build|make|create|design|render|generate|assemble|develop|code|prototype|spin up)\b/i;
// A rendered device that also has a live screen — CodeGen supplies the on-screen UI.
const SCREEN_UI = /\b(?:ui|interface|screen|display|os|operating system|home screen|app|dashboard|software|built[- ]in)\b/i;

const ALL_ENGINES: RelayEngine[] = ['conductor', 'gods-eye', 'world-gen', 'blender', 'godot', 'ltx', 'openaleph', 'evidence', 'fabrication', 'codegen', 'sandbox'];

/**
 * Route one media turn to an engine activation plan. Pure: same input → same plan.
 */
export function routeOutcome(intent: MediaIntent, opts: RouteOptions = {}): EngineActivationPlan {
  const rationale: string[] = [];
  const haystack = `${intent.subject} ${opts.transcript ?? ''}`.trim();
  const fallbackOk = opts.fallbackWorldGenIfUnresolved !== false;

  const base = (
    outcome: MediaOutcome,
    worldSource: WorldSource,
    stages: EngineActivationPlan['stages'],
    needsGeoResolve = false,
  ): EngineActivationPlan => {
    const wake: RelayEngine[] = ['conductor'];
    if (stages.evidence && worldSource === 'GODS_EYE') wake.push('gods-eye');
    if (outcome === 'INVESTIGATION') wake.push('openaleph');
    if (stages.evidence) wake.push('evidence');
    if (stages.fabrication) wake.push('fabrication');
    if (stages.sceneGraph) wake.push('world-gen');
    if (stages.roundTrip || stages.interactive || stages.videoRender || stages.fabrication) wake.push('blender');
    if (stages.videoRender || stages.interactive) wake.push('godot');
    if (stages.codegen) { wake.push('codegen'); wake.push('sandbox'); } // generated code is contained before it renders
    if (stages.neuralFinish) wake.push('ltx');
    const wakeSet = new Set(wake);
    const dark = ALL_ENGINES.filter((e) => !wakeSet.has(e));
    return { outcome, worldSource, needsGeoResolve, stages, wake: [...wakeSet], dark, rationale };
  };

  // 1) INVESTIGATION — non-media evidence outcome; every media engine stays dark.
  if (opts.investigation || INVESTIGATE.test(haystack)) {
    rationale.push('investigation cue → OpenAleph + Evidence only; all media engines dark');
    return base('INVESTIGATION', 'NONE', {
      evidence: true, sceneGraph: false, roundTrip: false, videoRender: false, neuralFinish: false, interactive: false,
    });
  }

  // 2) BUILDABLE_DEVICE — a physical product to render CAD-style and pick apart. Fabrication owns the
  //    geometry + assembly tree; Blender bakes each part; Godot is the live explode/inspect viewer; CodeGen
  //    supplies the on-screen UI when the device has a screen. NO diffusion — it would blur CAD precision.
  //    (Fabrication stays inspectable CONCEPT geometry, never a manufacturing-ready claim.)
  if (DEVICE.test(haystack) && (PICK_APART.test(haystack) || intent.format === 'model3d')) {
    const withUi = SCREEN_UI.test(haystack);
    rationale.push(`buildable device${withUi ? ' + on-screen UI' : ''} → Fabrication (CAD/BOM) → Blender (per-part mesh) → Godot (explode/inspect)${withUi ? ' + CodeGen (screen UI)' : ''}; no world source, no diffusion (CAD precision)`);
    return base('BUILDABLE_DEVICE', 'NONE', {
      evidence: true, sceneGraph: false, roundTrip: true, videoRender: false, neuralFinish: false,
      interactive: true, fabrication: true, codegen: withUi,
    });
  }

  // 3) BUILDABLE_SOFTWARE — a program/dashboard whose render IS the running program assembling itself,
  //    component by component, inspectable. CodeGen owns it; Sandbox gates the generated code before it
  //    renders. No 3D engines, no world source, no diffusion — the leanest possible load.
  if (SOFTWARE.test(haystack) && BUILD_VERB.test(haystack)) {
    rationale.push('buildable software → CodeGen builds each component, rendered live as it assembles; Sandbox gates the code. No 3D, no world source, no diffusion');
    return base('BUILDABLE_SOFTWARE', 'NONE', {
      evidence: false, sceneGraph: false, roundTrip: false, videoRender: false, neuralFinish: false,
      interactive: false, fabrication: false, codegen: true,
    });
  }

  // 4) MODEL_3D — a single mesh/GLB (no parts to pick apart). Blender owns it; no world source, no Godot, no finish.
  if (intent.format === 'model3d') {
    rationale.push('format=model3d → Blender GLB only; no world source, no render, no finish');
    return base('MODEL_3D', 'NONE', {
      evidence: false, sceneGraph: false, roundTrip: true, videoRender: false, neuralFinish: false, interactive: false,
    });
  }

  // 3) STILL_IMAGE — a single frame. Image lane; Godot and the round-trip stay dark.
  if (intent.format === 'still') {
    rationale.push('format=still → image lane (+optional neural finish); Godot and round-trip dark');
    return base('STILL_IMAGE', 'NONE', {
      evidence: false, sceneGraph: false, roundTrip: false, videoRender: false, neuralFinish: true, interactive: false,
    });
  }

  // World source for anything with a world (interactive or motion): the XOR switch.
  const place = subjectReferencesRealPlace(haystack);
  let worldSource: WorldSource;
  let needsGeoResolve = false;
  if (place.real) {
    if (opts.hasGeoBbox) {
      worldSource = 'GODS_EYE';
      rationale.push(`real place (${place.signal}) + bbox resolved → Ronin Atlas base; synthetic world-gen dark`);
    } else if (fallbackOk) {
      worldSource = 'WORLD_GEN';
      needsGeoResolve = true;
      rationale.push(`real place (${place.signal}) but no bbox → needs geo resolve; fell back to synthetic (accuracy NOT grounded)`);
    } else {
      worldSource = 'GODS_EYE';
      needsGeoResolve = true;
      rationale.push(`real place (${place.signal}) but no bbox → Ronin Atlas requested; caller must resolve before it can fire`);
    }
  } else {
    worldSource = 'WORLD_GEN';
    rationale.push('invented subject → synthetic world-gen base; Ronin Atlas dark');
  }
  const usingGodsEye = worldSource === 'GODS_EYE';

  // 4) INTERACTIVE_WORLD — Godot stays LIVE; no video render, no neural finish.
  const interactive = Boolean(opts.interactiveRequested) || (intent.treatment === 'game' && INTERACT_CUE.test(haystack));
  if (interactive) {
    rationale.push('interactive cue → Godot LIVE; video_render + neural finish dark');
    return base('INTERACTIVE_WORLD', worldSource, {
      evidence: usingGodsEye, sceneGraph: !usingGodsEye, roundTrip: true, videoRender: false, neuralFinish: false, interactive: true,
    }, needsGeoResolve);
  }

  // 5/6) MOTION → a rendered reel. Full relay: source → Blender → Godot render → LTX (optional).
  const outcome: MediaOutcome = usingGodsEye ? 'REAL_WORLD_REEL' : 'IMAGINED_SCENE';
  rationale.push(`${outcome === 'REAL_WORLD_REEL' ? 'real-world reel' : 'imagined scene'} → ${worldSource} → Blender → Godot render → LTX(optional)`);
  return base(outcome, worldSource, {
    evidence: usingGodsEye, sceneGraph: !usingGodsEye, roundTrip: true, videoRender: true, neuralFinish: true, interactive: false,
  }, needsGeoResolve);
}

/**
 * Adapter: translate a plan into overrides the canonical pipeline understands. The two NEW flags
 * (useGodsEye / useWorldGen) are what canonical-media-pipeline.ts must start honoring — see the
 * wiring note at the bottom of this file's handoff. attemptRoundTrip / attemptVideo already exist.
 */
export function toCanonicalOverrides(plan: EngineActivationPlan): {
  useGodsEye: boolean;
  useWorldGen: boolean;
  attemptRoundTrip: boolean;
  attemptVideo: boolean;
  neuralFinishEligible: boolean;
} {
  return {
    useGodsEye: plan.worldSource === 'GODS_EYE',
    useWorldGen: plan.worldSource === 'WORLD_GEN',
    attemptRoundTrip: plan.stages.roundTrip || plan.stages.interactive,
    attemptVideo: plan.stages.videoRender,
    neuralFinishEligible: plan.stages.neuralFinish,
  };
}
