// PANE → TWIN BINDING — what the evidence board renders, derived from live panes.
//
// The console already exists. artifacts/digital-twin/solomon-console.html is the
// orb, the dispersal, the three-screen rig and the traceability queue, and its
// caption has said "No evidence connected · awaiting twin binding" since it was
// built. This is that binding. Nothing here invents a surface — it maps the wall
// onto the seam the console already exposes:
//
//   SolomonTwinRender.setEvidence(slots)   replace the board
//   SolomonTwinRender.bind(id, patch)      patch one screen
//   SolomonConsole.activateEngines(keys)   recolour the orb
//   SolomonConsole.showEvidence()          disperse the orb into the board
//
// ── THE TELEMETRY CELLS ARE THE DANGEROUS PART ───────────────────────────────
//
// Each screen has Relevance, Reliability and Freshness. They render as "—" and
// "AWAIT" until something fills them, and the temptation is to fill them with
// plausible numbers because a board of dashes looks unfinished.
//
// They are filled ONLY where a real measurement exists:
//
//   freshness    always real — derived from the pane's own timestamps
//   relevance    real for a source capture: whether the passage was located
//                EXACTLY, as a longest run, or not at all
//   reliability  real for corpus evidence: the standing verification verdict
//
// Everywhere else they stay null and the board shows AWAIT. A percentage on a
// governance surface is a claim, and a claim nobody measured is the thing this
// whole runtime exists to not do. A board that admits it has no relevance score
// is worth more than one that displays 0.87 because the cell was there.
//
// ── PANE STATUS MAPS ONTO THE CHIPS THAT ALREADY EXIST ───────────────────────
//
// The console has four states and they happen to be exactly right:
//
//   RUNNING  → NOT_CAPTURED   work in flight has captured nothing YET
//   DONE     → CAPTURED
//   FAILED   → FAILED
//   BLOCKED  → UNSUPPORTED
//
// No new state was added. RUNNING reading as NOT_CAPTURED is not a fudge — it is
// literally true, and it means a board mid-render shows awaiting rather than
// claiming a result it does not have.

import type { EvidencePane, PaneKind, PaneStatus } from './evidence-feed.js';

/** The console's engine keys. Not extended — these are what the orb blends. */
export type EngineKey = 'evidence' | 'codegen' | 'titan' | 'fabrication';

export type ScreenSlot = 'primary' | 'flank left' | 'flank right';
export type ScreenState = 'NOT_CAPTURED' | 'CAPTURED' | 'UNSUPPORTED' | 'FAILED';
export type EvidenceObject = 'SCREENSHOT' | 'RESEARCH' | 'SOURCE' | 'EXPORT' | 'ACTIVITY';
export type EvidenceLane = 'CONCLUSION' | 'SUPPORTING' | 'CONFLICTING' | 'TRACEABILITY';

export interface TwinScreen {
  id: string;
  slot: ScreenSlot;
  object: EvidenceObject;
  lane: EvidenceLane;
  title: string;
  state: ScreenState;
  src: { kind: 'img' | 'video'; url: string } | null;
  /** null renders as "—". Never guessed. */
  relevance: number | null;
  reliability: number | null;
  /** null renders as "AWAIT". */
  freshness: string | null;
  /** The pane behind it, so a click can ask about the right thing. */
  paneId?: string;
  /** The most recent line from the feed — what it is doing right now. */
  detail?: string;
}

export interface TwinTile {
  id: string;
  object: EvidenceObject;
  lane: EvidenceLane;
  state: ScreenState;
  paneId?: string;
}

export interface TwinBoard {
  slots: TwinScreen[];
  queue: TwinTile[];
  /** Which engines are working, for the orb blend. Empty = idle cyan. */
  engines: Array<{ key: EngineKey; weight: number }>;
  /** TRUE when there is anything worth dispersing the orb for. */
  shouldShowEvidence: boolean;
  caption: string;
}

const STATUS_TO_STATE: Record<PaneStatus, ScreenState> = {
  RUNNING: 'NOT_CAPTURED',
  DONE: 'CAPTURED',
  FAILED: 'FAILED',
  BLOCKED: 'UNSUPPORTED',
  // The publisher went silent: no outcome was captured, and none is claimed.
  ABANDONED: 'UNSUPPORTED',
};

const KIND_TO_OBJECT: Record<PaneKind, EvidenceObject> = {
  PROJECT: 'ACTIVITY',
  RETRIEVAL: 'RESEARCH',
  SOURCE_CAPTURE: 'SCREENSHOT',
  INQUIRY: 'SOURCE',
  RENDER: 'SCREENSHOT',
  CODEGEN: 'EXPORT',
  DECISION: 'ACTIVITY',
  OBSERVATION: 'RESEARCH',
  WORKFLOW: 'ACTIVITY',
};

/**
 * Which engine is doing this work.
 *
 * PROJECT and DECISION deliberately map to no engine: the decision console is the
 * conductor and the console's own note excludes it from the blend. An orb tinted
 * for merely holding a project open would never return to idle cyan, and the
 * colour would stop meaning "something is working".
 */
const KIND_TO_ENGINE: Partial<Record<PaneKind, EngineKey>> = {
  RETRIEVAL: 'evidence',
  SOURCE_CAPTURE: 'evidence',
  INQUIRY: 'evidence',
  OBSERVATION: 'evidence',
  RENDER: 'titan',
  CODEGEN: 'codegen',
  WORKFLOW: 'codegen',
};

/** Ordering: what deserves the primary screen. */
function importance(pane: EvidencePane): number {
  // Running work first — it is the part that is changing, and the primary screen
  // is the one the operator looks at.
  let score = pane.status === 'RUNNING' ? 1000 : 0;
  // A failure outranks a quiet success: it is the thing needing attention.
  if (pane.status === 'FAILED') score += 400;
  if (pane.kind === 'RENDER' || pane.kind === 'CODEGEN') score += 60;
  if (pane.kind === 'INQUIRY') score += 40;
  if (pane.kind === 'PROJECT') score += 30;
  return score + Math.min(200, pane.frames.length);
}

/**
 * How stale this pane's last activity is, in the words the board shows.
 *
 * Real by construction — it is arithmetic on the pane's own timestamps, which is
 * why this is the one cell that is always filled.
 */
export function freshnessOf(pane: EvidencePane, now: number): string {
  const at = Date.parse(pane.settledAt ?? pane.frames.at(-1)?.at ?? pane.openedAt);
  if (!Number.isFinite(at)) return 'AWAIT';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (pane.status === 'RUNNING' && seconds < 5) return 'LIVE';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3600)}h`;
}

/**
 * Relevance, only where something actually measured it.
 *
 * A source capture knows how its passage matched: EXACT means the quoted text is
 * verbatim in the document, LONGEST_RUN means the snippet was elided and the
 * largest contiguous piece was located, NOT_FOUND means the text is not on the
 * page as it stands. That is a genuine relevance signal with three known values,
 * so it maps to a number honestly.
 *
 * Nothing else here has one, and nothing else gets one.
 */
export function relevanceOf(pane: EvidencePane): number | null {
  const capture = [...pane.frames].reverse().find((f) => f.detail?.locus)?.detail?.locus as { match?: string } | undefined;
  if (!capture?.match) return null;
  if (capture.match === 'EXACT') return 1;
  if (capture.match === 'LONGEST_RUN') return 0.6;
  // NOT_FOUND is a real zero: the text Solomon reasoned from is not there.
  return 0;
}

/** Reliability, only from a standing corpus verdict. */
export function reliabilityOf(pane: EvidencePane): number | null {
  const verdict = [...pane.frames].reverse().find((f) => f.detail?.verification)?.detail?.verification as
    | { verdict?: string; method?: string }
    | undefined;
  if (!verdict?.verdict) return null;
  if (verdict.verdict === 'REJECTED') return 0;
  if (verdict.verdict === 'UNVERIFIED') return null;
  // A provenance-only verdict is NOT full confidence. It establishes known bytes
  // of known origin and explicitly not that the claims are true, so it must not
  // render as 100%.
  return verdict.method === 'PROVENANCE_AND_CORROBORATION' ? 1 : 0.5;
}

const SLOTS: ScreenSlot[] = ['primary', 'flank left', 'flank right'];

/** The lane a screen sits in, by what it is for. */
function laneFor(pane: EvidencePane, index: number): EvidenceLane {
  if (pane.status === 'FAILED') return 'CONFLICTING';
  if (index === 0) return 'CONCLUSION';
  return 'SUPPORTING';
}

/**
 * Build the whole board from the wall.
 *
 * Pure, so it can be tested without a browser and without a running server —
 * which matters because everything about this surface is otherwise only
 * verifiable by looking at it.
 */
export function panesToBoard(panes: EvidencePane[], now: number = Date.now()): TwinBoard {
  const live = (panes ?? []).filter((p) => p?.paneId);
  const ranked = [...live].sort((a, b) => importance(b) - importance(a));
  const front = ranked.slice(0, 3);
  const rest = ranked.slice(3, 9);

  const slots: TwinScreen[] = SLOTS.map((slot, index) => {
    const pane = front[index];
    if (!pane) {
      // An empty screen keeps the console's own placeholder wording rather than
      // being hidden — the rig is three screens and a missing one should read as
      // "nothing here yet", not as a broken layout.
      return {
        id: `EV-${slot === 'primary' ? 'SCR-001' : slot === 'flank left' ? 'RSR-002' : 'SRC-003'}`,
        slot, object: 'ACTIVITY', lane: index === 0 ? 'CONCLUSION' : 'SUPPORTING',
        title: 'Nothing running', state: 'NOT_CAPTURED', src: null,
        relevance: null, reliability: null, freshness: null,
      };
    }
    return {
      id: pane.paneId,
      slot,
      object: KIND_TO_OBJECT[pane.kind] ?? 'ACTIVITY',
      lane: laneFor(pane, index),
      title: pane.title,
      state: STATUS_TO_STATE[pane.status],
      src: imageFrom(pane),
      relevance: relevanceOf(pane),
      reliability: reliabilityOf(pane),
      freshness: freshnessOf(pane, now),
      paneId: pane.paneId,
      detail: pane.frames.at(-1)?.text,
    };
  });

  const queue: TwinTile[] = rest.map((pane) => ({
    id: pane.paneId,
    object: KIND_TO_OBJECT[pane.kind] ?? 'ACTIVITY',
    lane: 'TRACEABILITY',
    state: STATUS_TO_STATE[pane.status],
    paneId: pane.paneId,
  }));

  // ENGINES BLEND BY HOW MANY PANES ARE RUNNING FOR EACH — the console's own
  // model is proportional weights, so two renders and one retrieval tints the
  // orb toward Titan without losing the Evidence green entirely.
  const weights = new Map<EngineKey, number>();
  for (const pane of live) {
    if (pane.status !== 'RUNNING') continue;
    const key = KIND_TO_ENGINE[pane.kind];
    if (key) weights.set(key, (weights.get(key) ?? 0) + 1);
  }

  const running = live.filter((p) => p.status === 'RUNNING').length;
  return {
    slots,
    queue,
    engines: [...weights.entries()].map(([key, weight]) => ({ key, weight })),
    // Only disperse the orb when there is something to look at. Dispersing for an
    // empty board leaves the operator staring at three placeholders.
    shouldShowEvidence: live.length > 0,
    caption: live.length === 0
      ? 'No evidence connected · awaiting twin binding'
      : `${live.length} pane${live.length === 1 ? '' : 's'} · ${running} running`,
  };
}

/** A render or capture that produced an actual image. */
function imageFrom(pane: EvidencePane): TwinScreen['src'] {
  for (const frame of [...pane.frames].reverse()) {
    const path = frame.detail?.imagePath ?? frame.detail?.framePath;
    if (typeof path === 'string' && path.trim()) {
      return { kind: /\.(?:mp4|webm|mov)$/i.test(path) ? 'video' : 'img', url: `/api/twin/media?path=${encodeURIComponent(path)}` };
    }
  }
  return null;
}
