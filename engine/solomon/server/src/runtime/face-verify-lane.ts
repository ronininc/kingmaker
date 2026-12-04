// FACE-VERIFY LANE — a GOVERNED, OFF-BY-DEFAULT capability, license-clean like the vision-grounding lane.
//
// Model: fal/AuraFace-v1 (https://huggingface.co/fal/AuraFace-v1) — Apache-2.0, an InsightFace-compatible
// ArcFace-style 512-d face embedder. Apache-2.0 CLEARS our license gate (same gate that rejected the
// NVIDIA non-commercial and Fish Audio weights), so it is permitted to ship.
//
// WHY IT EXISTS — a NARROW, consented use only: when the operator already has a decision-maker's PUBLIC
// business headshot (their LinkedIn / company-site / press photo) and the same person appears in ANOTHER
// public profile, this VERIFIES the two are the same person so the brief attaches the right photo and
// does not mislabel someone. That is identity RESOLUTION of a named business contact from PUBLIC sources.
//
// WHAT IT IS NOT — and the lane refuses by construction:
//   • It NEVER identifies an UNKNOWN face. verify(a, b) compares two supplied images and returns a
//     similarity; there is no gallery/search/1-to-many "who is this" path in this interface.
//   • It NEVER runs on a live camera / CCTV / God's Eye feed. Inputs are still images the operator
//     supplied or that were found on the named contact's own public profiles.
//   • It is OFF unless the operator explicitly enables it AND the model asset is provisioned; a missing
//     asset or a disabled flag makes every call a graceful no-op (the brief simply keeps "found" state).
// Scope matches the operator doctrine: read the CONTEXT/public presence around a business contact, never
// scan people. Enrollment, watchlists and 1-to-many matching are intentionally NOT part of this contract.

export const AURAFACE_MODEL = Object.freeze({
  id: 'fal/AuraFace-v1',
  source: 'https://huggingface.co/fal/AuraFace-v1',
  license: 'Apache-2.0',
  kind: 'face-embedding',
  dim: 512,
  note: 'InsightFace-compatible ArcFace embedder. Verification only (1:1), public still images only.',
});

export interface FaceVerifyInput {
  /** The reference headshot already attached to the contact (their public business photo). */
  reference: { bytes: Uint8Array; source: string };
  /** A candidate photo found on ANOTHER public profile of the SAME named contact. */
  candidate: { bytes: Uint8Array; source: string };
  /** The contact this comparison is scoped to — the lane only ever confirms an already-named person. */
  contactId: string;
}

export interface FaceVerifyResult {
  ok: boolean;
  /** cosine similarity in [0,1]; undefined when the lane is off / unprovisioned. */
  similarity?: number;
  /** true only above the match threshold — "these two public photos are the same person". */
  sameSubject?: boolean;
  reason?: string;
  model: typeof AURAFACE_MODEL;
}

export interface FaceEmbedder {
  /** Compute a 512-d embedding for ONE face image. No detection-across-a-scene, no gallery. */
  embed(image: Uint8Array): Promise<Float32Array | null>;
}

const MATCH_THRESHOLD = 0.42; // ArcFace cosine; conservative — a miss keeps "found", never a false match

function enabled(): boolean {
  return process.env.SOLOMON_FACE_VERIFY === '1'; // explicit operator opt-in; default OFF
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : Math.max(0, Math.min(1, dot / d));
}

/**
 * Verify two PUBLIC still photos are the same named contact. Off by default and a no-op without an
 * embedder — it can only ever CONFIRM a photo the operator already tied to a named business contact.
 */
export async function verifyPublicHeadshot(input: FaceVerifyInput, embedder?: FaceEmbedder): Promise<FaceVerifyResult> {
  if (!enabled()) return { ok: false, reason: 'face_verify_disabled', model: AURAFACE_MODEL };
  if (!embedder) return { ok: false, reason: 'face_verify_unprovisioned', model: AURAFACE_MODEL };
  if (!input.contactId) return { ok: false, reason: 'contact_scope_required', model: AURAFACE_MODEL };
  const [ea, eb] = await Promise.all([embedder.embed(input.reference.bytes), embedder.embed(input.candidate.bytes)]);
  if (!ea || !eb) return { ok: false, reason: 'no_face_detected', model: AURAFACE_MODEL };
  const similarity = cosine(ea, eb);
  return { ok: true, similarity, sameSubject: similarity >= MATCH_THRESHOLD, model: AURAFACE_MODEL };
}
