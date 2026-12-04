// ── ACTIVE-SPEAKER FUSION ────────────────────────────────────────────────────────
// Binds the two halves of "who is talking" into one answer:
//   • AUDIO  (server/src/runtime/voice-speaker-diarization.ts → SpeakerIdentity):
//     "who is this VOICE" — an enrolled name, or unknown/unavailable.
//   • VISUAL (app/src/dashboard/vision/active-speaker-core.ts → rankSpeakers):
//     "which FACE is speaking" — mouth-motion ranked faces.
// Pure + boundary-agnostic: it consumes the two OUTPUTS as plain data (no cross-import
// of the app/server modules), so it runs server-side and is testable with neither sherpa
// nor MediaPipe. Fail-closed: a binding requires BOTH channels to be confident; it never
// invents a name or a face. Identity is PERSONALIZE-only — it never gates an action.

export type FusionKind = 'bound' | 'voice-only' | 'face-only' | 'none' | 'unavailable';

/** The audio half's result (structurally the diarizer's SpeakerIdentity). */
export interface AudioIdentitySignal {
  kind: 'known' | 'unknown' | 'unavailable';
  label: string | null;      // enrolled name when known, else null (never a guess)
  similarity: number | null; // 0..1 cosine similarity when known
}

/** One visually-ranked face (structurally the visual core's SpeakerRanking). */
export interface VisualSpeakerSignal {
  id: string;
  likelihood: number; // 0..1 speaking-likelihood
  speaking: boolean;
}

export interface FusedSpeaker {
  kind: FusionKind;
  label: string | null;            // the enrolled voice name, when audio is known
  faceId: string | null;           // the speaking face, when visual is clear
  audioSimilarity: number | null;
  visualLikelihood: number | null;
  confidence: number;              // 0..1 combined
  reason: string;
}

/** A visual pick only counts when the top speaking face LEADS the runner-up by this
 * margin — two mouths moving at once is ambiguous, not a binding. */
export const VISUAL_LEAD_MARGIN = 0.1;

const round3 = (n: number): number => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

/** The single clearly-speaking face, or null when none/ambiguous. */
export function pickClearVisualSpeaker(rankings: readonly VisualSpeakerSignal[]): { id: string; likelihood: number } | null {
  const speaking = rankings.filter((r) => r.speaking && Number.isFinite(r.likelihood)).slice().sort((a, b) => b.likelihood - a.likelihood);
  if (speaking.length === 0) return null;
  const top = speaking[0];
  const second = speaking[1];
  if (second && top.likelihood - second.likelihood < VISUAL_LEAD_MARGIN) return null; // co-speaking → ambiguous
  return { id: top.id, likelihood: top.likelihood };
}

/** Fuse the audio identity with the visual rankings captured in the SAME time window. */
export function fuseActiveSpeaker(audio: AudioIdentitySignal, visualRankings: readonly VisualSpeakerSignal[] = []): FusedSpeaker {
  if (audio.kind === 'unavailable') {
    return { kind: 'unavailable', label: null, faceId: null, audioSimilarity: null, visualLikelihood: null, confidence: 0, reason: 'Audio speaker-ID is unavailable; nothing bound.' };
  }
  const visual = pickClearVisualSpeaker(visualRankings);
  const audioKnown = audio.kind === 'known' && typeof audio.label === 'string' && audio.label.length > 0;

  if (audioKnown && visual) {
    return {
      kind: 'bound', label: audio.label, faceId: visual.id,
      audioSimilarity: audio.similarity, visualLikelihood: visual.likelihood,
      confidence: round3(((audio.similarity ?? 0) + visual.likelihood) / 2),
      reason: `Bound voice "${audio.label}" to the speaking face ${visual.id}.`,
    };
  }
  if (audioKnown) {
    return {
      kind: 'voice-only', label: audio.label, faceId: null,
      audioSimilarity: audio.similarity, visualLikelihood: visual?.likelihood ?? null,
      confidence: round3(audio.similarity ?? 0),
      reason: `Heard "${audio.label}", but no single face is clearly speaking.`,
    };
  }
  if (visual) {
    return {
      kind: 'face-only', label: null, faceId: visual.id,
      audioSimilarity: audio.similarity, visualLikelihood: visual.likelihood,
      confidence: round3(visual.likelihood),
      reason: `Face ${visual.id} is speaking, but the voice is not enrolled.`,
    };
  }
  return { kind: 'none', label: null, faceId: null, audioSimilarity: audio.similarity, visualLikelihood: null, confidence: 0, reason: 'No confident speaker on either channel.' };
}
