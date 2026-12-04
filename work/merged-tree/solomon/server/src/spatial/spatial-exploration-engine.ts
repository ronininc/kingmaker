// ── Spatial Exploration Engine ───────────────────────────────────────────────
// The DimOS synthesis, surface-agnostic core: perceive an environment as a COMPACT
// scene graph → resolve the user's FOCUS to a specific element ("that building") →
// run a typed SKILL primitive that mutates it → emit a compact DELTA the render target
// applies. The environment can be a Godot game world, a running app, or (later) the
// user's real room in AR — this core knows none of them. Focus source (cursor-ray /
// gaze / hand) and render sink (screen / headset) are pluggable adapters; the loop,
// awareness, and governance are identical across all of them.
//
// Compaction doctrine: the scene graph is compact structured state; skills return
// DELTAS (not re-sent geometry) so a phone can render "massive" from "tiny"; the intent→
// skill planner is DETERMINISTIC first (a style map) with the LLM reserved as a surgical
// fallback — never a crutch.

export interface Vec3 { x: number; y: number; z: number }

export interface SceneObject {
  id: string;
  kind: string;                       // 'building' | 'prop' | 'component' | 'symbol' | ...
  position: Vec3;
  style: Record<string, unknown>;     // material/color/emissive/scale/... (render-target interprets)
  props?: Record<string, unknown>;
  label?: string;
}

export interface SceneGraph {
  environmentId: string;
  objects: SceneObject[];
}

// A focus signal from ANY surface: an explicit id (click), a point + ray (cursor/gaze),
// or a label the user named. The resolver turns whichever arrived into one object id.
export interface FocusSignal {
  objectId?: string;
  point?: Vec3;           // e.g. a cursor world-point or gaze hit-point
  label?: string;         // e.g. the user said the object's name
  kindHint?: string;      // narrow to a kind ("building")
}

export interface SceneDelta {
  op: 'restyle' | 'move' | 'remove' | 'spawn';
  objectId: string;
  changed: Partial<SceneObject>;      // ONLY what changed — the compact payload the render target applies
}

export interface SkillResult {
  ok: boolean;
  reason?: string;
  delta?: SceneDelta;
}

// ── Focus resolution ("that building") ───────────────────────────────────────
function dist2(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Resolve whatever focus arrived to exactly one object in the graph (or null). */
export function resolveFocus(graph: SceneGraph, focus: FocusSignal): SceneObject | null {
  const pool = focus.kindHint ? graph.objects.filter((o) => o.kind === focus.kindHint) : graph.objects;
  if (focus.objectId) return pool.find((o) => o.id === focus.objectId) ?? null;
  if (focus.label) {
    const lc = focus.label.toLowerCase();
    return pool.find((o) => (o.label ?? '').toLowerCase() === lc)
      ?? pool.find((o) => (o.label ?? '').toLowerCase().includes(lc)) ?? null;
  }
  if (focus.point) {
    let best: SceneObject | null = null; let bestD = Infinity;
    for (const o of pool) { const d = dist2(o.position, focus.point); if (d < bestD) { bestD = d; best = o; } }
    return best;
  }
  return null;
}

// ── Intent planner: deterministic-first, model-surgical ──────────────────────
// Maps a free-text intent ("make it futuristic") to a concrete style spec. Deterministic
// map covers the common vocabulary with zero model cost; unknowns return null so the
// caller can escalate to the LLM planner ONLY when the deterministic layer can't answer.
const STYLE_INTENTS: ReadonlyArray<readonly [RegExp, Record<string, unknown>]> = [
  [/futurist|sci-?fi|cyber|high-?tech|sleek/i, { material: 'brushed-metal', emissive: true, accent: '#5fe3ff', panels: 'glass', era: 'futuristic' }],
  [/medieval|castle|stone|ancient|old/i, { material: 'stone', emissive: false, accent: '#8a7a5c', era: 'medieval' }],
  [/nature|organic|overgrown|forest|green/i, { material: 'moss-wood', emissive: false, accent: '#5fbf6a', foliage: true, era: 'organic' }],
  [/neon|vaporwave|retro-?wave|synthwave/i, { material: 'matte-black', emissive: true, accent: '#ff4fd8', glow: true, era: 'neon' }],
  [/brutal|concrete|industrial/i, { material: 'concrete', emissive: false, accent: '#9a9a9a', era: 'brutalist' }],
];

export function planStyleFromIntent(intent: string): Record<string, unknown> | null {
  for (const [re, spec] of STYLE_INTENTS) if (re.test(intent)) return { ...spec };
  return null;
}

// ── Skill primitives (typed, deterministic mutations) ────────────────────────
export type SpatialSkill = (graph: SceneGraph, objectId: string, args: Record<string, unknown>) => SkillResult;

/** Restyle one object — the "make that building futuristic" primitive. */
export const restyleObject: SpatialSkill = (graph, objectId, args) => {
  const obj = graph.objects.find((o) => o.id === objectId);
  if (!obj) return { ok: false, reason: 'OBJECT_NOT_FOUND' };
  const style = (args.style && typeof args.style === 'object') ? args.style as Record<string, unknown> : null;
  if (!style) return { ok: false, reason: 'NO_STYLE_SPEC' };
  obj.style = { ...obj.style, ...style };                 // mutate the compact live state
  // Delta carries ONLY the changed keys, cloned — a minimal payload the render target
  // merges (compaction doctrine), with no shared reference to the live scene object.
  return { ok: true, delta: { op: 'restyle', objectId, changed: { style: { ...style } } } };
};

export const moveObject: SpatialSkill = (graph, objectId, args) => {
  const obj = graph.objects.find((o) => o.id === objectId);
  if (!obj) return { ok: false, reason: 'OBJECT_NOT_FOUND' };
  const to = args.to as Vec3 | undefined;
  if (!to) return { ok: false, reason: 'NO_TARGET' };
  obj.position = { ...to };
  return { ok: true, delta: { op: 'move', objectId, changed: { position: { ...obj.position } } } };
};

export const SKILL_REGISTRY: Readonly<Record<string, SpatialSkill>> = { restyle: restyleObject, move: moveObject };

// ── The loop: one spoken/typed spatial command → resolve → plan → skill → delta ─
export interface SpatialCommand {
  intent: string;                     // the natural-language command ("make that building futuristic")
  focus: FocusSignal;                 // where the user is pointing/looking
  skill?: string;                     // optional explicit skill; otherwise inferred from intent
  args?: Record<string, unknown>;     // explicit/LLM-resolved skill args (e.g. a move target)
}

export interface SpatialTurnResult {
  ok: boolean;
  reason?: string;
  resolvedObjectId?: string;
  delta?: SceneDelta;
  usedDeterministicPlanner?: boolean; // false ⇒ caller should escalate to the LLM planner
}

/**
 * Run one spatial command against the scene graph. Surface-agnostic: the caller supplies
 * the focus (from cursor/gaze/hand) and applies the returned delta to whatever render
 * target (screen/headset). Deterministic where it can be; signals when the LLM is needed.
 */
export function runSpatialTurn(graph: SceneGraph, command: SpatialCommand): SpatialTurnResult {
  const target = resolveFocus(graph, command.focus);
  if (!target) return { ok: false, reason: 'FOCUS_UNRESOLVED' };

  // Infer the skill from the intent when not explicit. Word-boundaried verbs so 'output',
  // 'reputation', 'placement', 'movement' etc. don't misroute a restyle to 'move'.
  const skillName = command.skill ?? (/\b(move|put|place|relocate|reposition)\b/i.test(command.intent) ? 'move' : 'restyle');
  const skill = SKILL_REGISTRY[skillName];
  if (!skill) return { ok: false, reason: `UNKNOWN_SKILL:${skillName}`, resolvedObjectId: target.id };

  let args: Record<string, unknown> = {};
  let deterministic = true;
  if (skillName === 'restyle') {
    // Prefer an explicit / LLM-resolved style spec (the escalation path) over the
    // deterministic map; if neither is available, signal escalation — never guess.
    const explicit = (command.args?.style && typeof command.args.style === 'object') ? command.args.style as Record<string, unknown> : null;
    const style = explicit ?? planStyleFromIntent(command.intent);
    if (!style) return { ok: false, reason: 'INTENT_NEEDS_LLM', resolvedObjectId: target.id, usedDeterministicPlanner: false };
    if (explicit) deterministic = false;
    args = { style };
  } else if (skillName === 'move') {
    // A move TARGET is spatial and can't be planned deterministically from free text — use
    // an explicit/LLM-resolved target when supplied, else escalate (don't dead-end at NO_TARGET).
    const to = command.args?.to;
    if (!to) return { ok: false, reason: 'INTENT_NEEDS_LLM', resolvedObjectId: target.id, usedDeterministicPlanner: false };
    args = { to };
  } else {
    args = command.args ?? {};
  }
  const result = skill(graph, target.id, args);
  return { ok: result.ok, reason: result.reason, resolvedObjectId: target.id, delta: result.delta, usedDeterministicPlanner: deterministic };
}
