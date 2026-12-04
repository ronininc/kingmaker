// EVIDENCE EXPLANATION — given ONE selected evidence source, compose the SPECIFIC spoken explanation
// of THAT box: what it is (its own label), WHY it was accepted, the exact passage it rests on, and —
// for Solomon's own reasoning — that it is advisory inference, never certified proof, spoken alongside
// the confidence score.
//
// Part of reasoning-as-inspectable-source. Selecting a box must yield a specific spoken line about that
// box's evidence and confidence, not a generic blurb — including when the selected box is Solomon's own
// reasoning. answer-evidence.ts already produces the EvidenceSource fields (label, provenance, excerpt,
// acceptedBecause, state) and voices the score via spokenConfidencePhrase; nothing yet takes ONE selected
// source and composes a specific explanation OF it. That is this module.
//
// Pure and deterministic — no model call — so the explanation is auditable and identical every time for
// the same source. Lane: this file imports the EvidenceSource/ConfidenceReport types and the existing
// spokenConfidencePhrase helper from answer-evidence; it never edits them. Production call site: the
// conversation route (routes/conversation.ts) composes one explanation per evidence source after building
// the confidence report and attaches it as source.explanation; the board (EvidenceStage) then RENDERS
// `detail` on the box and VOICES `spoken` the moment the operator selects that box (select-to-explain).

import { spokenConfidencePhrase } from './answer-evidence.js';
import type { ConfidenceReport, EvidenceProvenance, EvidenceSource } from '../../../contracts/types.js';

/** The composed explanation of a single selected source: `spoken` is voiced; `detail` is the on-box text. */
export interface EvidenceExplanation {
  spoken: string;
  detail: string;
}

/** Plain-words name for a provenance, used inside a spoken sentence. `reasoning` is handled specially. */
function provenanceNoun(provenance: EvidenceProvenance): string {
  switch (provenance) {
    case 'deterministic_tool': return 'a deterministic local tool';
    case 'uploaded_file': return 'a file you supplied';
    case 'corpus': return 'your local knowledge library';
    case 'study': return 'a study or research source';
    case 'literature': return 'reference literature';
    case 'news': return 'a news report';
    case 'reasoning': return "Solomon's own reasoning";
    case 'web':
    default: return 'a web source';
  }
}

/** The registrable host of a source, for naming a web source's domain out loud. '' when none is known. */
function sourceDomain(source: EvidenceSource): string {
  const raw = String(source.url || source.detail || '').trim();
  if (!raw) return '';
  return raw.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./i, '').trim();
}

/** A short, speakable slice of the passage — the excerpt collapsed and trimmed to a clause, never the
 *  whole page — so the spoken line names THIS box's evidence without reading an article aloud. */
function spokenExcerpt(excerpt?: string): string {
  const text = String(excerpt || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const LIMIT = 180;
  if (text.length <= LIMIT) return text;
  return `${text.slice(0, LIMIT).replace(/\s+\S*$/, '')}…`;
}

/**
 * Compose the SPECIFIC spoken + on-box explanation of ONE selected evidence source, from the source's
 * OWN fields (label, provenance, excerpt/passage, acceptedBecause, state). A `reasoning` box is explained
 * AS Solomon's advisory inference — never certified proof — and always carries the spoken confidence via
 * spokenConfidencePhrase. Every other box names what it is, its provenance/domain, and the exact passage
 * that supports the answer, so the operator hears why THAT box is here rather than a generic line.
 *
 * Deterministic and pure — no model call. Safe on a partial/empty source (falls back to "this source").
 */
export function explainEvidenceSource(
  source: EvidenceSource,
  confidenceReport?: ConfidenceReport | null,
): EvidenceExplanation {
  const label = String(source?.label || '').trim() || 'this source';
  const shortPassage = spokenExcerpt(source?.excerpt);
  const fullPassage = String(source?.excerpt || '').replace(/\s+/g, ' ').trim();
  const why = String(source?.acceptedBecause || '').trim();
  const domain = sourceDomain(source);
  const confidence = spokenConfidencePhrase(confidenceReport);

  // Solomon's OWN reasoning: named AS advisory inference, never certified proof, and always spoken with
  // the confidence score so the operator hears exactly how much weight it carries.
  if (source?.provenance === 'reasoning') {
    const spokenParts: string[] = [
      `"${label}" is my own reasoning — an advisory inference, not certified proof.`,
    ];
    if (shortPassage) spokenParts.push(`The line I inferred is: "${shortPassage}".`);
    spokenParts.push('I reached it by connecting what I already know, so weigh it as guidance rather than a verified source.');
    if (confidence) spokenParts.push(confidence);

    const detailParts = [
      why || 'Advisory inference only: no external source backs this line — it is Solomon’s own reasoning, not proof.',
      fullPassage ? `Inference: "${fullPassage}"` : '',
      confidence,
    ].filter(Boolean);

    return { spoken: spokenParts.join(' '), detail: detailParts.join(' — ') };
  }

  // Every other box: a real source. Name WHAT it is, its provenance/domain, and the exact passage it
  // rests on — this box, never a generic blurb.
  const noun = provenanceNoun(source.provenance);
  const where = domain ? ` from ${domain}` : '';
  const spokenParts: string[] = [];

  if (source.provenance === 'deterministic_tool') {
    const value = String(source?.value || '').trim();
    spokenParts.push(`"${label}" was computed by ${noun}${value ? `, which read ${value}` : ''}.`);
  } else {
    spokenParts.push(`"${label}" is ${noun}${where}.`);
  }
  if (shortPassage) spokenParts.push(`The passage that supports the answer reads: "${shortPassage}".`);
  if (source.state === 'UNVERIFIED') {
    spokenParts.push('It was reached but not verified this turn, so it cannot carry the answer on its own.');
  }
  if (confidence) spokenParts.push(confidence);

  const detailParts = [
    why,
    fullPassage ? `Passage: "${fullPassage}"` : '',
    domain ? `Source: ${domain}` : '',
    confidence,
  ].filter(Boolean);

  return { spoken: spokenParts.join(' '), detail: detailParts.join(' — ') };
}
