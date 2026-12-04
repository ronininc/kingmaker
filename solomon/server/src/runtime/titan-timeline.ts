// TITAN TIMELINE — an OTIO-like editorial spine: tracks of clips, a structural diff into edit ops, an
// exact apply, and a canonical-JSON content hash.
//
// MediaDirectionManifest (media-direction-control.ts) holds WHAT to shoot (shots with startMs/endMs). It
// has no editorial model: no track, no clip identity separate from its timing, no way to say "this
// revision trimmed shot 3 and swapped shots 4/5" — so every note re-planned the whole piece. This module
// is that spine:
//
//   Timeline { tracks: [{ id, kind, clips: [{ id, sourceRef, sha256, inMs, outMs, transition? }] }] }
//
// Clips on a track are SEQUENTIAL (OpenTimelineIO semantics): a clip's record-time position is the sum
// of the durations before it; empty time is an explicit gap clip (sourceRef 'gap'). Every clip names its
// media by sha256, so a timeline hash (canonical JSON → sha256) is a receipt for the exact cut.
//
// diffTimelines(a, b) → ops (insert/remove/trim/move/replace + track ops); applyOps(ops, a) reproduces b
// EXACTLY (canonical-JSON equal) — the round-trip property is proven over randomised timelines in
// tests/titan-timeline. planTimelineClips runs each video clip through sovereign-video-engine's
// planVideoProduction WITH the licence gate, so a restricted weight (LTX-Video) is never planned for
// commercial output without explicit acknowledgement, and executes only READY plans through an INJECTED
// executor whose output digest is re-checked before it is linked back into the timeline.

import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import type { MediaDirectionManifest } from './media-direction-control.js';
import {
  planVideoProduction,
  type SovereignVideoTask,
  type VideoComputeNode,
  type VideoLicenceOptions,
  type VideoProductionPlan,
} from './sovereign-video-engine.js';

export const TITAN_TIMELINE_SCHEMA = 'solomon-titan-timeline-v1' as const;
export const GAP_SOURCE = 'gap';
/** sha256 of the empty string — the content id of a gap (no media). */
export const GAP_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export type TransitionKind = 'cut' | 'dissolve' | 'wipe' | 'fade';

export interface TimelineClip {
  id: string;
  /** Media reference: a file/URI, `direction:shot/<id>` for an unrendered shot, or 'gap'. */
  sourceRef: string;
  /** sha256 of the referenced media (or of the shot direction while unrendered). */
  sha256: string;
  /** Source in-point (ms). */
  inMs: number;
  /** Source out-point (ms), > inMs. Duration on the track = outMs - inMs. */
  outMs: number;
  /** Transition INTO this clip from the previous one. */
  transition?: { kind: TransitionKind; durationMs: number };
  /** Free string metadata (prompt, camera notes…). */
  metadata?: Record<string, string>;
}

export interface TimelineTrack {
  id: string;
  kind: 'video' | 'audio';
  clips: TimelineClip[];
}

export interface Timeline {
  schemaVersion: typeof TITAN_TIMELINE_SCHEMA;
  name: string;
  fps: number;
  tracks: TimelineTrack[];
}

export type TimelineOp =
  | { op: 'insert'; trackId: string; index: number; clip: TimelineClip }
  | { op: 'remove'; trackId: string; clipId: string }
  | { op: 'trim'; trackId: string; clipId: string; inMs: number; outMs: number }
  | { op: 'move'; clipId: string; fromTrackId: string; toTrackId: string; toIndex: number }
  | { op: 'replace'; trackId: string; clipId: string; clip: TimelineClip }
  | { op: 'addTrack'; track: { id: string; kind: 'video' | 'audio' } }
  | { op: 'removeTrack'; trackId: string }
  | { op: 'setTrackKind'; trackId: string; kind: 'video' | 'audio' }
  | { op: 'reorderTracks'; order: string[] }
  | { op: 'setMeta'; name: string; fps: number };

const HEX64 = /^[a-f0-9]{64}$/;

export function validateTimeline(t: Timeline): string[] {
  const errors: string[] = [];
  if (t.schemaVersion !== TITAN_TIMELINE_SCHEMA) errors.push('SCHEMA_UNSUPPORTED');
  if (!(t.fps > 0 && t.fps <= 240)) errors.push('FPS_OUT_OF_RANGE');
  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  for (const track of t.tracks) {
    if (!track.id || trackIds.has(track.id)) errors.push(`TRACK_ID_INVALID_OR_DUPLICATE:${track.id}`);
    trackIds.add(track.id);
    if (track.kind !== 'video' && track.kind !== 'audio') errors.push(`TRACK_KIND_INVALID:${track.id}`);
    for (const clip of track.clips) {
      if (!clip.id || clipIds.has(clip.id)) errors.push(`CLIP_ID_INVALID_OR_DUPLICATE:${clip.id}`);
      clipIds.add(clip.id);
      if (!HEX64.test(clip.sha256)) errors.push(`CLIP_SHA256_INVALID:${clip.id}`);
      if (!(Number.isFinite(clip.inMs) && clip.inMs >= 0 && clip.outMs > clip.inMs)) errors.push(`CLIP_RANGE_INVALID:${clip.id}`);
      if (clip.transition && !(clip.transition.durationMs >= 0 && clip.transition.durationMs <= clip.outMs - clip.inMs)) errors.push(`CLIP_TRANSITION_INVALID:${clip.id}`);
    }
  }
  return errors;
}

export function clipDurationMs(clip: TimelineClip): number { return clip.outMs - clip.inMs; }

export function trackDurationMs(track: TimelineTrack): number { return track.clips.reduce((sum, c) => sum + clipDurationMs(c), 0); }

export function timelineDurationMs(t: Timeline): number { return t.tracks.reduce((m, tr) => Math.max(m, trackDurationMs(tr)), 0); }

/** Record-time placement of every clip (derived, never stored). */
export function clipPlacements(t: Timeline): Array<{ trackId: string; clipId: string; startMs: number; endMs: number }> {
  const out: Array<{ trackId: string; clipId: string; startMs: number; endMs: number }> = [];
  for (const track of t.tracks) {
    let at = 0;
    for (const clip of track.clips) { out.push({ trackId: track.id, clipId: clip.id, startMs: at, endMs: at + clipDurationMs(clip) }); at += clipDurationMs(clip); }
  }
  return out;
}

/** Content hash of the exact cut: sha256 over canonical JSON (key order independent). */
export function hashTimeline(t: Timeline): string {
  return sha256(t);
}

function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function gapClip(id: string, durationMs: number): TimelineClip {
  return { id, sourceRef: GAP_SOURCE, sha256: GAP_SHA256, inMs: 0, outMs: durationMs };
}

/**
 * Build the editorial spine from a direction manifest: one video track (V1) of shots — each clip's
 * sha256 is the digest of the shot DIRECTION (it has not been rendered yet, and sourceRef says so) —
 * plus one audio track per audio cue. Gaps in the shot list become explicit gap clips.
 */
export function fromDirectionManifest(manifest: MediaDirectionManifest, opts: { fps?: number } = {}): Timeline {
  const fps = opts.fps ?? manifest.output.fps ?? 24;
  const video: TimelineClip[] = [];
  let at = 0;
  const shots = [...manifest.shots].sort((a, b) => a.startMs - b.startMs);
  for (const shot of shots) {
    if (shot.startMs > at) video.push(gapClip(`gap-before-${shot.id}`, shot.startMs - at));
    const start = Math.max(shot.startMs, at);
    if (shot.endMs <= start) continue; // overlapping/invalid shot — validateMediaDirection reports it
    video.push({
      id: `shot-${shot.id}`,
      sourceRef: `direction:shot/${shot.id}`,
      sha256: sha256(shot),
      inMs: 0,
      outMs: shot.endMs - start,
      metadata: { prompt: shot.description, camera: `${shot.camera.shotSize}/${shot.camera.angle}/${shot.camera.movement}`, lighting: shot.lighting },
    });
    at = shot.endMs;
  }
  const tracks: TimelineTrack[] = [{ id: 'V1', kind: 'video', clips: video }];
  for (const cue of manifest.audioTracks ?? []) {
    const clips: TimelineClip[] = [];
    if (cue.startMs > 0) clips.push(gapClip(`gap-before-${cue.id}`, cue.startMs));
    clips.push({ id: `audio-${cue.id}`, sourceRef: `direction:audio/${cue.id}`, sha256: sha256(cue), inMs: 0, outMs: cue.endMs - cue.startMs, metadata: { prompt: cue.description, kind: cue.kind } });
    tracks.push({ id: `A-${cue.id}`, kind: 'audio', clips });
  }
  return { schemaVersion: TITAN_TIMELINE_SCHEMA, name: manifest.title, fps, tracks };
}

// ── apply ────────────────────────────────────────────────────────────────────────────────────────────

function findTrack(t: Timeline, id: string): TimelineTrack {
  const track = t.tracks.find((tr) => tr.id === id);
  if (!track) throw new Error(`TIMELINE_OP_TRACK_NOT_FOUND:${id}`);
  return track;
}

function findClipIndex(track: TimelineTrack, clipId: string): number {
  const i = track.clips.findIndex((c) => c.id === clipId);
  if (i < 0) throw new Error(`TIMELINE_OP_CLIP_NOT_FOUND:${track.id}/${clipId}`);
  return i;
}

function applyOne(t: Timeline, op: TimelineOp): void {
  switch (op.op) {
    case 'insert': {
      const track = findTrack(t, op.trackId);
      if (t.tracks.some((tr) => tr.clips.some((c) => c.id === op.clip.id))) throw new Error(`TIMELINE_OP_DUPLICATE_CLIP:${op.clip.id}`);
      if (op.index < 0 || op.index > track.clips.length) throw new Error(`TIMELINE_OP_INDEX_OUT_OF_RANGE:${op.index}`);
      track.clips.splice(op.index, 0, clone(op.clip));
      return;
    }
    case 'remove': {
      const track = findTrack(t, op.trackId);
      track.clips.splice(findClipIndex(track, op.clipId), 1);
      return;
    }
    case 'trim': {
      const track = findTrack(t, op.trackId);
      const clip = track.clips[findClipIndex(track, op.clipId)];
      if (!(op.outMs > op.inMs && op.inMs >= 0)) throw new Error(`TIMELINE_OP_TRIM_INVALID:${op.clipId}`);
      clip.inMs = op.inMs; clip.outMs = op.outMs;
      return;
    }
    case 'move': {
      const from = findTrack(t, op.fromTrackId);
      const [clip] = from.clips.splice(findClipIndex(from, op.clipId), 1);
      const to = findTrack(t, op.toTrackId);
      if (op.toIndex < 0 || op.toIndex > to.clips.length) throw new Error(`TIMELINE_OP_INDEX_OUT_OF_RANGE:${op.toIndex}`);
      to.clips.splice(op.toIndex, 0, clip);
      return;
    }
    case 'replace': {
      const track = findTrack(t, op.trackId);
      if (op.clip.id !== op.clipId) throw new Error('TIMELINE_OP_REPLACE_ID_MISMATCH');
      track.clips[findClipIndex(track, op.clipId)] = clone(op.clip);
      return;
    }
    case 'addTrack': {
      if (t.tracks.some((tr) => tr.id === op.track.id)) throw new Error(`TIMELINE_OP_DUPLICATE_TRACK:${op.track.id}`);
      t.tracks.push({ id: op.track.id, kind: op.track.kind, clips: [] });
      return;
    }
    case 'removeTrack': {
      const track = findTrack(t, op.trackId);
      if (track.clips.length) throw new Error(`TIMELINE_OP_TRACK_NOT_EMPTY:${op.trackId}`);
      t.tracks = t.tracks.filter((tr) => tr.id !== op.trackId);
      return;
    }
    case 'setTrackKind': {
      findTrack(t, op.trackId).kind = op.kind;
      return;
    }
    case 'reorderTracks': {
      if (op.order.length !== t.tracks.length || op.order.some((id) => !t.tracks.some((tr) => tr.id === id))) throw new Error('TIMELINE_OP_REORDER_INVALID');
      t.tracks = op.order.map((id) => findTrack(t, id));
      return;
    }
    case 'setMeta': {
      t.name = op.name; t.fps = op.fps;
      return;
    }
    default: {
      const never: never = op;
      throw new Error(`TIMELINE_OP_UNKNOWN:${JSON.stringify(never)}`);
    }
  }
}

/** Pure: returns a new timeline; the input is never mutated. Throws on an op that does not apply. */
export function applyOps(ops: TimelineOp[], timeline: Timeline): Timeline {
  const t = clone(timeline);
  for (const op of ops) applyOne(t, op);
  return t;
}

// ── diff ─────────────────────────────────────────────────────────────────────────────────────────────

function sameExceptRange(a: TimelineClip, b: TimelineClip): boolean {
  return canonicalJson({ ...a, inMs: 0, outMs: 0 }) === canonicalJson({ ...b, inMs: 0, outMs: 0 });
}

/**
 * Structural diff. Ops are generated by SIMULATING them on a working copy (with the same applyOne the
 * consumer uses), so every emitted op is valid at the point it runs and applyOps(diff(a,b), a) ≡ b.
 * Order: remove vanished clips → edit surviving clips in place (trim / replace) → add tracks → place
 * every clip of b left-to-right (move if it exists elsewhere, insert if new) → drop emptied tracks →
 * reorder tracks → timeline metadata.
 */
export function diffTimelines(a: Timeline, b: Timeline): TimelineOp[] {
  const errs = [...validateTimeline(a), ...validateTimeline(b)];
  if (errs.length) throw new Error(`TIMELINE_INVALID:${errs.join(',')}`);
  const ops: TimelineOp[] = [];
  const work = clone(a);
  const emit = (op: TimelineOp) => { applyOne(work, op); ops.push(op); };
  const locate = (t: Timeline, clipId: string) => {
    for (const track of t.tracks) { const i = track.clips.findIndex((c) => c.id === clipId); if (i >= 0) return { track, index: i, clip: track.clips[i] }; }
    return null;
  };
  const target = new Map<string, TimelineClip>();
  for (const track of b.tracks) for (const clip of track.clips) target.set(clip.id, clip);

  // 1) removals
  for (const track of a.tracks) for (const clip of track.clips) if (!target.has(clip.id)) emit({ op: 'remove', trackId: track.id, clipId: clip.id });
  // 2) in-place edits of surviving clips
  for (const track of work.tracks) for (const clip of [...track.clips]) {
    const want = target.get(clip.id)!;
    if (canonicalJson(clip) === canonicalJson(want)) continue;
    if (sameExceptRange(clip, want)) emit({ op: 'trim', trackId: track.id, clipId: clip.id, inMs: want.inMs, outMs: want.outMs });
    else emit({ op: 'replace', trackId: track.id, clipId: clip.id, clip: clone(want) });
  }
  // 3) tracks that b adds / re-kinds
  for (const track of b.tracks) {
    const existing = work.tracks.find((tr) => tr.id === track.id);
    if (!existing) emit({ op: 'addTrack', track: { id: track.id, kind: track.kind } });
    else if (existing.kind !== track.kind) emit({ op: 'setTrackKind', trackId: track.id, kind: track.kind });
  }
  // 4) placement, left to right
  for (const track of b.tracks) {
    track.clips.forEach((want, index) => {
      const dest = work.tracks.find((tr) => tr.id === track.id)!;
      if (dest.clips[index]?.id === want.id) return;
      const found = locate(work, want.id);
      if (found) emit({ op: 'move', clipId: want.id, fromTrackId: found.track.id, toTrackId: track.id, toIndex: index });
      else emit({ op: 'insert', trackId: track.id, index, clip: clone(want) });
    });
  }
  // 5) tracks b no longer has (now empty — every clip was removed or moved out)
  for (const track of [...work.tracks]) if (!b.tracks.some((tr) => tr.id === track.id)) emit({ op: 'removeTrack', trackId: track.id });
  // 6) track order
  const order = b.tracks.map((tr) => tr.id);
  if (work.tracks.map((tr) => tr.id).join('\u0000') !== order.join('\u0000')) emit({ op: 'reorderTracks', order });
  // 7) metadata
  if (work.name !== b.name || work.fps !== b.fps) emit({ op: 'setMeta', name: b.name, fps: b.fps });
  return ops;
}

// ── plan / execute each clip through the sovereign video engine ──────────────────────────────────────

export interface ClipRenderOutput {
  /** Where the rendered media lives. */
  outputRef: string;
  /** sha256 of the rendered media bytes, computed by the executor. */
  sha256: string;
}

export type TimelineClipExecutor = (plan: Extract<VideoProductionPlan, { state: 'READY' }>, clip: TimelineClip) => Promise<ClipRenderOutput>;

export interface TimelineClipPlan {
  trackId: string;
  clipId: string;
  plan: VideoProductionPlan;
  executed: boolean;
  output?: ClipRenderOutput;
  failure?: string;
}

export interface TimelinePlanResult {
  timelineSha256: string;
  clips: TimelineClipPlan[];
  /** Ops that link rendered outputs into the timeline (replace sourceRef/sha256) — apply to get the rendered cut. */
  linkOps: TimelineOp[];
  renderedTimeline: Timeline;
  renderedTimelineSha256: string;
  producedCount: number;
  heldCount: number;
}

/**
 * Plan every non-gap VIDEO clip via planVideoProduction (licence gate ON — commercial by default), and
 * execute READY plans through the INJECTED executor only. No executor ⇒ nothing executes (planned only).
 * An executor output with a malformed digest is rejected, never linked.
 */
export async function planTimelineClips(
  timeline: Timeline,
  opts: { node: VideoComputeNode; tenantId: string; operatorId: string; licence?: VideoLicenceOptions; qualityTier?: SovereignVideoTask['qualityTier']; executor?: TimelineClipExecutor },
): Promise<TimelinePlanResult> {
  const errs = validateTimeline(timeline);
  if (errs.length) throw new Error(`TIMELINE_INVALID:${errs.join(',')}`);
  const licence = opts.licence ?? { commercialUse: true };
  const timelineSha256 = hashTimeline(timeline);
  const clips: TimelineClipPlan[] = [];
  const linkOps: TimelineOp[] = [];
  for (const track of timeline.tracks) {
    if (track.kind !== 'video') continue;
    for (const clip of track.clips) {
      if (clip.sourceRef === GAP_SOURCE) continue;
      const frames = Math.max(1, Math.round((clipDurationMs(clip) / 1000) * timeline.fps));
      const task: SovereignVideoTask = {
        taskId: `timeline-${timelineSha256.slice(0, 12)}-${clip.id}`,
        tenantId: opts.tenantId,
        operatorId: opts.operatorId,
        operation: 'TEXT_TO_VIDEO',
        prompt: clip.metadata?.prompt ?? clip.sourceRef,
        frameRange: { start: 0, end: frames },
        controls: [],
        classified: false,
        allowNetwork: false,
        qualityTier: opts.qualityTier ?? 'PREVIEW',
      };
      const plan = planVideoProduction(task, opts.node, undefined, licence);
      const entry: TimelineClipPlan = { trackId: track.id, clipId: clip.id, plan, executed: false };
      if (plan.state === 'READY' && opts.executor) {
        try {
          const output = await opts.executor(plan, clip);
          if (!output || !HEX64.test(String(output.sha256)) || !String(output.outputRef ?? '').trim()) {
            entry.failure = 'EXECUTOR_OUTPUT_REJECTED: missing outputRef or malformed sha256';
          } else {
            entry.executed = true;
            entry.output = { outputRef: output.outputRef, sha256: output.sha256 };
            linkOps.push({ op: 'replace', trackId: track.id, clipId: clip.id, clip: { ...clone(clip), sourceRef: output.outputRef, sha256: output.sha256, metadata: { ...(clip.metadata ?? {}), renderedFrom: clip.sourceRef, renderedBy: plan.modelProfile } } });
          }
        } catch (error) {
          entry.failure = `EXECUTOR_FAILED: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      clips.push(entry);
    }
  }
  const renderedTimeline = applyOps(linkOps, timeline);
  return {
    timelineSha256, clips, linkOps, renderedTimeline, renderedTimelineSha256: hashTimeline(renderedTimeline),
    producedCount: clips.filter((c) => c.executed).length,
    heldCount: clips.filter((c) => c.plan.state === 'CONFIG_HOLD').length,
  };
}
