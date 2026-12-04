// THE IMPLICIT-GOAL DECOMPOSER — one breath, an ordered multi-engine plan.
//
// ── WHAT THIS FIXES ──────────────────────────────────────────────────────────
//
// planMultiStep sources its hops from segmentTranscript, which splits only on an
// EXPLICIT boundary ("...then...", "...and <verb>..."). A goal stated in one clause
// with no boundary token — "a branded launch landing page with a matching hero
// poster" — is a SINGLE segment, so it classified to ONE engine and the rest of the
// work was silently dropped. There was no structure in which "design the poster" and
// "build the page that shows it" were two ordered, dependent steps.
//
// production-jobs.ts already proved the capability: decomposeProduction reads the
// same kind of request into an engine topology (evidence/geometry → media → surface)
// using deterministic signal regexes. But that lane is fire-and-forget and off the
// governed, per-hop-confirmed path. This module is the SAME idea, expressed as an
// ordered list of GoalHops the governed planner can flow through its existing
// per-hop-confirmation chain — it re-implements no engine; it only decides WHICH
// governed routes a single implicit goal implies, and IN WHAT ORDER.
//
// ── CONSERVATIVE BY CONSTRUCTION ─────────────────────────────────────────────
//
// It fires ONLY when two or more engine stages are genuinely implied, and returns []
// otherwise — so a plain single-engine request ("build a dashboard") is untouched and
// falls through to the existing path. It emits only stages that map to a DISPATCHED
// route (mapEngineTargetToRoute); a stage with no dispatched lane in v1 (e.g. a video,
// which would be Titan-motion → 'showcase', undispatched) is simply not emitted rather
// than guessed. The planner additionally gates the call behind an explicit activation
// command, so a bare question can never decompose.

import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { mapEngineTargetToRoute } from './operator-route-mapping.js';

export interface GoalHop {
  /** A concise imperative for this stage — the words the governed planner passes to planRoute. */
  segment: string;
  /** The dispatched route this stage runs on. */
  route: GovernedWorkflowRoute;
  /**
   * True when this stage consumes the immediately-preceding stage's produced artifact
   * (research feeds the poster/site; the poster feeds the site). The planner turns this
   * into the evidence gate consumesArtifactFromHop = index - 1.
   */
  consumesFromPrev: boolean;
}

// ── Signal regexes ───────────────────────────────────────────────────────────
// WANTS_GEOMETRY and WANTS_SURFACE are copied verbatim from production-jobs.ts so the
// two decomposers read a request identically. The media signal is DIFFERENT on
// purpose: production-jobs' WANTS_MEDIA is motion media (video/cinematic/animation),
// which in the governed lane would be Titan-motion → 'showcase' — a route
// route-dispatch does NOT dispatch in v1. So here the media stage is the still-image
// CREATE lane (poster/image/logo/graphic), which IS dispatched ('create'); a video is
// deliberately not detected as a stage because there is no dispatched lane to run it.
const WANTS_RESEARCH = /\b(?:research|look\s+up|find\s+out|compare|investigate)\b/i;
const WANTS_GEOMETRY = /\b(3d|three[- ]d|model|mesh|stl|geometry|part|enclosure|printable|cad|product\s+model)\b/i;
const WANTS_POSTER = /\b(poster|image|logo|graphic|flyer|banner|artwork|illustration)\b/i;
const WANTS_SURFACE = /\b(site|website|page|storefront|shop|showroom|portal|dashboard|app|landing)\b/i;
// The TAIL stage: a photoreal/cinematic mesh render of the geometry/scene the chain built.
// Deliberately narrow — a "final/photoreal/ray-traced render" or "render the scene/mesh/model"
// signal, none of which the poster (create) or showcase-motion lanes need — so it never steals
// their jobs. It runs on the render-mesh cluster ('render' → dispatched planRenderMesh), which is
// FAIL-CLOSED when the Blender/Godot cluster is not installed, so an emitted render hop never lies.
const WANTS_RENDER = /\b(?:photoreal(?:istic)?|ray[- ]?traced?|ray[- ]?tracing|beauty\s+render|final\s+render|cinematic\s+render|rendered\s+(?:scene|mesh|model|geometry)|render\s+(?:it|the\s+(?:scene|mesh|model|geometry|part)))\b/i;

// Trailing filler the greedy subject capture may grab; trimmed so a subject ends on a
// real noun ("my new coffee mug"), not a dangling preposition/conjunction ("...mug with").
const SUBJECT_TAIL = /\s+(?:with|and|that|featuring|plus|including|then|for|to|on|in|of|a|an|the)$/i;

/**
 * A concise subject for the segment prose, pulled from a "for <subject>" phrase when
 * one is cleanly present ("...for my new coffee mug" → "my new coffee mug"). Returns ''
 * when there is no clean subject — the segment then stands as a bare imperative
 * ("build the landing page"), which is still a valid, engine-parseable instruction.
 */
function extractSubject(text: string): string {
  const m = /\bfor\s+((?:my|our|your|the|a|an)\s+)?([a-z0-9][\w'’-]*(?:\s+[a-z0-9][\w'’-]*){0,2})/i.exec(text);
  if (!m) return '';
  let subject = `${m[1] ?? ''}${m[2] ?? ''}`.trim();
  let prev = '';
  while (subject && subject !== prev) {
    prev = subject;
    subject = subject.replace(SUBJECT_TAIL, '').trim();
  }
  return subject;
}

/** Append " for <subject>" only when a clean subject was found. */
function forSubject(subject: string): string {
  return subject ? ` for ${subject}` : '';
}

/**
 * Decompose a single implicit goal into an ordered, multi-engine GoalHop list.
 *
 * Returns [] unless TWO OR MORE dispatched engine stages are implied — a single-engine
 * request (or anything that is not a build/creation goal) yields [], leaving the
 * existing single/regex-split path in charge. Deterministic and conservative: it does
 * not over-fire, and it never emits a route with no dispatched lane.
 */
export function decomposeImplicitGoal(transcript: string): GoalHop[] {
  const text = String(transcript ?? '');
  if (!text.trim()) return [];

  const subject = extractSubject(text);

  // Detect implied stages in the FIXED topology order: research → fabrication →
  // poster/image (create) → site (codegen) → mesh render (render). Each stage carries the
  // engine id it runs on and a concise imperative describing it; render is the tail that
  // consumes the geometry/scene the preceding stage produced.
  const stages: Array<{ engine: string; segment: string }> = [];
  if (WANTS_RESEARCH.test(text)) {
    stages.push({ engine: 'research', segment: `research the background${forSubject(subject)}` });
  }
  if (WANTS_GEOMETRY.test(text)) {
    stages.push({ engine: 'fabrication', segment: `produce the manufacturable part${forSubject(subject)}` });
  }
  if (WANTS_POSTER.test(text)) {
    stages.push({ engine: 'titan', segment: `design a hero poster${forSubject(subject)}` });
  }
  if (WANTS_SURFACE.test(text)) {
    stages.push({ engine: 'codegen', segment: `build the landing page${forSubject(subject)}` });
  }
  // TAIL: render the geometry/scene the chain produced through the Blender<->Godot mesh
  // cluster. Emitted only when a render signal is present; because it is last and consumes
  // the immediately-preceding stage, it renders whatever geometry (fabrication mesh) or scene
  // (codegen) came before it. A render-only utterance yields a single stage → no decompose.
  if (WANTS_RENDER.test(text)) {
    stages.push({ engine: 'render', segment: `render the scene${forSubject(subject)}` });
  }

  // Fewer than two implied stages → not a tandem goal; leave it to the existing path.
  if (stages.length < 2) return [];

  // Map each stage to its DISPATCHED route, dropping any that has no dispatched lane
  // (never guess a route). A tandem still needs two mapped hops to survive.
  const mapped = stages
    .map((s) => ({ segment: s.segment, route: mapEngineTargetToRoute(s.engine) }))
    .filter((s): s is { segment: string; route: GovernedWorkflowRoute } => s.route !== null);
  if (mapped.length < 2) return [];

  // Linearize the topology: every stage after the first consumes the one before it.
  return mapped.map((s, i) => ({ segment: s.segment, route: s.route, consumesFromPrev: i > 0 }));
}

/**
 * The SINGLE implicit hop for a goal that decomposeImplicitGoal deliberately left to the existing
 * single-engine path (it returned [] because fewer than two engine stages were implied). A pursuit
 * ALWAYS has at least one stage — "silently producing nothing" is the exact bug production-jobs'
 * decomposeProduction already fixed by defaulting to one CODEGEN stage when no signal fires. We mirror
 * that doctrine here: pick the one implied engine from the SAME signals decomposeImplicitGoal uses, and
 * when none is clearly implied (a bare, conversational or open/adversarial goal), default to CODEGEN —
 * Solomon's general "pursue/build the requested artifact" engine. The route is a best-effort dispatch
 * hint; the segment always carries the real work. Returns null only for an empty goal.
 */
export function singleImplicitHop(transcript: string): GoalHop | null {
  const text = String(transcript ?? '');
  if (!text.trim()) return null;
  const subject = extractSubject(text);
  // Highest-specificity signal wins; CODEGEN is the honest default (decomposeProduction doctrine).
  if (WANTS_RENDER.test(text)) return { segment: `render the scene${forSubject(subject)}`, route: 'render', consumesFromPrev: false };
  if (WANTS_GEOMETRY.test(text)) return { segment: `produce the manufacturable part${forSubject(subject)}`, route: 'fabrication', consumesFromPrev: false };
  if (WANTS_POSTER.test(text)) return { segment: `design a hero poster${forSubject(subject)}`, route: 'create', consumesFromPrev: false };
  if (WANTS_SURFACE.test(text)) return { segment: `build the landing page${forSubject(subject)}`, route: 'codegen', consumesFromPrev: false };
  if (WANTS_RESEARCH.test(text)) return { segment: `research the background${forSubject(subject)}`, route: 'research', consumesFromPrev: false };
  return { segment: subject ? `pursue the goal for ${subject}` : 'pursue the goal', route: 'codegen', consumesFromPrev: false };
}

// The canonical engine topology, as ROUTES — research grounds, fabrication makes geometry,
// create makes the still design, codegen builds the surface, render renders the geometry/scene.
// Any route not named here is appended after (deduped) so an unexpected route still gets a hop.
const ROUTE_TOPOLOGY_ORDER: GovernedWorkflowRoute[] = ['research', 'fabrication', 'create', 'codegen', 'render'];

/** The concise imperative a route's hop carries — the words planRoute will actually see. */
function segmentForRoute(route: GovernedWorkflowRoute, subject: string): string {
  switch (route) {
    case 'research': return `research the background${forSubject(subject)}`;
    case 'fabrication': return `produce the manufacturable part${forSubject(subject)}`;
    case 'create': return `design a hero poster${forSubject(subject)}`;
    case 'codegen': return `build the landing page${forSubject(subject)}`;
    case 'render': return `render the scene${forSubject(subject)}`;
    default: return subject ? `handle ${subject}` : 'handle this step';
  }
}

/**
 * Build an ordered GoalHop chain from a set of ROUTES (e.g. the REQUIRED chain priors the
 * runtime ensemble scored). Same discipline as decomposeImplicitGoal: the routes are ordered
 * by the fixed topology, deduped, and each hop after the first consumes the one before it.
 * Returns [] for fewer than two distinct routes — a single-engine goal is not a tandem chain.
 */
export function decomposeRoutesToHops(transcript: string, routes: GovernedWorkflowRoute[]): GoalHop[] {
  const subject = extractSubject(String(transcript ?? ''));
  const wanted = new Set(routes);
  const ordered = ROUTE_TOPOLOGY_ORDER.filter((r) => wanted.has(r));
  const extras = routes.filter((r) => !ROUTE_TOPOLOGY_ORDER.includes(r));
  const seq = [...new Set([...ordered, ...extras])];
  if (seq.length < 2) return [];
  return seq.map((route, i) => ({ segment: segmentForRoute(route, subject), route, consumesFromPrev: i > 0 }));
}
