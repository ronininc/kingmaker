// lib/module-reader.mjs — the Kingmaker Brain Library module reader: the app-side context assembler that puts
// Brain Library "training modules" (markdown context packs) into a model's head at inference time, selectively.
//
// Why it exists: the library feed (lib/brain-library.mjs) carries model selection and pinned weights only — it
// has no channel that puts text into a model's context. This module is that channel. It reads the `modules`
// section of library.json (schema fragment: MODULES_SECTION_SCHEMA below), verifies every pack against its
// pinned SHA-256 before a byte of it is trusted (a mismatch fails closed), and assembles the session context
// in a fixed order:
//
//     doctrine core → selected module drawers → local state journal → action plan (method) → current task
//
// MemPalace architecture: a pack is not loaded whole. It decomposes into a palace — wings (domains) → rooms
// (topics) → drawers (verbatim chunks) — declared by markdown headings in the pack file:
//
//     # Wing: crm
//     ## Room: payments
//     <!-- km {"tags":["payments","refund"],"roles":["reasoning","coder"]} -->
//     ### Drawer: refund-flow
//     <!-- km {"authority":"owner-doctrine","bench":0.9,"keys":["refund","payment"]} -->
//     <verbatim drawer text>
//
// Retrieval navigates the hierarchy: rooms whose tags/keys never touch the task are pruned unopened, and only
// the drawers relevant to the current task are loaded, so a big library never drowns a small context (the 8 GB
// class runs a 4096-token context; see CLASS_CONTEXT_BUDGETS).
//
// Selection is quality-weighted, not count-weighted: every drawer carries quality signals — a bench-proven
// score, an authority class (owner doctrine outranks field notes outrank reference material), freshness from
// the pack's pinned version date, and role affinity. Count is only a cap; quality is the ranking. The weights
// are configurable (DEFAULT_QUALITY_WEIGHTS), and flipping them flips close calls — by design, so the owner
// can retune what "good source" means without touching code.
//
// Blank-ship rule: a module's `audience` defaults to 'owner'. A member install (audience 'member') never
// receives owner modules — they are skipped before download/parse, so proprietary doctrine does not stream
// to member installs by default. The reason is exposure, not payment: the Brain Library is proprietary
// but FREE — there is no price, entitlement or pay gate anywhere in this path, and this reader models
// none. Anything streamed to an install is exposed to whoever runs that install, so the audience field
// marks what the owner is willing to have exposed beyond his own machines.
//
// The state journal is device-local and never enters the repo stream: sessions write back decisions,
// rejections (with reasons) and pending items at end of session; the next session's assembly re-feeds a
// summarized, token-capped view of it. Continuity of posture comes from the packs; continuity of record
// comes from the journal.
//
// Method files (the manifest's `methods` section) are the library's second content type: not briefing
// text but executable procedures — ordered action steps Kingmaker reads and conducts. The reader selects
// at most one method per task, loads only the steps the task needs, and places it in the context as an
// ACTION PLAN (its own segment, steps in file order — a procedure is never re-ranked). buildPlan() then
// shapes the whole assembly into a consumable execution plan: the selected method as an action plan, the
// class's weights picks, per-section token costs and bench-derived timing estimates, staged sequentially
// or in parallel by the class's concurrency — the input an executor and an honest ETA clock need.
//
// Pure where it counts (parse, score, select, summarize take plain values); fs only in loadModules / journal
// IO / assembleContext. No dependencies beyond node: builtins.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export const MODULES_SCHEMA = 'kingmaker.brain-library/modules/1';
export const JOURNAL_SCHEMA = 'kingmaker.state-journal/1';

/** Authority classes, best first. Owner doctrine outranks everything; unvetted material is near-worthless
 *  until it earns a bench score. Values are the rank used in the quality composite (0–1). */
export const AUTHORITY_RANKS = Object.freeze({
  'owner-doctrine': 1.0,
  'owner-note': 0.8,
  'bench-verified': 0.65,
  'reference': 0.4,
  'unvetted': 0.15,
});

/** The default quality composite. Quality is the ranking; these weights say what quality means. Flip bench
 *  and authority and a bench-proven reference pack starts losing to a fresh owner note — deliberately. */
export const DEFAULT_QUALITY_WEIGHTS = Object.freeze({ bench: 0.45, authority: 0.30, freshness: 0.10, affinity: 0.15 });

/**
 * Briefing budgets in tokens, per device class, carved out of the class's measured context
 * (lib/mac-profiles.mjs PROFILES: 8→4096, 16/24→8192, 32/48→32768, 64→65536). The rest of the context is
 * the task's: the conversation, tool results and the reply. The 8 GB class is the binding constraint —
 * its whole briefing (doctrine + drawers + journal) is 1,536 tokens of a 4,096-token context.
 */
export const CLASS_CONTEXT_BUDGETS = Object.freeze({
  8: Object.freeze({ doctrine: 384, modules: 896, methods: 512, journal: 256 }),
  16: Object.freeze({ doctrine: 512, modules: 2048, methods: 1024, journal: 512 }),
  24: Object.freeze({ doctrine: 512, modules: 2048, methods: 1024, journal: 512 }),
  32: Object.freeze({ doctrine: 1024, modules: 6144, methods: 2048, journal: 1024 }),
  48: Object.freeze({ doctrine: 1024, modules: 6144, methods: 2048, journal: 1024 }),
  64: Object.freeze({ doctrine: 1536, modules: 12288, methods: 3072, journal: 1536 }),
});

/** The `modules` section proposed for library.json, in the same JSON-Schema style as
 *  lib/brain-library.mjs LIBRARY_JSON_SCHEMA (whose `properties` this slots into). Every module is pinned
 *  and versioned like a weight: if main moves, every install's reasoning changes — a recorded event,
 *  never an accident of a fetch. */
export const MODULES_SECTION_SCHEMA = Object.freeze({
  type: 'array',
  description: 'Context-pack modules the app-side reader (lib/module-reader.mjs) assembles into a session context. Pinned and hash-verified like weights; audience defaults to owner (blank-ship: proprietary modules never stream to member installs unless marked).',
  items: {
    type: 'object', required: ['id', 'path', 'sha256', 'version'],
    properties: {
      id: { type: 'string' }, purpose: { type: 'string' },
      path: { type: 'string', description: 'Path of the pack file, relative to the library repo root (or the local module root).' },
      sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }, version: { type: 'string' },
      kind: { enum: ['pack', 'doctrine'], description: 'doctrine packs form the doctrine core: always loaded first, budget-capped, and a hash mismatch aborts assembly.' },
      order: { type: 'integer', description: 'Manifest order; the final tie-break in selection, so equal calls resolve the same way on every install.' },
      roles: { type: 'array', items: { type: 'string' }, description: 'Role affinity (router, writer, coder, vision, reasoning).' },
      tokenCost: { type: 'integer', description: 'Measured whole-pack token cost (estimateTokens); advisory — the reader measures drawers itself at load.' },
      updatedAt: { type: 'string', description: 'ISO date the pinned version was published; drives the freshness signal.' },
      audience: { enum: ['owner', 'member'], description: 'Who may receive this module. Defaults to owner when absent.' },
      quality: {
        type: 'object', description: 'Pack-level quality defaults; rooms and drawers override per-section via km metadata.',
        properties: {
          bench: { type: 'number', minimum: 0, maximum: 1, description: 'Bench-proven score of this pack against the class reasoning pick, once measured.' },
          authority: { enum: Object.keys(AUTHORITY_RANKS) },
        },
      },
    },
  },
});

/** Raised when a doctrine module fails integrity verification. Doctrine is the standing brief; assembling
 *  a session on tampered doctrine is worse than not assembling one, so this fails closed. */
/** The `methods` section proposed for library.json, beside `modules`: a method file is an executable
 *  procedure (ordered action steps), pinned, versioned and audience-tagged like everything else in the
 *  library. Kingmaker's flagship capability is reading a method file and conducting the actions in it;
 *  an owner's updates are then just new method files, and every install runs the same baseline system
 *  capable of digesting and acting on them. */
export const METHODS_SECTION_SCHEMA = Object.freeze({
  type: 'array',
  description: 'Method files: executable procedures the reader selects per task and places in the context as an action plan (lib/module-reader.mjs). Same pin discipline as modules and weights.',
  items: {
    type: 'object', required: ['id', 'path', 'sha256', 'version'],
    properties: {
      id: { type: 'string' }, purpose: { type: 'string' },
      appliesTo: { type: 'string', description: 'What the method is for (OpenCAD, Headscale, a node, …).' },
      path: { type: 'string' }, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }, version: { type: 'string' },
      order: { type: 'integer' }, roles: { type: 'array', items: { type: 'string' } },
      tokenCost: { type: 'integer' }, updatedAt: { type: 'string' },
      audience: { enum: ['owner', 'member'], description: 'Exposure marking, as on modules; defaults to owner.' },
      quality: { type: 'object', properties: { bench: { type: 'number', minimum: 0, maximum: 1 }, authority: { enum: Object.keys(AUTHORITY_RANKS) } } },
    },
  },
});

export class ModuleIntegrityError extends Error {
  constructor(moduleId, reason) {
    super(`module "${moduleId}" refused: ${reason}`);
    this.name = 'ModuleIntegrityError';
    this.moduleId = moduleId;
    this.reason = reason;
  }
}

/** Rough token estimate (chars / 4, the same order-of-magnitude heuristic the bench culture uses for
 *  unmeasured text). Drawer budgets are enforced against this, consistently, so selection is deterministic
 *  even though the count is approximate. */
export const estimateTokens = (text) => Math.ceil(String(text).length / 4);

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Pure: the problems with a library's `modules` section ([] when it would load). A module without a hash
 *  pin is unmanaged text, and unmanaged text never enters a context. */
export function validateModulesSection(library) {
  const problems = [];
  const modules = library?.modules;
  if (modules === undefined) return problems;   // no modules section yet: valid, the reader just loads none
  if (!Array.isArray(modules)) return ['library.modules: not an array'];
  const seen = new Set();
  modules.forEach((m, i) => {
    const at = `library.modules[${i}]${m?.id ? ` (${m.id})` : ''}`;
    if (!m || typeof m !== 'object') { problems.push(`${at}: not an object`); return; }
    if (!m.id || typeof m.id !== 'string') problems.push(`${at}: missing id`);
    else if (seen.has(m.id)) problems.push(`${at}: duplicate id`);
    else seen.add(m.id);
    if (!m.path || typeof m.path !== 'string') problems.push(`${at}: missing path`);
    if (!m.sha256 || !/^[a-f0-9]{64}$/i.test(m.sha256)) problems.push(`${at}: sha256 missing or not a 64-hex pin`);
    if (!m.version || typeof m.version !== 'string') problems.push(`${at}: missing version`);
    if (m.kind !== undefined && !['pack', 'doctrine'].includes(m.kind)) problems.push(`${at}: kind must be "pack" or "doctrine"`);
    if (m.audience !== undefined && !['owner', 'member'].includes(m.audience)) problems.push(`${at}: audience must be "owner" or "member"`);
    if (m.quality?.bench !== undefined && !(m.quality.bench >= 0 && m.quality.bench <= 1)) problems.push(`${at}: quality.bench outside 0–1`);
    if (m.quality?.authority !== undefined && !(m.quality.authority in AUTHORITY_RANKS)) problems.push(`${at}: quality.authority not a known authority class`);
  });
  return problems;
}

// ── The palace: wings → rooms → drawers ──────────────────────────────────────────────────────────────

const WING_RE = /^#\s+Wing:\s*(.+?)\s*$/;
const ROOM_RE = /^##\s+Room:\s*(.+?)\s*$/;
const DRAWER_RE = /^###\s+Drawer:\s*(.+?)\s*$/;
const META_RE = /^<!--\s*km\s+(\{.*\})\s*-->$/;

/**
 * Pure: parse one pack file's text into its palace. A `<!-- km {...} -->` metadata comment on the lines
 * immediately following a heading (before any body text) attaches to that heading's section; room metadata
 * is inherited by its drawers, wing metadata by its rooms. Drawer text is verbatim — the reader never
 * rewrites a drawer, it only chooses whether to carry it.
 */
export function parsePalace(text, moduleId = null) {
  const wings = [];
  let wing = null, room = null, drawer = null, metaPending = null;
  const body = [];
  const flushDrawer = () => {
    if (!drawer) return;
    drawer.text = body.join('\n').replace(/^\n+|\n+$/g, '');
    drawer.tokens = estimateTokens(drawer.text);
    body.length = 0;
    drawer = null;
  };
  for (const line of String(text).split('\n')) {
    let m;
    if ((m = WING_RE.exec(line))) {
      flushDrawer();
      wing = { id: m[1], meta: {}, rooms: [] };
      wings.push(wing); room = null; metaPending = wing;
    } else if ((m = ROOM_RE.exec(line))) {
      flushDrawer();
      room = { id: m[1], meta: {}, drawers: [] };
      if (!wing) { wing = { id: '(root)', meta: {}, rooms: [] }; wings.push(wing); }
      wing.rooms.push(room); metaPending = room;
    } else if ((m = DRAWER_RE.exec(line))) {
      flushDrawer();
      drawer = { id: m[1], meta: {}, text: '', tokens: 0 };
      if (!room) { room = { id: '(root)', meta: {}, drawers: [] }; if (!wing) { wing = { id: '(root)', meta: {}, rooms: [] }; wings.push(wing); } wing.rooms.push(room); }
      room.drawers.push(drawer); metaPending = drawer;
    } else if ((m = META_RE.exec(line)) && metaPending) {
      try { Object.assign(metaPending.meta, JSON.parse(m[1])); } catch { /* a malformed km comment is ignored, never trusted */ }
      metaPending = null;
    } else {
      if (line.trim() !== '') metaPending = null;   // metadata must hug its heading
      if (drawer) body.push(line);
    }
  }
  flushDrawer();
  return { moduleId, wings };
}

/** Pure: every drawer in a palace, flattened with its wing/room context and inherited metadata resolved
 *  (drawer meta wins over room meta wins over the module manifest's quality defaults). */
export function palaceDrawers(palace, moduleEntry = {}) {
  const out = [];
  for (const wing of palace.wings) for (const room of wing.rooms) for (const d of room.drawers) {
    const pick = (key) => d.meta[key] ?? room.meta[key] ?? wing.meta[key];
    out.push({
      moduleId: moduleEntry.id ?? palace.moduleId, wing: wing.id, room: room.id, drawer: d.id,
      text: d.text, tokens: d.tokens,
      tags: [...(wing.meta.tags ?? []), ...(room.meta.tags ?? [])],
      keys: pick('keys') ?? [],
      roles: pick('roles') ?? moduleEntry.roles ?? [],
      bench: pick('bench') ?? moduleEntry.quality?.bench ?? null,
      authority: pick('authority') ?? moduleEntry.quality?.authority ?? 'unvetted',
      order: moduleEntry.order ?? 0,
    });
  }
  return out;
}

// ── Relevance and quality: what earns a place in the context ─────────────────────────────────────────

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'it', 'this', 'that', 'when', 'then', 'not', 'no', 'be', 'are', 'was', 'were', 'has', 'have', 'from', 'into', 'per', 'its', 'it\'s']);

/** Pure: a text's term set — lowercased, split on non-alphanumerics, stopwords and 1–2 letter fragments
 *  dropped, naive singulars added ("payments" also indexes "payment") so tags meet task words. */
export function termSet(text) {
  const out = new Set();
  for (const raw of String(text).toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    out.add(raw);
    if (raw.length > 3 && raw.endsWith('s')) out.add(raw.slice(0, -1));
  }
  return out;
}

/** Pure: the task's term set (its text plus its explicit tags). */
export const taskTerms = (task) => termSet([task?.text ?? '', ...(task?.tags ?? [])].join(' '));

/**
 * Pure: is this room worth opening for this task? The palace is navigated, not scanned: a room opens only
 * when its tags/keys touch the task or one of its drawers' bodies carries a task term. Rooms that fail the
 * gate are pruned whole — their drawers are never scored.
 */
export function roomOpens(room, terms) {
  const keys = new Set([...termSet(room.id), ...termSet((room.meta.tags ?? []).join(' '))]);
  for (const t of terms) if (keys.has(t)) return true;
  return room.drawers.some((d) => {
    const body = termSet(d.text);
    for (const t of terms) if (body.has(t)) return true;
    return false;
  });
}

/**
 * Pure: a drawer's relevance to the task (0–1). Tag/key contact counts double: a room the author filed
 * under the task's own words is a stronger signal than a body that merely mentions them.
 */
export function drawerRelevance(drawer, terms) {
  const keys = new Set([...termSet(drawer.room), ...termSet(drawer.tags.join(' ')), ...termSet(drawer.keys.join(' ')), ...termSet(drawer.drawer)]);
  let keyHits = 0;
  for (const t of terms) if (keys.has(t)) keyHits += 1;
  const body = termSet(drawer.text);
  let bodyHits = 0;
  for (const t of terms) if (body.has(t)) bodyHits += 1;
  const tagScore = Math.min(1, keyHits / 2);
  const bodyScore = Math.min(1, bodyHits / 3);
  return 0.6 * tagScore + 0.4 * bodyScore;
}

/** Pure: a drawer's quality composite (0–1) from its signals, under configurable weights. Missing bench =
 *  unproven (0.3, below every measured score that matters); freshness decays with the pinned version's age
 *  (half-life ~30 days); affinity is full when the task's role is one the drawer declares, partial when it
 *  declares none, low when it declares others. */
export function drawerQuality(drawer, { weights = DEFAULT_QUALITY_WEIGHTS, ranks = AUTHORITY_RANKS, moduleUpdatedAt = null, now = new Date(), role = null } = {}) {
  const bench = drawer.bench ?? 0.3;
  const authority = ranks[drawer.authority] ?? ranks['unvetted'];
  let freshness = 0.5;
  if (moduleUpdatedAt) {
    const ageDays = Math.max(0, (new Date(now).getTime() - new Date(moduleUpdatedAt).getTime()) / 86_400_000);
    freshness = 1 / (1 + ageDays / 30);
  }
  const affinity = !role || !(drawer.roles?.length) ? 0.6 : drawer.roles.includes(role) ? 1 : 0.3;
  const parts = { bench, authority, freshness, affinity };
  const wsum = weights.bench + weights.authority + weights.freshness + weights.affinity;
  const score = wsum > 0
    ? (weights.bench * bench + weights.authority * authority + weights.freshness * freshness + weights.affinity * affinity) / wsum
    : 0;
  return { score, parts };
}

/**
 * Pure: rank candidate drawers and fill a token budget. Ranking is relevance × quality — a drawer must be
 * about the task *and* worth its tokens; count (maxSources) is only a cap on top. The fill is greedy in
 * rank order; whatever does not fit is reported evicted, lowest rank first (the eviction order), so an
 * over-budget assembly degrades by shedding its weakest sources, never its strongest.
 */
export function selectDrawers(candidates, { budget, maxSources = Infinity } = {}) {
  const ranked = [...candidates].sort((a, b) =>
    (b.score - a.score) || (b.quality - a.quality) || (a.order - b.order) || a.drawer.localeCompare(b.drawer));
  const loaded = [], evicted = [];
  let used = 0;
  for (const c of ranked) {
    if (loaded.length >= maxSources) { evicted.push({ ...c, reason: 'source-cap' }); continue; }
    if (used + c.tokens > budget) { evicted.push({ ...c, reason: 'budget' }); continue; }
    loaded.push(c); used += c.tokens;
  }
  evicted.sort((a, b) => a.score - b.score);
  return { loaded, evicted, usedTokens: used };
}

/** Pure: the briefing budgets for a device class (an unknown class takes the nearest defined class at or
 *  below it; anything above 64 takes 64), with per-segment overrides applied. */
export function resolveBudgets(classGb = 8, overrides = {}) {
  const classes = Object.keys(CLASS_CONTEXT_BUDGETS).map(Number).sort((a, b) => a - b);
  const at = classes.filter((c) => c <= classGb).pop() ?? classes[0];
  return { classGb: at, ...CLASS_CONTEXT_BUDGETS[at], ...overrides };
}

/** Pure: the problems with a library's `methods` section ([] when it would load). Same pin discipline
 *  as modules: an unpinned method is an unmanaged procedure, and unmanaged procedures never run. */
export function validateMethodsSection(library) {
  const problems = [];
  const methods = library?.methods;
  if (methods === undefined) return problems;
  if (!Array.isArray(methods)) return ['library.methods: not an array'];
  const seen = new Set();
  methods.forEach((m, i) => {
    const at = `library.methods[${i}]${m?.id ? ` (${m.id})` : ''}`;
    if (!m || typeof m !== 'object') { problems.push(`${at}: not an object`); return; }
    if (!m.id || typeof m.id !== 'string') problems.push(`${at}: missing id`);
    else if (seen.has(m.id)) problems.push(`${at}: duplicate id`);
    else seen.add(m.id);
    if (!m.path || typeof m.path !== 'string') problems.push(`${at}: missing path`);
    if (!m.sha256 || !/^[a-f0-9]{64}$/i.test(m.sha256)) problems.push(`${at}: sha256 missing or not a 64-hex pin`);
    if (!m.version || typeof m.version !== 'string') problems.push(`${at}: missing version`);
    if (m.audience !== undefined && !['owner', 'member'].includes(m.audience)) problems.push(`${at}: audience must be "owner" or "member"`);
    if (m.quality?.bench !== undefined && !(m.quality.bench >= 0 && m.quality.bench <= 1)) problems.push(`${at}: quality.bench outside 0–1`);
    if (m.quality?.authority !== undefined && !(m.quality.authority in AUTHORITY_RANKS)) problems.push(`${at}: quality.authority not a known authority class`);
  });
  return problems;
}

// ── Loading: manifest → verified packs ───────────────────────────────────────────────────────────────

/** Fetch one manifest entry's file from under the module root and verify it against its pin.
 *  Returns { bytes } or { reason } — the caller decides what a refusal means for its content type. */
async function fetchVerifiedPack(entry, root) {
  const file = resolve(root, entry.path);
  if (file !== root && !file.startsWith(root + sep)) return { reason: 'path escapes the module root' };
  let bytes;
  try { bytes = await readFile(file); } catch { return { reason: `pack file missing: ${entry.path}` }; }
  const digest = sha256Hex(bytes);
  if (digest !== String(entry.sha256).toLowerCase()) {
    return { reason: `sha256 mismatch (pinned ${String(entry.sha256).slice(0, 12)}…, got ${digest.slice(0, 12)}…)` };
  }
  return { bytes };
}

const audienceSkip = (entry, audience, kindLabel) =>
  (audience === 'member' && (entry.audience ?? 'owner') !== 'member')
    ? { id: entry.id, reason: `audience: ${entry.audience ?? 'owner'} ${kindLabel} is not exposed to member installs` }
    : null;

/**
 * Load and verify every module the manifest offers this install. Audience is applied first (an owner
 * module is never even read for a member install); then the file must exist under moduleRoot and hash to
 * its pin. A failed *doctrine* module throws ModuleIntegrityError (fail closed); a failed pack is refused
 * and reported, and the session assembles without it. Paths that escape moduleRoot are refused outright.
 */
export async function loadModules({ library, moduleRoot, audience = 'owner' } = {}) {
  const problems = validateModulesSection(library);
  if (problems.length) throw new Error(`invalid modules section: ${problems.join('; ')}`);
  const root = resolve(moduleRoot);
  const modules = [], refused = [], skipped = [];
  for (const entry of library.modules ?? []) {
    const skip = audienceSkip(entry, audience, 'module');
    if (skip) { skipped.push(skip); continue; }
    const got = await fetchVerifiedPack(entry, root);
    if (got.reason) {
      refused.push({ id: entry.id, reason: got.reason });
      if (entry.kind === 'doctrine') throw new ModuleIntegrityError(entry.id, got.reason);
      continue;
    }
    modules.push({ entry, palace: parsePalace(got.bytes.toString('utf8'), entry.id) });
  }
  return { modules, refused, skipped };
}

// ── Method files: executable procedures, not briefing text ───────────────────────────────────────────

const METHOD_RE = /^#\s+Method:\s*(.+?)\s*$/;
const STEP_RE = /^##\s+Step:\s*(.+?)\s*$/;

/**
 * Pure: parse one method file. `# Method: <title>` heads the file (a km comment under it carries
 * method-level metadata); each `## Step: <id>` is one ordered action step with its own km metadata:
 * `needs` (task tags the step is for — a step with needs the task doesn't touch is not loaded),
 * `optional` (dropped before core steps under budget pressure), `estSeconds` (the author's measured
 * estimate for the step). Step order is file order, always: a procedure is a sequence, not a ranking.
 */
export function parseMethod(text, methodId = null) {
  const method = { id: methodId, title: null, meta: {}, steps: [] };
  let step = null, metaPending = method, body = [];
  const flush = () => {
    if (!step) return;
    step.text = body.join('\n').replace(/^\n+|\n+$/g, '');
    step.tokens = estimateTokens(step.text);
    body = []; step = null;
  };
  for (const line of String(text).split('\n')) {
    let m;
    if ((m = METHOD_RE.exec(line))) { method.title = m[1]; metaPending = method; }
    else if ((m = STEP_RE.exec(line))) {
      flush();
      step = { id: m[1], meta: {}, text: '', tokens: 0 };
      method.steps.push(step); metaPending = step;
    } else if ((m = META_RE.exec(line)) && metaPending) {
      try {
        const parsed = JSON.parse(m[1]);
        if (metaPending === method) Object.assign(method.meta, parsed);
        else Object.assign(metaPending.meta, parsed);
      } catch { /* a malformed km comment is ignored, never trusted */ }
      metaPending = null;
    } else {
      if (line.trim() !== '') metaPending = null;
      if (step) body.push(line);
    }
  }
  flush();
  return method;
}

/** Load and verify every method the manifest offers this install (same audience + pin discipline as
 *  modules). A failed method is refused and reported — it is never planned, and unlike doctrine a
 *  refusal does not abort the session: the session simply has no method for that file. */
export async function loadMethods({ library, moduleRoot, audience = 'owner' } = {}) {
  const problems = validateMethodsSection(library);
  if (problems.length) throw new Error(`invalid methods section: ${problems.join('; ')}`);
  const root = resolve(moduleRoot);
  const methods = [], refused = [], skipped = [];
  for (const entry of library.methods ?? []) {
    const skip = audienceSkip(entry, audience, 'method');
    if (skip) { skipped.push(skip); continue; }
    const got = await fetchVerifiedPack(entry, root);
    if (got.reason) { refused.push({ id: entry.id, reason: got.reason }); continue; }
    methods.push({ entry, method: parseMethod(got.bytes.toString('utf8'), entry.id) });
  }
  return { methods, refused, skipped };
}

// ── The state journal: device-local continuity of record ─────────────────────────────────────────────

const capList = (list, n = 100) => (Array.isArray(list) ? list.slice(0, n) : []);

/** Read the device-local journal (a missing file is an empty journal; a corrupt one throws — silently
 *  losing the record is worse than surfacing it). The journal lives beside the app, never in the repo. */
export async function readJournal(journalPath) {
  let raw;
  try { raw = await readFile(journalPath, 'utf8'); } catch { return { schema: JOURNAL_SCHEMA, sessions: [] }; }
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.sessions)) throw new Error(`state journal at ${journalPath} is not a ${JOURNAL_SCHEMA} file`);
  return parsed;
}

/**
 * Write back one finished session: what was decided, what was rejected and why, what is still pending.
 * The file is capped (50 sessions, 100 entries per list) so the record stays a briefing, not an archive;
 * older sessions fall off the back and are gone — promotion into the repo is a deliberate owner act.
 */
export async function appendJournalSession(journalPath, session, { now = new Date() } = {}) {
  const journal = await readJournal(journalPath);
  journal.sessions.push({
    endedAt: session.endedAt ?? new Date(now).toISOString(),
    decisions: capList(session.decisions),
    rejections: capList(session.rejections).map((r) => (typeof r === 'string' ? { item: r, reason: '' } : { item: String(r.item ?? ''), reason: String(r.reason ?? '') })),
    pending: capList(session.pending),
  });
  journal.sessions = journal.sessions.slice(-50);
  await mkdir(dirname(journalPath), { recursive: true });
  await writeFile(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
  return journal;
}

/**
 * Pure: the journal as the next session reads it — newest first, pending carried forward before anything
 * else (an open thread outranks a settled one), then decisions, then rejections, fitted to the token cap.
 * Deterministic: the same journal always briefs the same way.
 */
export function summarizeJournal(journal, tokenCap) {
  const pending = [], decisions = [], rejections = [];
  const seenPending = new Set();
  for (const s of [...(journal?.sessions ?? [])].reverse()) {
    const day = String(s.endedAt ?? '').slice(0, 10);
    for (const p of s.pending ?? []) if (!seenPending.has(p)) { seenPending.add(p); pending.push(`- [${day}] ${p}`); }
    for (const d of s.decisions ?? []) decisions.push(`- [${day}] ${d}`);
    for (const r of s.rejections ?? []) rejections.push(`- [${day}] ${r.item} — rejected: ${r.reason}`);
  }
  const lines = [];
  let dropped = 0;
  const sections = [['Pending', pending], ['Decisions', decisions], ['Rejected', rejections]];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    const header = `### ${title}`;
    if (estimateTokens([...lines, header].join('\n')) > tokenCap) { dropped += items.length; continue; }
    lines.push(header);
    for (const item of items) {
      if (estimateTokens([...lines, item].join('\n')) > tokenCap) { dropped += 1; continue; }
      lines.push(item);
    }
  }
  if (dropped) lines.push(`(${dropped} older journal entr${dropped === 1 ? 'y' : 'ies'} over the token cap, not carried)`);
  return { text: lines.join('\n'), included: lines.filter((l) => l.startsWith('- ')).length, dropped };
}

// ── Assembly: the fixed-order context ────────────────────────────────────────────────────────────────

const drawerBlock = (d) => `[drawer: ${d.moduleId} / ${d.wing} / ${d.room} / ${d.drawer}]\n${d.text}`;

/**
 * Assemble one session's context from the library, in the fixed order:
 * doctrine core → selected module drawers → state journal → task.
 *
 * task: { text, tags?, role? }. classGb picks the budget row (8 is the binding class). audience is the
 * install's ('owner' | 'member'). Returns the context string and a full report — what loaded, what was
 * evicted and why, what was refused or skipped, and the token account per segment — because a briefing
 * that cannot show its sources is a briefing that cannot be trusted.
 */
export async function assembleContext({
  library, moduleRoot, task, classGb = 8, audience = 'owner', journalPath = null,
  now = new Date(), qualityWeights = DEFAULT_QUALITY_WEIGHTS, authorityRanks = null,
  maxSources = Infinity, relevanceFloor = 0.15, budgets: budgetOverrides = {},
} = {}) {
  if (!task?.text) throw new Error('assembleContext: a task with text is required');
  const budgets = resolveBudgets(classGb, budgetOverrides);
  const ranks = authorityRanks ? { ...AUTHORITY_RANKS, ...authorityRanks } : AUTHORITY_RANKS;
  const { modules, refused, skipped } = await loadModules({ library, moduleRoot, audience });
  const terms = taskTerms(task);

  // Doctrine core: every drawer of every doctrine pack, quality-ranked, budget-capped. Doctrine bypasses
  // relevance (it is the standing brief, not a search result) but never the budget.
  const doctrineCandidates = [], packCandidates = [];
  let prunedRooms = 0, prunedDrawers = 0;
  for (const { entry, palace } of modules) {
    const drawers = palaceDrawers(palace, entry);
    if (entry.kind === 'doctrine') {
      for (const d of drawers) {
        const q = drawerQuality(d, { weights: qualityWeights, ranks, moduleUpdatedAt: entry.updatedAt, now, role: task.role });
        doctrineCandidates.push({ ...d, relevance: 1, quality: q.score, qualityParts: q.parts, score: q.score });
      }
      continue;
    }
    const byRoom = new Map();
    for (const d of drawers) {
      const key = `${d.wing}/${d.room}`;
      if (!byRoom.has(key)) byRoom.set(key, []);
      byRoom.get(key).push(d);
    }
    const roomByKey = new Map();
    for (const wing of palace.wings) for (const room of wing.rooms) roomByKey.set(`${wing.id}/${room.id}`, room);
    for (const [key, roomDrawers] of byRoom) {
      const room = roomByKey.get(key);
      if (!room || !roomOpens(room, terms)) { prunedRooms += 1; prunedDrawers += roomDrawers.length; continue; }
      for (const d of roomDrawers) {
        const relevance = drawerRelevance(d, terms);
        if (relevance < relevanceFloor) { prunedDrawers += 1; continue; }
        const q = drawerQuality(d, { weights: qualityWeights, ranks, moduleUpdatedAt: entry.updatedAt, now, role: task.role });
        packCandidates.push({ ...d, relevance, quality: q.score, qualityParts: q.parts, score: relevance * (0.35 + 0.65 * q.score) });
      }
    }
  }

  const doctrine = selectDrawers(doctrineCandidates, { budget: budgets.doctrine });
  const selected = selectDrawers(packCandidates, { budget: budgets.modules, maxSources });

  // The method: at most one per task, chosen by relevance × quality like a drawer — but once chosen it
  // is a procedure, not prose: its steps load in file order, filtered to the steps this task needs.
  const methodLoad = await loadMethods({ library, moduleRoot, audience });
  const considered = [];
  for (const { entry, method } of methodLoad.methods) {
    const probe = {
      bench: entry.quality?.bench ?? null, authority: entry.quality?.authority ?? 'unvetted',
      roles: entry.roles ?? [], room: '', tags: [...(method.meta.tags ?? []), ...(entry.appliesTo ? [entry.appliesTo] : [])],
      keys: [], drawer: entry.id, text: method.steps.map((s) => `${s.id} ${s.text}`).join(' '),
    };
    const relevance = drawerRelevance(probe, terms);
    const q = drawerQuality(probe, { weights: qualityWeights, ranks, moduleUpdatedAt: entry.updatedAt, now, role: task.role });
    considered.push({ entry, method, relevance, quality: q.score, score: relevance * (0.35 + 0.65 * q.score) });
  }
  considered.sort((a, b) => (b.score - a.score) || ((a.entry.order ?? 0) - (b.entry.order ?? 0)) || a.entry.id.localeCompare(b.entry.id));
  const chosen = considered.find((c) => c.relevance >= relevanceFloor) ?? null;
  let methodPlan = null;
  if (chosen) {
    const stepsLoaded = [], stepsSkipped = [];
    let used = 0;
    for (const step of chosen.method.steps) {
      const needs = step.meta.needs ?? [];
      const wanted = !needs.length || needs.some((n) => terms.has(n) || terms.has(n.toLowerCase()));
      if (!wanted) { stepsSkipped.push({ id: step.id, reason: `needs [${needs.join(', ')}] — not touched by this task` }); continue; }
      stepsLoaded.push({ ...step, overBudget: false });
      used += step.tokens;
    }
    // Budget pressure sheds optional steps (last loaded first); core steps are never shed — a procedure
    // missing its core is broken, so instead the plan goes over budget and says so.
    for (let i = stepsLoaded.length - 1; i >= 0 && used > budgets.methods; i -= 1) {
      if (!stepsLoaded[i].meta.optional) continue;
      used -= stepsLoaded[i].tokens;
      stepsSkipped.push({ id: stepsLoaded[i].id, reason: 'optional — shed under the methods budget' });
      stepsLoaded.splice(i, 1);
    }
    methodPlan = {
      id: chosen.entry.id, title: chosen.method.title, version: chosen.entry.version,
      appliesTo: chosen.entry.appliesTo ?? chosen.method.meta.appliesTo ?? null,
      relevance: +chosen.relevance.toFixed(3), quality: +chosen.quality.toFixed(3),
      steps: stepsLoaded.map((s) => ({ id: s.id, tokens: s.tokens, estSeconds: s.meta.estSeconds ?? null, optional: Boolean(s.meta.optional), text: s.text })),
      stepsSkipped, tokens: used, overBudget: used > budgets.methods,
    };
  }
  const methodReport = {
    selected: methodPlan,
    considered: considered.map((c) => ({ id: c.entry.id, relevance: +c.relevance.toFixed(3), quality: +c.quality.toFixed(3), score: +c.score.toFixed(3), selected: chosen?.entry.id === c.entry.id })),
    refused: methodLoad.refused, skipped: methodLoad.skipped,
  };
  const planBlock = methodPlan
    ? [`[method: ${methodPlan.id} v${methodPlan.version}${methodPlan.appliesTo ? ` — for ${methodPlan.appliesTo}` : ''}]`,
      ...methodPlan.steps.map((s, i) => `Step ${i + 1} — ${s.id}:\n${s.text}`)].join('\n\n')
    : '(none)';

  let journalSummary = { text: '', included: 0, dropped: 0, sessions: 0 };
  if (journalPath) {
    const journal = await readJournal(journalPath);
    journalSummary = { ...summarizeJournal(journal, budgets.journal), sessions: journal.sessions.length };
  }

  const sections = [
    ['## Doctrine core', doctrine.loaded.map(drawerBlock).join('\n\n') || '(none)'],
    ['## Module drawers', selected.loaded.map(drawerBlock).join('\n\n') || '(none)'],
    ['## State journal', journalSummary.text || '(empty)'],
    ['## Action plan', planBlock],
    ['## Task', task.text],
  ];
  const context = sections.map(([h, b]) => `${h}\n${b}`).join('\n\n');
  const brief = ({ moduleId, wing, room, drawer, tokens, relevance, quality, score, reason }) =>
    ({ moduleId, wing, room, drawer, tokens, relevance: +relevance.toFixed(3), quality: +quality.toFixed(3), score: +score.toFixed(3), ...(reason ? { reason } : {}) });

  return {
    context,
    report: {
      classGb: budgets.classGb, audience,
      budgets: { doctrine: budgets.doctrine, modules: budgets.modules, methods: budgets.methods, journal: budgets.journal },
      tokens: {
        doctrine: doctrine.usedTokens, modules: selected.usedTokens, methods: methodPlan?.tokens ?? 0,
        journal: estimateTokens(journalSummary.text), task: estimateTokens(task.text), context: estimateTokens(context),
      },
      loaded: [...doctrine.loaded.map((d) => ({ ...brief(d), segment: 'doctrine' })), ...selected.loaded.map((d) => ({ ...brief(d), segment: 'modules' }))],
      evicted: [...doctrine.evicted.map((d) => ({ ...brief(d), segment: 'doctrine' })), ...selected.evicted.map((d) => ({ ...brief(d), segment: 'modules' }))],
      refused, skipped, prunedRooms, prunedDrawers,
      method: methodReport,
      journal: journalPath ? { sessions: journalSummary.sessions, included: journalSummary.included, dropped: journalSummary.dropped } : null,
    },
  };
}

// ── The plan: the assembly shaped for an executor ────────────────────────────────────────────────────

/** Pure: the class's weights picks from the catalog — for each role, the picked model and its best bench
 *  run measured on this class (the measuredOn files), with the weights pin when the library carries it. */
export function weightsPicks(library, { classGb = 8 } = {}) {
  const cls = (library?.classes ?? []).find((c) => c.class === classGb);
  if (!cls) return [];
  return Object.entries(cls.roles ?? {}).map(([role, tag]) => {
    const model = (library?.models ?? []).find((m) => m.tag === tag);
    const runs = (model?.bench ?? []).filter((b) => (cls.measuredOn ?? []).includes(b.file));
    const best = runs.sort((a, b) => (b.tokS ?? 0) - (a.tokS ?? 0))[0];
    return {
      role, tag, tokS: best?.tokS ?? null, holdsGb: best?.holdsGb ?? null,
      weights: model?.weights ? { release: model.weights.release ?? null, sha256: model.weights.sha256 ?? null, sizeBytes: model.weights.size ?? null } : null,
    };
  });
}

/**
 * Assemble the context AND shape it as an execution plan a downstream executor can consume: the selected
 * method as an action plan (ordered steps), the class's weights picks, per-section token costs, and
 * bench-derived timing estimates per prep section. Timing basis: a section's tokens ÷ the task role's
 * measured gen tok/s on this class (prefill runs faster than generation, so this is a conservative
 * estimate); a method's steps use their authored estSeconds when every loaded step carries one. Sections
 * stage in parallel when the class's concurrency allows (library classes carry `concurrent`), otherwise
 * sequentially — the ETA is the parallel figure only when staging actually parallelizes.
 */
export async function buildPlan(opts = {}) {
  const { context, report } = await assembleContext(opts);
  const library = opts.library ?? {};
  const role = opts.task?.role ?? 'reasoning';
  const picks = weightsPicks(library, { classGb: report.classGb });
  const pick = picks.find((p) => p.role === role) ?? picks.find((p) => p.role === 'reasoning') ?? picks[0] ?? null;
  const rate = pick?.tokS ?? null;
  const fromTokens = (tokens) => (rate && tokens > 0 ? Math.ceil(tokens / rate) : tokens > 0 ? null : 0);
  const method = report.method.selected;
  const methodEst = method
    ? (method.steps.length && method.steps.every((s) => s.estSeconds != null)
      ? method.steps.reduce((sum, s) => sum + s.estSeconds, 0)
      : fromTokens(method.tokens))
    : 0;
  const sections = [
    { kind: 'doctrine', tokens: report.tokens.doctrine, estSeconds: fromTokens(report.tokens.doctrine), items: report.loaded.filter((d) => d.segment === 'doctrine').map((d) => d.drawer) },
    { kind: 'briefing', tokens: report.tokens.modules, estSeconds: fromTokens(report.tokens.modules), items: report.loaded.filter((d) => d.segment === 'modules').map((d) => d.drawer) },
    ...(method ? [{ kind: 'method', tokens: method.tokens, estSeconds: methodEst, items: method.steps.map((s) => s.id) }] : []),
    { kind: 'journal', tokens: report.tokens.journal, estSeconds: 0, items: [] },
  ].filter((s) => s.tokens > 0 || s.kind === 'method');
  const cls = (library.classes ?? []).find((c) => c.class === report.classGb);
  const concurrency = cls?.concurrent ?? 1;
  const timed = sections.filter((s) => s.estSeconds != null);
  const sequential = timed.reduce((sum, s) => sum + s.estSeconds, 0);
  const parallelEta = concurrency >= 2 && timed.length >= 2 ? Math.max(...timed.map((s) => s.estSeconds)) : sequential;
  const staging = parallelEta < sequential ? 'parallel' : 'sequential';
  return {
    context, report,
    plan: {
      task: opts.task?.text ?? null, role, classGb: report.classGb, audience: report.audience,
      weights: picks, method, sections,
      totals: {
        tokens: report.tokens.context,
        estSecondsSequential: sequential,
        estSecondsParallel: parallelEta,
        etaSeconds: staging === 'parallel' ? parallelEta : sequential,
      },
      staging, concurrency,
      etaBasis: rate ? `section tokens ÷ ${rate} tok/s (measured gen speed of ${pick.tag} for ${pick.role} on the ${report.classGb} GB class); method steps use authored estSeconds when complete`
        : 'no bench rate for this class in the catalog — timing estimates are null, not guessed',
    },
  };
}
