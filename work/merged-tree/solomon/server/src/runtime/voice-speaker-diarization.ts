// Solomon voice speaker diarization + live speaker identification.
//
// This is the AUDIO half of the operator's "isolate the person talking" goal. It
// answers two distinct questions over a single, testable seam:
//
//   OFFLINE — "who spoke when?"  Segment a recorded clip into speaker turns
//             (start/end + a cluster id), then optionally attach an enrolled
//             identity to each turn.
//   LIVE    — "who is this voice, right now?"  Embed one VAD-gated utterance and
//             cosine-match it against enrolled speaker profiles.
//
// Doctrine ([[tss-identity-gating-doctrine]]): speaker identity here is
// PERSONALIZE-ONLY — it addresses a person by name and attributes turns; it NEVER
// gates a Solomon action. The fail-closed authorization gate belongs to Kingmaker.
//
// Truth contract:
//   * Fail closed. A missing/invalid embedding, an absent runtime, or a below-
//     threshold match all resolve to an HONEST negative ('unknown' / 'unavailable')
//     — this module NEVER fabricates an identity to fill a gap.
//   * Voiceprints are irrevocable biometric data. Only L2-normalized centroids are
//     retained in-memory; list() exposes metadata only (never the raw vector).
//
// Decoupling: the sherpa-onnx speaker-embedding extractor and the offline
// diarizer are injected as backends (SpeakerEmbedder / DiarizationBackend). The
// logic — cosine matching, threshold, enroll/identify/list, turn labeling, and the
// Reverb-model blocklist — is fully unit-testable with a fake embedder and needs no
// real model files. When no real backend is wired (staged sherpa binaries absent in
// a worktree), the default backends report `available: false` and every operation
// degrades to an honest "runtime unavailable" — never a silent fake.

import { existsSync } from 'node:fs';
import path from 'node:path';

export const VOICE_SPEAKER_DIARIZATION_VERSION = 'solomon-voice-speaker-diarization-v1' as const;

// ── COMMERCIAL LICENSE LANDMINE — HARD REJECT ───────────────────────────────
//
// `sherpa-onnx-reverb-diarization-v1` (and its v2 sibling) is Rev's "Reverb"
// diarization model, published under a NON-COMMERCIAL license. Solomon ships
// commercially, so that model id is BLOCKLISTED everywhere a diarization /
// segmentation model is selected or downloaded. The permissive replacement is
// pyannote-segmentation-3.0 (MIT). Selection fails closed with a logged reason
// rather than silently downgrading, so a Reverb model can never slip into a
// distributed build.
export const BLOCKED_DIARIZATION_MODELS: readonly string[] = [
  'sherpa-onnx-reverb-diarization-v1',
  'sherpa-onnx-reverb-diarization-v2',
  'reverb-diarization-v1',
  'reverb-diarization-v2',
];

// Permissive defaults (licenses confirmed 2026-08).
export const DEFAULT_SEGMENTATION_MODEL = 'pyannote-segmentation-3.0'; // MIT
export const DEFAULT_SEGMENTATION_LICENSE = 'MIT (pyannote-segmentation-3.0)';
export const DEFAULT_EMBEDDING_MODEL = '3dspeaker-campplus-sv-zh-en'; // 3D-Speaker CAM++
export const DEFAULT_EMBEDDING_LICENSE = 'Apache-2.0 (3D-Speaker CAM++ via sherpa-onnx)';

/** Default cosine acceptance bar. Same-speaker/same-mic cosine on the vendored
 * CAM++ model runs ~0.7-0.9; unrelated voices ~0.0-0.35, so 0.5 separates with
 * margin. Aligned with the desktop voice-registry MATCH_THRESHOLD. */
export const DEFAULT_MATCH_THRESHOLD = 0.5;

/** TRUE if `modelId` names the non-commercial Reverb diarization model in any of
 * its known spellings. Matches the explicit blocklist OR the generic
 * reverb+diariz signature so a renamed variant is still caught. */
export function isBlockedDiarizationModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  const id = String(modelId).trim().toLowerCase();
  if (!id) return false;
  if (BLOCKED_DIARIZATION_MODELS.some((b) => b.toLowerCase() === id)) return true;
  return id.includes('reverb') && (id.includes('diariz') || id.includes('diarisation') || id.includes('diarization'));
}

export interface DiarizationModelSelection {
  ok: true;
  segmentationModel: string;
  segmentationLicense: string;
  embeddingModel: string;
  embeddingLicense: string;
}

export interface DiarizationModelRejection {
  ok: false;
  rejectedModel: string;
  reason: string;
  suggestedReplacement: string;
}

/**
 * Resolve the segmentation + embedding models to use, rejecting the Reverb NC
 * model outright. Any request naming a blocklisted model fails closed (never
 * downgraded to a default silently) and logs the rejection.
 */
export function selectDiarizationModels(request: {
  segmentationModel?: string;
  embeddingModel?: string;
} = {}): DiarizationModelSelection | DiarizationModelRejection {
  const seg = (request.segmentationModel ?? DEFAULT_SEGMENTATION_MODEL).trim() || DEFAULT_SEGMENTATION_MODEL;
  const emb = (request.embeddingModel ?? DEFAULT_EMBEDDING_MODEL).trim() || DEFAULT_EMBEDDING_MODEL;

  for (const candidate of [seg, emb]) {
    if (isBlockedDiarizationModel(candidate)) {
      const reason = `Reverb diarization model "${candidate}" is NON-COMMERCIAL and is blocklisted for a commercially-shipped build; use ${DEFAULT_SEGMENTATION_MODEL} (MIT).`;
      // eslint-disable-next-line no-console
      console.warn(`[voice-speaker-diarization] REJECTED model: ${reason}`);
      return { ok: false, rejectedModel: candidate, reason, suggestedReplacement: DEFAULT_SEGMENTATION_MODEL };
    }
  }

  return {
    ok: true,
    segmentationModel: seg,
    segmentationLicense: seg === DEFAULT_SEGMENTATION_MODEL ? DEFAULT_SEGMENTATION_LICENSE : `caller-supplied (${seg})`,
    embeddingModel: emb,
    embeddingLicense: emb === DEFAULT_EMBEDDING_MODEL ? DEFAULT_EMBEDDING_LICENSE : `caller-supplied (${emb})`,
  };
}

// ── Injected backends ───────────────────────────────────────────────────────

/** Produces an L2-normalized speaker embedding from mono PCM. Wraps the sherpa-onnx
 * SpeakerEmbeddingExtractor (CAM++) in production; a fake in tests. */
export interface SpeakerEmbedder {
  readonly available: boolean;
  readonly dim: number;
  readonly modelId: string;
  /** Return an L2-normalized embedding, or null on failure (too short, load error). */
  embed(pcm: Float32Array, sampleRate: number): Promise<number[] | null>;
}

/** One raw diarization turn as produced by the segmentation+clustering backend:
 * a time span assigned to an anonymous cluster (speaker index). */
export interface RawSpeakerTurn {
  startSec: number;
  endSec: number;
  /** Anonymous cluster label from the diarizer (e.g. 0, 1, 2 or "spk0"). */
  cluster: number | string;
}

/** Offline speaker diarization backend. Wraps sherpa-onnx OfflineSpeakerDiarization
 * (pyannote-segmentation-3.0 + CAM++ embeddings + clustering) in production. */
export interface DiarizationBackend {
  readonly available: boolean;
  readonly segmentationModel: string;
  readonly embeddingModel: string;
  diarize(pcm: Float32Array, sampleRate: number, opts?: { numSpeakers?: number }): Promise<RawSpeakerTurn[]>;
}

// ── Enrolled profiles + identity results ────────────────────────────────────

interface SpeakerProfile {
  id: string;
  label: string;
  /** Running L2-normalized centroid direction of enrolled voiceprints (biometric). */
  centroid: number[];
  samples: number;
  dim: number;
  enrolledAt: string;
  updatedAt: string;
}

export interface SpeakerProfileInfo {
  id: string;
  label: string;
  samples: number;
  dim: number;
  enrolledAt: string;
  updatedAt: string;
}

/**
 * A durable-local biometric snapshot of one enrolled voiceprint. Carries the
 * L2-normalized centroid so recognition survives a relaunch. Local-only: this
 * shape is written to the operator's per-node store and never leaves the machine.
 */
export interface PersistedSpeakerProfile {
  id: string;
  label: string;
  centroid: number[];
  samples: number;
  dim: number;
  enrolledAt: string;
  updatedAt: string;
}

export type SpeakerIdentityKind = 'known' | 'unknown' | 'unavailable';

export interface SpeakerIdentity {
  kind: SpeakerIdentityKind;
  /** The enrolled label when kind === 'known', else null. NEVER a guess. */
  label: string | null;
  id: string | null;
  similarity: number | null;
  threshold: number;
  reason: string;
}

export interface EnrollResult {
  ok: boolean;
  profile?: SpeakerProfileInfo;
  reason: string;
}

/** One diarized turn with an attached (personalize-only) identity. */
export interface LabeledSpeakerTurn {
  startSec: number;
  endSec: number;
  cluster: number | string;
  identity: SpeakerIdentity;
}

export interface DiarizationResult {
  ok: boolean;
  turns: LabeledSpeakerTurn[];
  segmentationModel: string;
  embeddingModel: string;
  reason: string;
}

export interface VoiceSpeakerDiarizationStatus {
  version: typeof VOICE_SPEAKER_DIARIZATION_VERSION;
  embeddingAvailable: boolean;
  diarizationAvailable: boolean;
  segmentationModel: string;
  embeddingModel: string;
  enrolledSpeakers: number;
  matchThreshold: number;
  disclosure: string;
}

export interface VoiceSpeakerDiarizationOptions {
  embedder: SpeakerEmbedder;
  diarizer: DiarizationBackend;
  matchThreshold?: number;
  /** Minimum utterance duration (seconds) accepted for a stable live voiceprint. */
  minUtteranceSec?: number;
}

// ── Cosine helpers (embeddings are L2-normalized; normalize defensively) ─────

function l2norm(v: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < v.length; i += 1) s += v[i] * v[i];
  return Math.sqrt(s);
}

function isValidEmbedding(v: unknown): v is number[] {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

function cosine(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += a[i] * b[i];
  const denom = (l2norm(a) || 1) * (l2norm(b) || 1);
  return dot / denom;
}

function slugify(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'speaker';
}

/**
 * The diarization + live speaker-ID engine. Construct it with an embedder and a
 * diarizer backend (real or fake). All identity resolution is fail-closed and
 * never fabricated.
 */
export class VoiceSpeakerDiarization {
  private readonly embedder: SpeakerEmbedder;
  private readonly diarizer: DiarizationBackend;
  private readonly threshold: number;
  private readonly minUtteranceSec: number;
  private readonly profiles = new Map<string, SpeakerProfile>();

  constructor(opts: VoiceSpeakerDiarizationOptions) {
    this.embedder = opts.embedder;
    this.diarizer = opts.diarizer;
    this.threshold = opts.matchThreshold ?? DEFAULT_MATCH_THRESHOLD;
    this.minUtteranceSec = opts.minUtteranceSec ?? 0.2;
  }

  get matchThreshold(): number { return this.threshold; }

  /**
   * Enroll (or extend) a speaker profile from one or more L2-normalized
   * voiceprints. The stored centroid is the L2-normalized mean of all enrolled
   * vectors, so it grows more robust as more samples arrive. Re-enrolling an
   * existing label merges into that profile.
   */
  enroll(label: string, embeddings: number[][]): EnrollResult {
    const name = (label ?? '').trim();
    if (!name) return { ok: false, reason: 'empty label' };
    const usable = (embeddings ?? []).filter(isValidEmbedding);
    if (usable.length === 0) return { ok: false, reason: 'no valid embeddings' };
    const dim = usable[0].length;
    if (usable.some((e) => e.length !== dim)) return { ok: false, reason: 'inconsistent embedding dimensions' };

    const now = new Date().toISOString();
    const existing = [...this.profiles.values()].find((p) => p.label.toLowerCase() === name.toLowerCase());

    // Accumulate the sum of L2-normalized samples so the centroid is a true mean
    // direction across old + new samples.
    const prior = existing ? existing.centroid.map((x) => x * existing.samples) : new Array(dim).fill(0);
    if (existing && existing.dim !== dim) return { ok: false, reason: 'embedding dim differs from enrolled profile' };
    const sum = prior.slice();
    for (const e of usable) {
      const n = l2norm(e) || 1;
      for (let i = 0; i < dim; i += 1) sum[i] += e[i] / n;
    }
    const totalSamples = (existing ? existing.samples : 0) + usable.length;
    const sumNorm = l2norm(sum) || 1;
    const centroid = sum.map((x) => x / sumNorm);

    const profile: SpeakerProfile = existing
      ? { ...existing, centroid, samples: totalSamples, dim, updatedAt: now }
      : { id: `spk-${slugify(name)}-${this.profiles.size + 1}`, label: name, centroid, samples: totalSamples, dim, enrolledAt: now, updatedAt: now };
    this.profiles.set(profile.id, profile);
    return { ok: true, profile: this.toInfo(profile), reason: existing ? 'profile_updated' : 'profile_enrolled' };
  }

  /**
   * Identify a single L2-normalized voiceprint against enrolled profiles.
   * Fail-closed: invalid embedding → 'unavailable'; no enrolled speakers or a
   * below-threshold best match → 'unknown'. Never fabricates a label.
   */
  identify(embedding: number[] | null): SpeakerIdentity {
    if (!isValidEmbedding(embedding)) {
      return { kind: 'unavailable', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'invalid_or_missing_embedding' };
    }
    const profiles = [...this.profiles.values()];
    if (profiles.length === 0) {
      return { kind: 'unknown', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'no_enrolled_speakers' };
    }
    let best: SpeakerProfile | null = null;
    let bestScore = -Infinity;
    for (const p of profiles) {
      const score = cosine(embedding, p.centroid);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    if (best && bestScore >= this.threshold) {
      return { kind: 'known', label: best.label, id: best.id, similarity: bestScore, threshold: this.threshold, reason: 'match_above_threshold' };
    }
    return { kind: 'unknown', label: null, id: null, similarity: Number.isFinite(bestScore) ? bestScore : null, threshold: this.threshold, reason: 'below_threshold' };
  }

  /**
   * Live "who is this voice right now": embed one VAD-gated utterance and identify
   * it. Honest 'unavailable' when the embedding runtime is not wired or the
   * utterance is unusable — never a fabricated identity.
   */
  async identifyUtterance(pcm: Float32Array, sampleRate: number): Promise<SpeakerIdentity> {
    if (!this.embedder.available) {
      return { kind: 'unavailable', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'speaker embedding runtime unavailable' };
    }
    if (!pcm || pcm.length < Math.floor(this.minUtteranceSec * sampleRate)) {
      return { kind: 'unavailable', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'utterance_too_short' };
    }
    let emb: number[] | null = null;
    try {
      emb = await this.embedder.embed(pcm, sampleRate);
    } catch {
      emb = null;
    }
    if (!isValidEmbedding(emb)) {
      return { kind: 'unavailable', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'embedding_failed' };
    }
    return this.identify(emb);
  }

  /**
   * Offline "who spoke when": segment a clip into speaker turns and, when the
   * embedding runtime is available, attach an enrolled identity to each turn by
   * re-embedding that turn's audio slice. Honest failure when the diarization
   * runtime is unavailable.
   */
  async diarizeClip(pcm: Float32Array, sampleRate: number, opts: { numSpeakers?: number } = {}): Promise<DiarizationResult> {
    if (!this.diarizer.available) {
      return {
        ok: false,
        turns: [],
        segmentationModel: this.diarizer.segmentationModel,
        embeddingModel: this.diarizer.embeddingModel,
        reason: 'diarization runtime unavailable',
      };
    }
    let raw: RawSpeakerTurn[];
    try {
      raw = await this.diarizer.diarize(pcm, sampleRate, opts);
    } catch (err) {
      return {
        ok: false,
        turns: [],
        segmentationModel: this.diarizer.segmentationModel,
        embeddingModel: this.diarizer.embeddingModel,
        reason: `diarization_failed: ${String((err as Error)?.message ?? err).slice(0, 120)}`,
      };
    }

    const turns: LabeledSpeakerTurn[] = [];
    for (const t of raw) {
      let identity: SpeakerIdentity;
      if (this.embedder.available && this.profiles.size > 0) {
        const from = Math.max(0, Math.floor(t.startSec * sampleRate));
        const to = Math.min(pcm.length, Math.floor(t.endSec * sampleRate));
        const slice = to > from ? pcm.subarray(from, to) : new Float32Array(0);
        if (slice.length >= Math.floor(this.minUtteranceSec * sampleRate)) {
          let emb: number[] | null = null;
          try { emb = await this.embedder.embed(slice, sampleRate); } catch { emb = null; }
          identity = this.identify(emb);
        } else {
          identity = { kind: 'unknown', label: null, id: null, similarity: null, threshold: this.threshold, reason: 'turn_too_short_to_label' };
        }
      } else {
        // No embedder or nobody enrolled: report anonymous clusters honestly.
        identity = {
          kind: this.embedder.available ? 'unknown' : 'unavailable',
          label: null,
          id: null,
          similarity: null,
          threshold: this.threshold,
          reason: this.embedder.available ? 'no_enrolled_speakers' : 'speaker embedding runtime unavailable',
        };
      }
      turns.push({ startSec: t.startSec, endSec: t.endSec, cluster: t.cluster, identity });
    }

    return {
      ok: true,
      turns,
      segmentationModel: this.diarizer.segmentationModel,
      embeddingModel: this.diarizer.embeddingModel,
      reason: 'ok',
    };
  }

  /** Enrolled profiles as metadata only — the raw biometric centroid is never exposed. */
  list(): SpeakerProfileInfo[] {
    return [...this.profiles.values()].map((p) => this.toInfo(p));
  }

  /**
   * DURABLE-LOCAL biometric snapshot. Unlike list(), this INCLUDES the L2-normalized
   * centroid, because a durable voiceprint that survives a relaunch is the whole point
   * of Siri-style enrollment. It is named "persistence" (not "export") deliberately:
   * this vector is irrevocable biometric data and must ONLY ever be written to the
   * operator's own local per-node store — it must NEVER leave the machine, ride an
   * outbound channel, or appear in an answer. The egress firewall + SAFE_LOCAL
   * boundary keep it local; this method only hands it to the local persistence layer.
   */
  snapshotForPersistence(): PersistedSpeakerProfile[] {
    return [...this.profiles.values()].map((p) => ({
      id: p.id,
      label: p.label,
      centroid: p.centroid.slice(),
      samples: p.samples,
      dim: p.dim,
      enrolledAt: p.enrolledAt,
      updatedAt: p.updatedAt,
    }));
  }

  /**
   * Restore enrolled voiceprints from a durable-local snapshot (e.g. after a
   * relaunch). Invalid entries are skipped rather than trusted — a corrupt centroid
   * must never masquerade as an enrolled identity. Returns the count actually loaded.
   */
  restoreFromPersistence(profiles: readonly PersistedSpeakerProfile[]): number {
    let loaded = 0;
    for (const p of profiles ?? []) {
      if (!p || typeof p.id !== 'string' || typeof p.label !== 'string') continue;
      if (!isValidEmbedding(p.centroid)) continue;
      const dim = p.centroid.length;
      // Re-normalize defensively: a stored centroid should already be unit-norm, but
      // matching relies on it, so never trust the persisted magnitude.
      const norm = l2norm(p.centroid) || 1;
      const centroid = p.centroid.map((x) => x / norm);
      this.profiles.set(p.id, {
        id: p.id,
        label: p.label,
        centroid,
        samples: Number.isFinite(p.samples) && p.samples > 0 ? Math.floor(p.samples) : 1,
        dim,
        enrolledAt: typeof p.enrolledAt === 'string' && p.enrolledAt ? p.enrolledAt : new Date().toISOString(),
        updatedAt: typeof p.updatedAt === 'string' && p.updatedAt ? p.updatedAt : new Date().toISOString(),
      });
      loaded += 1;
    }
    return loaded;
  }

  /** Remove one enrolled profile by id. Returns true if it existed. */
  forget(id: string): boolean {
    return this.profiles.delete(id);
  }

  status(): VoiceSpeakerDiarizationStatus {
    const embeddingAvailable = this.embedder.available;
    const diarizationAvailable = this.diarizer.available;
    return {
      version: VOICE_SPEAKER_DIARIZATION_VERSION,
      embeddingAvailable,
      diarizationAvailable,
      segmentationModel: this.diarizer.segmentationModel,
      embeddingModel: this.embedder.modelId || this.diarizer.embeddingModel,
      enrolledSpeakers: this.profiles.size,
      matchThreshold: this.threshold,
      disclosure: !embeddingAvailable && !diarizationAvailable
        ? 'Speaker embedding and diarization runtimes are both unavailable on this host. "Who spoke when" and live speaker-ID fail closed to honest "unavailable"; no identity is ever guessed.'
        : !diarizationAvailable
          ? 'Live speaker-ID is available; offline diarization runtime is unavailable and fails closed.'
          : !embeddingAvailable
            ? 'Offline diarization is available; the speaker-embedding runtime is unavailable, so turns are reported as anonymous clusters (no identity attached).'
            : 'Speaker diarization and live speaker-ID are available; identities are personalize-only and never gate an action.',
    };
  }

  private toInfo(p: SpeakerProfile): SpeakerProfileInfo {
    return { id: p.id, label: p.label, samples: p.samples, dim: p.dim, enrolledAt: p.enrolledAt, updatedAt: p.updatedAt };
  }
}

/** Convenience constructor. */
export function createVoiceSpeakerDiarization(opts: VoiceSpeakerDiarizationOptions): VoiceSpeakerDiarization {
  return new VoiceSpeakerDiarization(opts);
}

// ── Default (honest-unavailable) backends ───────────────────────────────────
//
// When the staged sherpa runtime + models are absent (e.g. a fresh worktree), the
// default backends report `available: false` and every operation degrades to an
// honest "runtime unavailable". They detect model-file PRESENCE only for the
// disclosure; they never claim to embed/diarize without a wired runtime. A real
// sherpa-onnx binding can be injected in its place without touching this logic.

function envPath(key: string, fallback: string): string {
  const v = (process.env[key] ?? '').trim();
  return v ? path.resolve(v) : fallback;
}

/** Presence detection for the staged speaker-embedding (CAM++) model. */
export function stagedSpeakerModelPath(repoRoot: string): string {
  return envPath('SOLOMON_SPEAKER_MODEL', path.join(repoRoot, '.solomon-models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'));
}

/** Presence detection for the staged pyannote segmentation model. */
export function stagedSegmentationModelPath(repoRoot: string): string {
  return envPath('SOLOMON_SEGMENTATION_MODEL', path.join(repoRoot, '.solomon-models', 'speaker-id', 'pyannote-segmentation-3.0.onnx'));
}

/** Honest presence report for the staged diarization/speaker models (files only —
 * presence is not a claim of live readiness). */
export function stagedModelPresence(repoRoot: string): { speakerModel: boolean; segmentationModel: boolean } {
  return {
    speakerModel: existsSync(stagedSpeakerModelPath(repoRoot)),
    segmentationModel: existsSync(stagedSegmentationModelPath(repoRoot)),
  };
}

/**
 * An embedder that is honest about NOT being wired. It reports availability from
 * model-file presence but, lacking a live sherpa binding here, returns null when
 * asked to embed (never a fabricated vector). Real embedding runs through the
 * speaker_id.py sidecar / a sherpa-onnx binding injected in production.
 */
export function createUnavailableEmbedder(_repoRoot: string): SpeakerEmbedder {
  // Model-file presence alone is NOT readiness: without a wired sherpa binding
  // in-process this embedder cannot produce a real voiceprint, so it reports
  // `available: false` and returns null rather than a fabricated vector.
  return {
    available: false,
    dim: 192,
    modelId: DEFAULT_EMBEDDING_MODEL,
    async embed() { return null; },
  };
}

/** A diarizer that reports unavailable and resolves its models through the Reverb
 * blocklist at construction (so even the honest-unavailable path can never name a
 * non-commercial model). */
export function createUnavailableDiarizer(_repoRoot: string): DiarizationBackend {
  const selection = selectDiarizationModels();
  const seg = selection.ok ? selection.segmentationModel : DEFAULT_SEGMENTATION_MODEL;
  const emb = selection.ok ? selection.embeddingModel : DEFAULT_EMBEDDING_MODEL;
  return {
    available: false, // no live sherpa binding wired in-process
    segmentationModel: seg,
    embeddingModel: emb,
    async diarize() { return []; },
  };
}

/**
 * Build a diarization engine with the default honest-unavailable backends. In a
 * worktree with no staged binaries this yields a fully functional object whose
 * offline/live operations fail closed — while the enroll/identify/list LOGIC
 * remains exercisable with injected fakes in tests.
 */
export function createDefaultVoiceSpeakerDiarization(repoRoot: string): VoiceSpeakerDiarization {
  return new VoiceSpeakerDiarization({
    embedder: createUnavailableEmbedder(repoRoot),
    diarizer: createUnavailableDiarizer(repoRoot),
  });
}
