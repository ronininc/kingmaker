// EVIDENCE FEED — the console as a wall of live feeds, not a page of results.
//
// The operator's description is the specification: it is a television connected to
// everything, and each evidence square is a video feed of a different part of what
// I am doing. When it searches the internet, the square is not a citation
// list that appears afterwards — it is the search happening.
//
// That distinction decides the whole data model. A result is a THING; a feed is a
// SEQUENCE. Panes therefore open when work starts, emit frames while it runs, and
// settle when it ends — so an operator glancing at the wall sees the current state
// of everything at once, including the parts still moving.
//
// ── WHY THIS IS NOT COSMETIC ─────────────────────────────────────────────────
//
// A live feed makes claims falsifiable that were previously only testable. The
// retrieval pane shows THE QUERY AS IT LEAVES — so the inbound-only rule, which
// until now the operator could only take on trust from ambient-observation-trigger
// and its tests, becomes something they watch hold in real time. If a figure of
// theirs ever appeared in that pane, they would see it go.
//
// The same applies to every other pane: a render that reports success while
// producing grey frames, an approval recorded against an operator who never gave
// it — both were real defects here, and both are the kind that survive precisely
// because the work is invisible while it happens.
//
// ── FRAMES ARE APPEND-ONLY AND BOUNDED ───────────────────────────────────────
//
// A pane keeps the last N frames. Solomon runs for hours on a machine with 8GB;
// an unbounded transcript of every retrieval is a leak that ends in a swap storm,
// and the operator is watching a feed, not auditing history. The audit trail is a
// different system and already exists.

export type PaneKind =
  | 'PROJECT'    // the build's bound parameters — what the operator is changing
  | 'RETRIEVAL'  // a search leaving the machine and what came back
  | 'SOURCE_CAPTURE' // one source, held still, with the used passage marked
  | 'INQUIRY'    // a question the operator asked ABOUT another pane
  | 'RENDER'     // frames being produced
  | 'CODEGEN'    // code being written
  | 'DECISION'   // a governed evaluation in progress
  | 'OBSERVATION' // an ambient comparison against the world
  | 'WORKFLOW';   // dev work in flight: local command output beside the live GitHub page

/**
 * ABANDONED is not a failure: the publisher stopped reporting (crashed, killed, laptop slept) so the outcome
 * is UNKNOWN. It is recorded as exactly that rather than guessed as DONE or FAILED.
 */
export type PaneStatus = 'RUNNING' | 'DONE' | 'FAILED' | 'BLOCKED' | 'ABANDONED';

/** One moment in a feed. */
export interface FeedFrame {
  at: string;
  /** Short line, present tense — "reading 4 sources", not "read 4 sources". */
  text: string;
  /**
   * Optional structured payload for panes that render more than a line: a source
   * list, a frame thumbnail path, a diff. The console decides how to draw it.
   */
  detail?: Record<string, unknown>;
}

export interface EvidencePane {
  paneId: string;
  kind: PaneKind;
  /** What this pane is of — shown as its heading. */
  title: string;
  status: PaneStatus;
  frames: FeedFrame[];
  openedAt: string;
  settledAt?: string;
  /** Set when status is FAILED, BLOCKED or ABANDONED — the operator reads this, not a code. */
  reason?: string;
  /** Panes belonging to a build session, so the wall can be filtered to one job. */
  sessionId?: string;
  /**
   * The pane this one came out of — a capture of a source the retrieval found, or
   * a question the operator asked about what a pane was showing.
   *
   * The console draws these as a second screen off the first, which is what the
   * relation actually is: the operator pulled on a thread of something already on
   * the wall.
   */
  parentPaneId?: string;
  /**
   * Durable, pane-level facts that must outlive the bounded frame window — e.g. the GitHub page a workflow
   * is linked to. Frames are a rolling tail (MAX_FRAMES_PER_PANE); anything every viewer needs for the
   * pane's whole life belongs here instead, so a burst of frames can never evict it.
   */
  meta?: Record<string, unknown>;
  /**
   * The tenant this pane's work belongs to. The wall itself is one per process, so a pane that carries a
   * tenant's content (a Titan scene, its geometry, its title) is OWNED: the read routes show it only to that
   * tenant (see wallForViewer). Unset = a shared pane, as every pane was before tenancy reached the wall.
   */
  tenantId?: string;
}

/** Bounded, because this runs for hours on a small machine. */
export const MAX_FRAMES_PER_PANE = 40;
/** Settled panes are kept briefly so the operator can look at what just finished. */
export const SETTLED_RETENTION_MS = 10 * 60_000;
export const MAX_PANES = 24;

export interface EvidenceWall {
  panes: Map<string, EvidencePane>;
}

export function createWall(): EvidenceWall {
  return { panes: new Map() };
}

export type WallListener = (pane: EvidencePane) => void;

const listeners = new Set<WallListener>();
const wallListeners = new Set<(tenantId?: string) => void>();

/** Invalidation only: includes removals, which have no pane to send to onPaneChanged. */
export function onWallChanged(listener: (tenantId?: string) => void): () => void {
  wallListeners.add(listener);
  return () => wallListeners.delete(listener);
}

function invalidateWall(tenantId?: string): void {
  for (const listener of [...wallListeners]) { try { listener(tenantId); } catch { /* observation only */ } }
}

/**
 * Subscribe to pane changes — the desktop pushes these to the renderer.
 *
 * Every mutation notifies, including frame appends, because the point of a feed
 * is that it moves while you are watching it.
 */
export function onPaneChanged(listener: WallListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(pane: EvidencePane): void {
  // Every change stamps the pane with the next revision, so the delta channel can
  // answer "what moved since the caller's cursor" with a filter. This is the one
  // choke point all mutations pass through (open, frame, settle), which is exactly
  // why the delta bookkeeping lives here and not scattered across each mutator.
  stampChange(pane.paneId);
  invalidateWall(pane.tenantId);
  for (const listener of listeners) {
    // A broken consumer must not take down the work being reported on. The feed
    // is a view of the job; it is never the reason the job fails.
    try { listener(pane); } catch { /* ignore */ }
  }
}

const wall = createWall();

// ── INCREMENTAL DELTA CHANNEL ────────────────────────────────────────────────
//
// /board hands back the whole wall on every poll. For a FRESH subscriber that is
// exactly right — a new tab must never open onto a blank wall. For a console that
// already holds a copy it is waste: up to 24 panes × 40 frames re-serialised
// several times a second, on a machine with 8GB, because one line moved.
//
// The delta channel closes that gap WITHOUT touching the snapshot path. Each
// change stamps its pane with a monotonic revision (see notify), so a diff since a
// cursor is a filter. A removal leaves no pane to stamp, so removals are recorded
// as bounded tombstones instead.
//
// A caller with no cursor — or one older than the tombstones we still hold, so we
// can no longer prove which panes vanished — is handed a full baseline. The
// channel therefore degrades toward the correct full snapshot, never toward a
// wall that is silently stale.

let wallRevision = 0;
const paneRevisions = new Map<string, number>();
interface Tombstone { paneId: string; rev: number; tenantId?: string; }
const tombstones: Tombstone[] = [];
/** Bounded, like everything else here — this runs for hours on a small machine. */
const MAX_TOMBSTONES = 256;
/**
 * The highest revision whose removal we have already dropped from the bounded
 * log. A delta is only complete for cursors at or beyond this line; an older
 * cursor might have missed a forgotten removal, so it is given a baseline instead.
 */
let removalHorizon = 0;

function stampChange(paneId: string): void {
  wallRevision += 1;
  paneRevisions.set(paneId, wallRevision);
}

function stampRemoval(paneId: string, tenantId?: string): void {
  wallRevision += 1;
  paneRevisions.delete(paneId);
  tombstones.push({ paneId, rev: wallRevision, ...(tenantId ? { tenantId } : {}) });
  while (tombstones.length > MAX_TOMBSTONES) {
    const dropped = tombstones.shift();
    if (dropped && dropped.rev > removalHorizon) removalHorizon = dropped.rev;
  }
  invalidateWall(tenantId);
}

/** An incremental view of the wall — see wallDelta. */
export interface WallDelta {
  /** Opaque, monotonic. Pass back as `since` on the next poll. */
  cursor: number;
  /** True when the caller was handed a full snapshot rather than a diff. */
  baseline: boolean;
  /** Changed panes — or every visible pane, when baseline — newest activity first. */
  panes: EvidencePane[];
  /** Pane ids gone since the caller's cursor. Always empty on a baseline. */
  removed: string[];
}

export function openPane(input: {
  paneId: string; kind: PaneKind; title: string; sessionId?: string; parentPaneId?: string; meta?: Record<string, unknown>; tenantId?: string; now?: () => Date;
}): EvidencePane {
  const at = (input.now?.() ?? new Date()).toISOString();
  const tenantId = typeof input.tenantId === 'string' && input.tenantId.trim() ? input.tenantId.trim() : undefined;
  const pane: EvidencePane = {
    paneId: input.paneId, kind: input.kind, title: input.title,
    status: 'RUNNING', frames: [], openedAt: at, sessionId: input.sessionId,
    parentPaneId: input.parentPaneId,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(tenantId ? { tenantId } : {}),
  };
  wall.panes.set(pane.paneId, pane);
  // The new pane's ANCESTRY is protected from this sweep. Opening a child used to
  // be able to evict the very parent the caller had just validated — see the note
  // on evictIfNeeded.
  evictIfNeeded(at, ancestryOf(pane));
  notify(pane);
  return pane;
}

/** A pane and every parent above it, so a branch cannot orphan itself. */
function ancestryOf(pane: EvidencePane): Set<string> {
  const protectedIds = new Set<string>([pane.paneId]);
  let current = pane.parentPaneId;
  // Bounded, because a corrupted parent chain must not spin here.
  for (let hops = 0; current && hops < 16; hops += 1) {
    if (protectedIds.has(current)) break;
    protectedIds.add(current);
    current = wall.panes.get(current)?.parentPaneId;
  }
  return protectedIds;
}

/**
 * Add a frame. Returns the pane so a caller can chain, and no-ops on an unknown
 * pane rather than throwing — a feed that crashes the work it is reporting on is
 * worse than a feed with a gap in it.
 */
export function pushFrame(paneId: string, text: string, detail?: Record<string, unknown>, now: () => Date = () => new Date()): EvidencePane | null {
  const pane = wall.panes.get(paneId);
  if (!pane) return null;
  pane.frames.push({ at: now().toISOString(), text, detail });
  if (pane.frames.length > MAX_FRAMES_PER_PANE) {
    pane.frames.splice(0, pane.frames.length - MAX_FRAMES_PER_PANE);
  }
  notify(pane);
  return pane;
}

export function settlePane(paneId: string, status: Exclude<PaneStatus, 'RUNNING'>, reason?: string, now: () => Date = () => new Date()): EvidencePane | null {
  const pane = wall.panes.get(paneId);
  if (!pane) return null;
  pane.status = status;
  pane.reason = reason;
  pane.settledAt = now().toISOString();
  notify(pane);
  return pane;
}

/**
 * Drop settled panes past their retention, oldest first, so a long session does
 * not accumulate a wall nobody is reading.
 *
 * RUNNING panes are never evicted by age — work in flight stays on screen however
 * long it takes, because a render that has been going for twenty minutes is
 * exactly the thing the operator wants to still be able to see.
 */
/**
 * ── THE BUG THIS SIGNATURE EXISTS TO PREVENT ─────────────────────────────────
 *
 * This ran unprotected from inside openPane, and its first loop is unconditional
 * — it drops every settled pane past retention on EVERY open, not only when the
 * wall is full. So branchInquiry read the parent, confirmed it existed, called
 * openPane for the child, and that call deleted the parent two lines later.
 * A time-of-check/time-of-use race inside a single synchronous function.
 *
 * The operator saw it as: click a pane that finished eleven minutes ago, ask a
 * question, get "the pane this was about is no longer on the wall" — about a pane
 * still drawn on their screen, which their own question had just destroyed.
 *
 * Worse on the count pass: a parent settled SECONDS ago, well inside retention,
 * was evicted because the child pushed the wall to twenty-five. The branch
 * created the pressure that killed its own parent.
 *
 * Two protections, because the two loops fail differently:
 *   protectedIds  the new pane's whole ancestry survives its own opening
 *   running child a pane with live work hanging off it is never swept
 *
 * The second matters independently: an inquiry that outlives the retention window
 * of the thing it is about would otherwise lose its subject mid-flight, and
 * settle FAILED on a parent that was there when it started.
 */
function evictIfNeeded(nowIso: string, protectedIds: Set<string> = new Set()): void {
  const now = Date.parse(nowIso);
  const shielded = (id: string): boolean => protectedIds.has(id) || hasRunningChild(id);

  for (const [id, pane] of wall.panes) {
    if (shielded(id)) continue;
    if (pane.status !== 'RUNNING' && pane.settledAt && now - Date.parse(pane.settledAt) > SETTLED_RETENTION_MS) {
      wall.panes.delete(id);
      stampRemoval(id, pane.tenantId);
    }
  }
  if (wall.panes.size <= MAX_PANES) return;
  const settled = [...wall.panes.values()]
    .filter((p) => p.status !== 'RUNNING' && !shielded(p.paneId))
    .sort((a, b) => Date.parse(a.settledAt ?? a.openedAt) - Date.parse(b.settledAt ?? b.openedAt));
  for (const pane of settled) {
    if (wall.panes.size <= MAX_PANES) break;
    wall.panes.delete(pane.paneId);
    stampRemoval(pane.paneId, pane.tenantId);
  }
}

/** Is anything still working on this pane's behalf? */
function hasRunningChild(paneId: string): boolean {
  for (const pane of wall.panes.values()) {
    if (pane.parentPaneId === paneId && pane.status === 'RUNNING') return true;
  }
  return false;
}

/** The whole wall, newest activity first — what the console renders. */
export function currentWall(sessionId?: string): EvidencePane[] {
  return [...wall.panes.values()]
    .filter((p) => !sessionId || p.sessionId === sessionId || p.kind !== 'PROJECT')
    .sort((a, b) => {
      // Running work first: it is the part that is changing.
      if ((a.status === 'RUNNING') !== (b.status === 'RUNNING')) return a.status === 'RUNNING' ? -1 : 1;
      return Date.parse(b.openedAt) - Date.parse(a.openedAt);
    });
}

export function getPane(paneId: string): EvidencePane | undefined { return wall.panes.get(paneId); }

/** Panes that came out of this one — the second screens hanging off it. */
export function childPanes(paneId: string): EvidencePane[] {
  return [...wall.panes.values()]
    .filter((p) => p.parentPaneId === paneId)
    .sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt));
}

/**
 * THE OPERATOR ASKED SOMETHING ABOUT WHAT IS ON A PANE.
 *
 * This is the reason the wall is a control surface rather than a display. Seeing
 * a source Solomon used and asking "where did that number come from" has to be
 * answerable — and answerable WITHOUT abandoning the job that produced it.
 *
 * ── THE FIRST TASK DOES NOT STOP ─────────────────────────────────────────────
 *
 * That is the whole contract, and it is why this function is deliberately
 * incapable of touching the parent. It reads the parent only to check it exists
 * and to title the child; it never writes to it, never settles it, never pushes a
 * frame to it. A render mid-way through 400 frames keeps rendering while the
 * operator interrogates the texture it pulled from Poly Haven.
 *
 * An assistant that must be idle before it will answer a question is one the
 * operator learns to batch questions for, and batched questions are asked after
 * the work is finished — which is exactly too late to change it.
 *
 * The concurrency is real rather than promised: the inquiry runs on its own pane
 * with its own lifecycle, and nothing in this call path can reach the parent's
 * state. See the test that asserts a RUNNING parent is byte-identical after a
 * branch.
 */
export function branchInquiry(input: {
  paneId: string; parentPaneId: string; question: string; sessionId?: string; now?: () => Date;
}): { pane: EvidencePane | null; reason?: string } {
  const parent = wall.panes.get(input.parentPaneId);
  if (!parent) {
    return { pane: null, reason: 'That pane is no longer on the wall, so there is nothing to ask about.' };
  }
  const pane = openPane({
    paneId: input.paneId,
    kind: 'INQUIRY',
    // Titled by what it is ABOUT, so the wall reads as a thread rather than a
    // pile of unrelated questions.
    title: `About "${parent.title}": ${input.question}`,
    sessionId: input.sessionId ?? parent.sessionId,
    parentPaneId: parent.paneId,
    // A question about a tenant's pane is that tenant's too: its title quotes the parent and its answer is
    // read from the parent's frames.
    tenantId: parent.tenantId,
    now: input.now,
  });
  return { pane };
}

/**
 * What CHANGED since the caller's cursor — the incremental companion to
 * currentWall, which always serialises the whole wall.
 *
 * A caller polls with the `cursor` it last received; it gets back the panes that
 * moved and the ids that vanished since then, plus a fresh cursor. A caller with
 * no cursor (a new tab, a reconnect that lost its place, or a cursor so old the
 * relevant tombstones have aged out) is handed a full `baseline` snapshot instead
 * — the SAME panes currentWall would return — so a fresh subscriber is never left
 * looking at a blank wall.
 *
 * This is purely additive: currentWall and the /board snapshot are untouched, and
 * a client that never asks for a cursor sees no change at all.
 */
export function wallDelta(since?: number, sessionId?: string): WallDelta {
  const cursor = wallRevision;
  // A delta is only trustworthy when the caller's cursor is recent enough that no
  // removal it needed to hear about has aged out of the tombstone log. Otherwise
  // fall back to a baseline, which cannot be stale.
  const canDiff = typeof since === 'number' && Number.isFinite(since) && since > 0 && since >= removalHorizon;
  if (!canDiff) {
    return { cursor, baseline: true, panes: currentWall(sessionId), removed: [] };
  }
  const panes = currentWall(sessionId).filter((p) => (paneRevisions.get(p.paneId) ?? 0) > since);
  const removed = tombstones.filter((t) => t.rev > since).map((t) => t.paneId);
  return { cursor, baseline: false, panes, removed };
}

// ── TENANT SCOPING ON A SHARED WALL ──────────────────────────────────────────
//
// There is ONE wall per process, and before tenancy reached it every read route returned the whole of it.
// That was tolerable while panes carried only progress lines; it is not once a pane carries a tenant's
// content — a Titan scene rides the wall with its geometry, its title and the URL of the produced file.
// The client refusing to DRAW another tenant's scene is not scoping: the bytes had already been sent.
//
// So the read routes filter on the SERVER, for the viewer the server itself resolved:
//   • a pane with a tenantId is shown only to that tenant (and its children inherit it — see branchInquiry);
//   • inside a shared pane, any frame detail / meta value that declares a tenant (an object with a string
//     `tenantId`, or a detail whose own `tenantId` names another tenant) is WITHHELD from everyone else — the
//     frame line stays, the payload is replaced by a marker saying it was withheld;
//   • a viewer the server could not resolve (null) sees no tenant-owned content at all.
// These return COPIES; the wall itself is never mutated by a read.

export const TENANT_WITHHELD = 'TENANT_SCOPED_WITHHELD' as const;

function declaredTenant(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const t = (value as { tenantId?: unknown }).tenantId;
  return typeof t === 'string' && t.trim() ? t.trim() : null;
}

function scopeRecord(record: Record<string, unknown> | undefined, viewer: string | null): Record<string, unknown> | undefined {
  if (!record) return record;
  const own = declaredTenant(record);
  if (own && own !== viewer) return { withheld: TENANT_WITHHELD };
  let out: Record<string, unknown> | null = null;
  const withheld: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    const t = declaredTenant(value);
    if (t && t !== viewer) {
      out ??= { ...record };
      delete out[key];
      withheld.push(key);
    }
  }
  return out ? { ...out, withheld: TENANT_WITHHELD, withheldKeys: withheld } : record;
}

/** Can this viewer see this pane at all? A pane with no tenant is shared. */
export function paneVisibleTo(pane: EvidencePane, viewerTenantId: string | null): boolean {
  return !pane.tenantId || pane.tenantId === viewerTenantId;
}

/** The pane as this viewer may receive it, or null when it belongs to another tenant. */
export function paneForViewer(pane: EvidencePane, viewerTenantId: string | null): EvidencePane | null {
  if (!paneVisibleTo(pane, viewerTenantId)) return null;
  const frames = pane.frames.map((f) => {
    const detail = scopeRecord(f.detail, viewerTenantId);
    return detail === f.detail ? f : { ...f, detail };
  });
  const meta = scopeRecord(pane.meta, viewerTenantId);
  const changed = frames.some((f, i) => f !== pane.frames[i]) || meta !== pane.meta;
  return changed ? { ...pane, frames, ...(meta ? { meta } : {}) } : pane;
}

/** currentWall, scoped to the viewer the server resolved (null = no tenant: shared panes only, redacted). */
export function wallForViewer(viewerTenantId: string | null, sessionId?: string): EvidencePane[] {
  return currentWall(sessionId).map((p) => paneForViewer(p, viewerTenantId)).filter((p): p is EvidencePane => p !== null);
}

/** childPanes, scoped to the viewer. */
export function childPanesForViewer(paneId: string, viewerTenantId: string | null): EvidencePane[] {
  return childPanes(paneId).map((p) => paneForViewer(p, viewerTenantId)).filter((p): p is EvidencePane => p !== null);
}

/** wallDelta, scoped to the viewer: another tenant's panes neither appear nor announce their removal. */
export function wallDeltaForViewer(viewerTenantId: string | null, since?: number, sessionId?: string): WallDelta {
  const delta = wallDelta(since, sessionId);
  const removedVisible = new Set(tombstones.filter((t) => t.rev > (since ?? 0) && (!t.tenantId || t.tenantId === viewerTenantId)).map((t) => t.paneId));
  return {
    ...delta,
    panes: delta.panes.map((p) => paneForViewer(p, viewerTenantId)).filter((p): p is EvidencePane => p !== null),
    removed: delta.removed.filter((id) => removedVisible.has(id)),
  };
}

/** Test seam. */
export function resetWall(): void {
  wall.panes.clear();
  listeners.clear();
  wallListeners.clear();
  wallRevision = 0;
  paneRevisions.clear();
  tombstones.length = 0;
  removalHorizon = 0;
}
