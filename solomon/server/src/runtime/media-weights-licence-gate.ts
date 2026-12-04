// MEDIA-WEIGHTS LICENCE GATE — governs whether a generative-media MODEL may be
// loaded to produce COMMERCIAL output. This is a THIRD, distinct problem from the
// two the codebase already handles:
//   - code-licence-gate.ts governs what a build is BUILT FROM (bundled code).
//   - the media-asset lane governs what a build DEPICTS (assets shown).
//   - THIS governs the LICENCE OF THE GENERATOR ITSELF: can the operator SELL the
//     images/video a given weight produces. FLUX.1-schnell (Apache-2.0) and
//     FLUX.1-dev (non-commercial) are the same family with opposite answers, and
//     nothing about a generated image tells them apart — so the gate is on the
//     WEIGHT, checked BEFORE it loads into the ComfyUI seam.
//
// UNKNOWN IS REFUSED, NOT ASSUMED — same doctrine as the code gate. A weight whose
// licence this runtime has not verified fails closed, because a stray non-commercial
// model (FLUX-dev, Stable Video Diffusion) downloaded by accident would otherwise
// silently put every asset it generates on a licence that forbids selling it.
//
// Registry verified 2026-08-07 against upstream licences (Black Forest Labs, Alibaba
// Wan, Genmo Mochi, THUDM CogVideoX, Lightricks LTX). Re-verify each exact weight's
// model card at download; extend the registry as new weights are cleared.

export type MediaWeightLicenceClass =
  /** Apache-2.0 / MIT / public-domain — sell the output freely (reproduce the notice). */
  | 'COMMERCIAL_CLEAR'
  /** OpenRAIL-M etc. — commercial allowed WITH use-case restrictions. Needs acknowledgement. */
  | 'COMMERCIAL_RESTRICTED'
  /** Free to sell only under a revenue ceiling (e.g. SD3/3.5). Needs acknowledgement. */
  | 'COMMERCIAL_REVENUE_CAP'
  /** Output may not be sold. Refused. */
  | 'NON_COMMERCIAL_BLOCKS'
  /** Unverified. Refused pending review — not rejected forever, just not silently loaded. */
  | 'UNKNOWN_BLOCKS';

export interface MediaWeight {
  id: string;
  name: string;
  /** HF repo id or source URL — matched against the verified registry and shown on review. */
  source?: string;
  /** As published on the model card; normalised here, not by the caller. */
  licence: string;
  /** For REVENUE_CAP licences: the annual-revenue ceiling in USD under which selling is free. */
  revenueCapUsd?: number;
}

// Verified registry. A KNOWN weight is recognised by source/name/id even if its `licence`
// field is blank or mislabelled — so a FLUX-dev cannot slip through under an "apache" typo.
const KNOWN: Array<{ match: RegExp; class: MediaWeightLicenceClass; note: string }> = [
  // ── Wan-architecture derivatives on their OWN licence — listed FIRST because the first match wins and
  // community repacks carry the base name (e.g. "Wan2.1-SkyReels-V2-…"), which would otherwise clear as Apache.
  { match: /sky[-_ ]?reels[-_ ]?v2(?![0-9])/i, class: 'COMMERCIAL_RESTRICTED', note: 'SkyReels-V2 (Skywork) — Skywork Community License, verified 2026-10-01: commercial use royalty-free, no claim on output, but revocable, no military/unlawful use, PRC governing law. NOT Apache despite the Wan 2.1 base. Heavy: 1.3B ~14.7GB peak, 14B ~43-51GB.' },
  // ── Commercial-clear (Apache-2.0) ──
  { match: /flux\.?1[-_ ]?schnell/i, class: 'COMMERCIAL_CLEAR', note: 'FLUX.1-schnell — Apache-2.0 (image). Runs on modest hardware via GGUF/fp8.' },
  { match: /flux\.?2[-_ ]?klein/i, class: 'COMMERCIAL_CLEAR', note: 'FLUX.2-klein (4B/9B) — Apache-2.0 (image). The 4B GGUF at Q4 (~2.6GB) is the 8GB-feasible pick; uses a Qwen3 text encoder (not T5/CLIP).' },
  { match: /\bwan[-_ ]?2\.?[12]\b/i, class: 'COMMERCIAL_CLEAR', note: 'Wan 2.1/2.2 (Alibaba) — Apache-2.0 (video). Heavy: ~24GB VRAM.' },
  { match: /\bmochi(?:[-_ ]?1)?\b/i, class: 'COMMERCIAL_CLEAR', note: 'Mochi-1 (Genmo) — Apache-2.0 (video). Heavy.' },
  { match: /cogvideox[-_ ]?2b/i, class: 'COMMERCIAL_CLEAR', note: 'CogVideoX-2B — Apache-2.0 (video, lightest). NB: the 5B is NOT Apache.' },
  { match: /\b(?:allegro|easyanimate|open[-_ ]?sora)\b/i, class: 'COMMERCIAL_CLEAR', note: 'Apache-2.0 (video).' },
  { match: /\b(?:kandinsky|sana|pixart)\b/i, class: 'COMMERCIAL_RESTRICTED', note: 'Apache-2.0 image FAMILY — a broad name match is NOT proof of the variant; needs operator review of the exact repo/version before commercial output (some family variants are non-commercial).' },
  // ── Commercial-restricted (RAIL: commercial OK, but with use-case strings) ──
  { match: /ltx[-_ ]?video/i, class: 'COMMERCIAL_RESTRICTED', note: 'LTX-Video (Lightricks) — OpenRAIL-M: commercial allowed but with use-case restrictions.' },
  { match: /stable[-_ ]?diffusion[-_ ]?v?1[-._]?5|(?<![a-z0-9])sd[-_ ]?1\.?5(?![0-9])/i, class: 'COMMERCIAL_RESTRICTED', note: 'Stable Diffusion 1.5 — CreativeML OpenRAIL-M (commercial allowed with use-case restrictions). EXCLUDED by Solomon policy regardless — see MEDIA_WEIGHT_POLICY_EXCLUSIONS.' },
  // ── Revenue-capped (free to sell under a threshold) ──
  { match: /\b(?:sd[-_ ]?3\.?5?|stable[-_ ]?diffusion[-_ ]?3)\b/i, class: 'COMMERCIAL_REVENUE_CAP', note: 'SD3/3.5 (Stability) — free to sell under the community revenue cap, paid above it.' },
  // ── Non-commercial — REFUSED ──
  { match: /flux\.?1[-_ ]?dev/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'FLUX.1-dev — NON-COMMERCIAL. Use FLUX.1-schnell instead (same family, Apache-2.0).' },
  { match: /flux\.?2[-_ ]?dev/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'FLUX.2-dev — NON-COMMERCIAL. Use FLUX.2-klein (Apache-2.0) instead.' },
  { match: /stable[-_ ]?video[-_ ]?diffusion|(?<![a-z])svd(?![a-z])/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'Stable Video Diffusion — non-commercial research licence.' },
  { match: /hunyuan[-_ ]?video/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'HunyuanVideo (Tencent) — community licence with regional/scale restrictions; treat as non-commercial by default.' },
  { match: /cogvideox[-_ ]?5b/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'CogVideoX-5B — custom (non-Apache) licence. Use the 2B for commercial output.' },
];

// Fallback: classify by the licence STRING when the weight is not in the registry.
const LICENCE_RULES: Array<{ test: RegExp; class: MediaWeightLicenceClass; note: string }> = [
  { test: /^apache/i, class: 'COMMERCIAL_CLEAR', note: 'Apache-2.0 — sell the output; ship the NOTICE.' },
  { test: /^(?:mit|expat|bsd[- ]?\d?|isc|cc0|cc-0|public[- ]domain|unlicense|zlib)/i, class: 'COMMERCIAL_CLEAR', note: 'Permissive — sell the output; reproduce the notice.' },
  { test: /open[-_ ]?rail/i, class: 'COMMERCIAL_RESTRICTED', note: 'OpenRAIL — commercial allowed WITH use-case restrictions. Review the schedule.' },
  { test: /non[- ]?commercial|cc[- ]?by[- ]?nc|research[- ]?only|noncommercial/i, class: 'NON_COMMERCIAL_BLOCKS', note: 'Non-commercial — output may not be sold.' },
];

export interface MediaWeightVerdict {
  weight: MediaWeight;
  class: MediaWeightLicenceClass;
  /** FALSE = must never be loaded to produce commercial output. */
  commercialUsable: boolean;
  /** TRUE = usable, but the operator must satisfy a condition (use-restriction / revenue cap) first. */
  needsReview: boolean;
  note: string;
  reason: string;
}

export function classifyMediaWeight(weight: MediaWeight): MediaWeightVerdict {
  const haystack = `${weight.source ?? ''} ${weight.name ?? ''} ${weight.id ?? ''}`;
  const known = KNOWN.find((k) => k.match.test(haystack));
  const licence = String(weight.licence ?? '').trim().replace(/\s+licen[cs]e$/i, '');
  const byLicence = LICENCE_RULES.find((r) => r.test.test(licence));

  // The verified registry normally WINS over the (possibly wrong) licence field: a known FLUX-dev stays
  // non-commercial even if its card claims "apache". BUT an explicitly RESTRICTIVE licence must never be
  // overridden by a broad family-name COMMERCIAL_CLEAR match (e.g. a non-commercial variant renamed
  // "kandinsky"/"flux1-schnell"): unknown-is-refused, so a stated non-commercial/unrecognised licence
  // takes precedence over a name-only clearance and the weight fails closed pending review.
  const byLicenceUsable = byLicence
    ? (byLicence.class === 'COMMERCIAL_CLEAR' || byLicence.class === 'COMMERCIAL_RESTRICTED' || byLicence.class === 'COMMERCIAL_REVENUE_CAP')
    : true;
  const chosen = (known?.class === 'COMMERCIAL_CLEAR' && byLicence && !byLicenceUsable) ? byLicence : (known ?? byLicence);
  if (!chosen) {
    return {
      weight, class: 'UNKNOWN_BLOCKS', commercialUsable: false, needsReview: true,
      note: 'Unverified weight licence.',
      reason: `"${weight.name || weight.id}" (${weight.licence || 'no licence stated'}) is not in the verified registry and its licence string is unrecognised. It may be fine to sell from — nobody here has verified it. Check the model card and add it to the registry, or do not load it for commercial output.`,
    };
  }

  const cls = chosen.class;
  const commercialUsable = cls === 'COMMERCIAL_CLEAR' || cls === 'COMMERCIAL_RESTRICTED' || cls === 'COMMERCIAL_REVENUE_CAP';
  const needsReview = cls === 'COMMERCIAL_RESTRICTED' || cls === 'COMMERCIAL_REVENUE_CAP' || cls === 'UNKNOWN_BLOCKS';
  const capNote = cls === 'COMMERCIAL_REVENUE_CAP' && typeof weight.revenueCapUsd === 'number'
    ? ` Revenue cap: $${weight.revenueCapUsd.toLocaleString('en-US')}/yr.` : '';

  return {
    weight, class: cls, commercialUsable, needsReview, note: chosen.note,
    reason: !commercialUsable
      ? `${weight.name || weight.id}: REFUSED for commercial output — ${chosen.note}`
      : needsReview
        ? `${weight.name || weight.id}: commercial use permitted WITH conditions — ${chosen.note}${capNote} Confirm the conditions are met before selling output.`
        : `${weight.name || weight.id}: clear for commercial output — ${chosen.note}`,
  };
}

// POLICY EXCLUSIONS — weights Solomon refuses to load for generation REGARDLESS of what their licence
// would permit and REGARDLESS of operator acknowledgement. This is a house decision, not a licence
// reading: SD1.5's OpenRAIL-M technically allows commercial use with conditions, but Solomon's
// permissive-only media policy excludes it (FLUX.1-schnell / FLUX.2-klein are the Apache-2.0 image
// targets). Kept separate from the licence classification so the verdict still states the licence
// truthfully and the refusal says WHY (policy, not licence).
export const MEDIA_WEIGHT_POLICY_EXCLUSIONS: ReadonlyArray<{ match: RegExp; note: string }> = [
  { match: /stable[-_ ]?diffusion[-_ ]?v?1[-._]?5|(?<![a-z0-9])sd[-_ ]?1\.?5(?![0-9])|runwayml\/stable-diffusion/i, note: 'Stable Diffusion 1.5 is EXCLUDED by Solomon media policy (OpenRAIL-M use-restriction licence; permissive-only image weights). Use FLUX.1-schnell or FLUX.2-klein (Apache-2.0).' },
];

/** Returns the policy-exclusion note when the weight is excluded by house policy, else null. */
export function mediaWeightPolicyExclusion(weight: MediaWeight): string | null {
  const haystack = `${weight.source ?? ''} ${weight.name ?? ''} ${weight.id ?? ''}`;
  return MEDIA_WEIGHT_POLICY_EXCLUSIONS.find((rule) => rule.match.test(haystack))?.note ?? null;
}

/**
 * The gate the ComfyUI seam calls BEFORE loading a weight for commercial generation.
 * Fails closed: only COMMERCIAL_CLEAR loads silently. RESTRICTED / REVENUE_CAP load
 * only when the caller has explicitly acknowledged the condition. NON_COMMERCIAL and
 * UNKNOWN never load, and a POLICY-EXCLUDED weight (SD1.5) never loads even when acknowledged.
 * Name-matching alone is not provenance: media-weights-manifest.ts pins each weight by sha256
 * and calls this gate only AFTER the bytes on disk match the pin.
 */
export function gateMediaWeightForCommercialUse(
  weight: MediaWeight,
  opts: { acknowledgedConditions?: boolean } = {},
): { allowed: boolean; verdict: MediaWeightVerdict; policyExclusion?: string } {
  const verdict = classifyMediaWeight(weight);
  // Policy exclusion is checked FIRST and cannot be acknowledged away.
  const policyExclusion = mediaWeightPolicyExclusion(weight);
  if (policyExclusion) return { allowed: false, verdict, policyExclusion };
  if (!verdict.commercialUsable) return { allowed: false, verdict };
  if (verdict.needsReview && !opts.acknowledgedConditions) return { allowed: false, verdict };
  return { allowed: true, verdict };
}
