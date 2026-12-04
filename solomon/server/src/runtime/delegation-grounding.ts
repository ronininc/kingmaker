// DELEGATION GROUNDING — pipe a brain's answer through Solomon's OWN evidence + terse-answer-contract
// machinery, so a delegated Claude/ChatGPT answer gets the same treatment as Solomon's own: a
// confidence score, a ONE-line simpleLine, and its sources POLICED and rendered on the surface instead
// of explained in prose. This is "make it deterministic and police its sources before it reaches me."
// The brain's cited sources are marked UNVERIFIED (model-cited, not yet source-verified by Solomon) —
// never dressed up as proven; confidence is held LOW until Solomon's source verification runs. Pure.

import { buildAnswerContract } from '../intelligence/answer-contract.js';
import type { AnswerContract } from '../intelligence/answer-contract.js';
import type { AnswerEvidence, ConfidenceReport, EvidenceSource } from '../../../contracts/types.js';
import { displaySurfaceAttached } from './turn-feed.js';

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;

/** Pull every URL the brain emitted — these are the sources to POLICE (unverified until Solomon checks). */
export function extractSourcesFromOutput(output: string): Array<{ url: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ url: string; label: string }> = [];
  for (const m of String(output ?? '').matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:)]+$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep raw */ }
    out.push({ url, label: host });
  }
  return out;
}

export interface GroundedDelegation {
  simpleLine: string;
  spokenLine: string;
  confidence: number | null;
  band: string | null;
  sources: EvidenceSource[];
  surfaceTarget: string;
  fullText: string;
  contract: AnswerContract | null;
}

/** The verdict of Solomon INDEPENDENTLY checking one cited source — the result of its own governed
 *  web-fetch (see delegation-verification.corroborationFromFetch), never the brain's word. `url` is the
 *  source that was checked; `corroborated` is true only when Solomon's own fetch reached the page. */
export interface SourceCorroboration {
  url: string;
  corroborated: boolean;
  /** The URL actually reached after redirects, for the audit trail. */
  finalUrl?: string;
  /** Why it was NOT corroborated (the fetch block code / reason), for the uncorroborated case. */
  reason?: string;
}

/** Evidence-clamped confidence for a delegated answer, keyed off how many of its cited sources Solomon
 *  has INDEPENDENTLY corroborated. Zero proven → the honest LOW/guess floor (model-cited grounds nothing
 *  yet); each corroborated source lifts it, a fully corroborated set reaching the MODERATE/HIGH bands. */
function buildDelegationConfidence(sources: EvidenceSource[], proven: number): ConfidenceReport {
  if (proven > 0) {
    const allProven = proven >= sources.length;
    const percent = Math.min(allProven ? 88 : 72, 45 + proven * 18);
    return {
      percent,
      corroboratingSources: proven,
      sufficiency: allProven ? 'grounded' : 'partial',
      band: allProven && percent >= 80 ? 'HIGH' : 'MODERATE',
      isGuess: false,
      suggestions: allProven
        ? []
        : ['Some cited sources are still unverified — say "check the sources" to corroborate the rest.'],
    };
  }
  const hasSources = sources.length > 0;
  return {
    percent: hasSources ? 35 : 12,
    corroboratingSources: 0,               // none PROVEN yet
    sufficiency: 'ungrounded',
    band: 'LOW',
    isGuess: true,
    suggestions: hasSources
      ? ['Verify each cited source before relying on this — say "check the sources".']
      : ['This delegated answer cites no sources; ask for sources or verify independently.'],
  };
}

/** Assemble the governed delegation shape from FINAL sources (their state already decided). Shared by the
 *  initial grounding (all UNVERIFIED) and the post-verification pass (some ONLINE_PROVEN) so the raised
 *  confidence flows to BOTH the External-Brains reply and the evidence wall through one code path. */
function assembleGroundedDelegation(input: { query: string; output: string; brain: string }, sources: EvidenceSource[]): GroundedDelegation {
  const proven = sources.filter((s) => s.state === 'ONLINE_PROVEN').length;
  const confidenceReport = buildDelegationConfidence(sources, proven);

  const evidence: Pick<AnswerEvidence, 'sources' | 'confidenceReport'> = { sources, confidenceReport };
  const display = displaySurfaceAttached();
  let contract: AnswerContract | null = null;
  try {
    contract = buildAnswerContract({ query: input.query, fullAnswer: input.output, answerEvidence: evidence, mode: 'standard', displaySurfaces: display });
  } catch { contract = null; }

  const anyUnverified = sources.some((s) => s.state === 'UNVERIFIED');
  return {
    simpleLine: contract?.simpleLine ?? `A ${input.brain} draft is ready for your review${anyUnverified ? ' (unverified)' : ''}.`,
    spokenLine: contract?.spokenLine ?? `A ${input.brain} draft is ready for your review.`,
    confidence: contract?.confidence ?? confidenceReport.percent,
    band: contract?.band ?? confidenceReport.band,
    sources,
    // Delegated sources MUST render for the operator to POLICE them, even though confidence may be held
    // LOW (the terse contract hides Solomon's OWN low-confidence guesses from the wall; a delegated
    // answer's cited sources are the whole point of showing it). So a sourced delegation always
    // targets a surface; a source-less one follows the contract.
    surfaceTarget: sources.length > 0 && display ? 'wall' : (contract?.surfaceTarget ?? 'none'),
    fullText: String(input.output ?? ''),
    contract,
  };
}

/** Ground a delegated brain output: present it EXACTLY like Solomon's own governed answer (confidence +
 *  one line + sources on the surface), with the brain's cited sources marked UNVERIFIED and confidence
 *  held LOW until Solomon's source verification promotes them. Never invents grounding. */
export function groundDelegatedOutput(input: { query: string; output: string; brain: string }): GroundedDelegation {
  const cited = extractSourcesFromOutput(input.output);
  const sources: EvidenceSource[] = cited.map((c) => ({
    provenance: 'web',
    label: c.label,
    value: c.url,
    url: c.url,
    state: 'UNVERIFIED',
    acceptedBecause: `cited by the ${input.brain} model — NOT yet source-verified by Solomon; treat as a lead to check, not proof`,
  }));
  return assembleGroundedDelegation(input, sources);
}

/** THE VERIFICATION STEP. Given a grounded delegation and the verdicts of Solomon INDEPENDENTLY checking
 *  its cited sources, promote each corroborated source UNVERIFIED → ONLINE_PROVEN (a real second-source
 *  read, no longer the model's word) and re-derive the governed shape so the raised confidence reaches
 *  BOTH External Brains and Evidence. Uncorroborated sources stay UNVERIFIED. Pure — the network read
 *  already happened; this only records its verdict. Never DEMOTES a source, never invents corroboration. */
export function verifyDelegatedSources(
  grounded: GroundedDelegation,
  input: { query: string; brain: string },
  corroborations: readonly SourceCorroboration[],
): GroundedDelegation {
  const proven = new Map<string, SourceCorroboration>();
  for (const c of corroborations) {
    if (c && c.corroborated && typeof c.url === 'string') proven.set(c.url, c);
  }
  if (proven.size === 0) return grounded; // nothing corroborated → leave the answer exactly as-is

  const sources: EvidenceSource[] = grounded.sources.map((s) => {
    if (s.state !== 'UNVERIFIED') return s; // never demote or re-touch an already-decided source
    const hit = (s.url ? proven.get(s.url) : undefined) ?? (s.value ? proven.get(s.value) : undefined);
    if (!hit) return s;
    return {
      ...s,
      state: 'ONLINE_PROVEN' as const,
      acceptedBecause: `independently fetched and corroborated by Solomon (reached ${hit.finalUrl ?? hit.url}) — no longer just the ${input.brain} model's word`,
    };
  });
  return assembleGroundedDelegation({ query: input.query, output: grounded.fullText, brain: input.brain }, sources);
}
