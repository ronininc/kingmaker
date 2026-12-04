// DOMAIN-RELATIVE AUTHORITY — who is authoritative depends on the QUESTION'S FIELD.
//
// Authority is not a fixed property of a host. The FAA is the authority for an aviation
// crash; the official language/standards docs are the authority for a coding question; the
// flagship studios and film institutions for film; the medical bodies and journals for
// medicine. It is Solomon's job to rank sources by how ADVANCED they are in the field and
// how PERTINENT they are to what was actually asked — and reporting that ranking correctly
// is itself a duty of honesty (getting "who is authoritative here" right is truth-work).
//
// This is PRESENTATION WEIGHT, never a verdict. Being the field authority earns a source the
// LEAD/anchor position and elevated display weight; it does NOT make its claim true. Truth is
// decided by the cross-source synthesis (agreement + contradiction), and the truth doctrine in
// source-attribution.ts (a hostname never makes a claim true) is deliberately left untouched.
//
// DETERMINISTIC + EXTENSIBLE: a curated per-field registry of authority host patterns, matched
// by the question's own terms. Unknown fields fall back to the structural bands in
// source-quality.ts (which already elevate .gov/.mil/regulators via the OFFICIAL tier), so
// this only ADDS field-specific authority, never removes the structural baseline.

import { assessSource, type SourceAssessment } from './source-quality.js';

export interface DomainAuthorityProfile {
  /** The field this profile covers, shown to the operator ("the authority for <domain>"). */
  domain: string;
  /** Does the question fall in this field? Matched against the user's question text. */
  matches: RegExp;
  /** Hosts that are PRIMARY AUTHORITIES in this field — promoted to lead when the field matches. */
  authorityHosts: RegExp;
  /** Plain reason, surfaced so the operator can disagree with the ranking. */
  note: string;
}

// Seed registry. Deliberately small and high-value; extend as new fields are exercised. Order is
// most-specific-first only where fields could overlap.
export const DOMAIN_AUTHORITIES: DomainAuthorityProfile[] = [
  {
    domain: 'software and coding',
    matches: /\b(?:code|coding|programming|api|function|library|framework|compiler|runtime|npm|package|typescript|javascript|python|rust|golang|react|node\.?js|sdk|regex|algorithm|stack trace|dependency|http|protocol|standard)\b/i,
    // Official language/framework docs, standards bodies, and academic CS.
    authorityHosts: /(?:^|\.)(?:developer\.mozilla\.org|docs\.python\.org|nodejs\.org|typescriptlang\.org|rust-lang\.org|go\.dev|react\.dev|w3\.org|whatwg\.org|ietf\.org|rfc-editor\.org|iso\.org|ecma-international\.org|unicode\.org|khronos\.org|postgresql\.org|kernel\.org)$|\.edu$/i,
    note: 'Official language/framework documentation and standards bodies are the primary authority for a coding question — the spec, not a blog about the spec.',
  },
  {
    domain: 'aviation and aerospace',
    matches: /\b(?:aviation|aircraft|airplane|airline|flight|aerospace|faa|ntsb|crash|runway|pilot|air traffic|boeing|airbus|rocket|spacecraft|launch vehicle)\b/i,
    authorityHosts: /(?:^|\.)(?:faa\.gov|ntsb\.gov|icao\.int|easa\.europa\.eu|nasa\.gov|caa\.co\.uk)$/i,
    note: 'Aviation regulators and safety authorities (FAA, NTSB, ICAO, EASA) hold the official record for an aviation event.',
  },
  {
    domain: 'medicine and health',
    matches: /\b(?:health|medical|medicine|disease|drug|treatment|diagnosis|clinical|symptom|vaccine|therapy|patient|fda|cdc|who|epidemic|infection)\b/i,
    authorityHosts: /(?:^|\.)(?:nih\.gov|ncbi\.nlm\.nih\.gov|pubmed\.ncbi\.nlm\.nih\.gov|cdc\.gov|fda\.gov|who\.int|nejm\.org|thelancet\.com|jamanetwork\.com|cochranelibrary\.com)$|\.edu$/i,
    note: 'Public-health bodies and peer-reviewed medical literature are the authority for a health question, above general reporting.',
  },
  {
    domain: 'law and regulation',
    matches: /\b(?:law|legal|statute|regulation|court|ruling|lawsuit|litigation|contract law|copyright|patent|constitution|supreme court|liability|compliance)\b/i,
    authorityHosts: /(?:^|\.)(?:law\.cornell\.edu|supremecourt\.gov|uscourts\.gov|congress\.gov|govinfo\.gov|justia\.com|eur-lex\.europa\.eu)$|\.gov$/i,
    note: 'Primary legal sources — statutes, court records, and official codes — are the authority for a legal question, not secondary commentary.',
  },
  {
    domain: 'science and research',
    matches: /\b(?:research|study|scientific|physics|chemistry|biology|astronomy|climate|experiment|peer[- ]reviewed|journal|hypothesis|quantum|genome|particle)\b/i,
    authorityHosts: /(?:^|\.)(?:nature\.com|science\.org|arxiv\.org|pnas\.org|cell\.com|nasa\.gov|noaa\.gov|nist\.gov|cern\.ch|esa\.int)$|\.edu$/i,
    note: 'Peer-reviewed journals and primary research institutions are the authority for a scientific question.',
  },
  {
    domain: 'finance and markets',
    matches: /\b(?:stock|equity|securities|market|earnings|sec filing|10-k|dividend|central bank|interest rate|inflation|treasury|ipo|bond yield)\b/i,
    authorityHosts: /(?:^|\.)(?:sec\.gov|federalreserve\.gov|treasury\.gov|ecb\.europa\.eu|imf\.org|worldbank\.org|bis\.org)$/i,
    note: 'Regulators and primary filings (SEC, central banks) are the authority for a markets question, above secondary coverage.',
  },
  {
    domain: 'film and media',
    matches: /\b(?:film|movie|cinema|director|screenplay|box office|studio|hollywood|streaming|tv series|showrunner|vfx|academy award|oscar)\b/i,
    // Field-leading trade/institutions. These are PUBLICATIONs structurally but domain-leading.
    authorityHosts: /(?:^|\.)(?:afi\.com|oscars\.org|variety\.com|hollywoodreporter\.com|deadline\.com|bafta\.org|imdb\.com|criterion\.com)$/i,
    note: 'For film, the flagship trade and institutions of the field lead — they are the advanced, pertinent authority for the industry.',
  },
];

/** Detect which field the question falls in, if any. First match wins (registry is ordered). */
export function detectQuestionDomain(question: string): DomainAuthorityProfile | null {
  const q = String(question ?? '');
  for (const profile of DOMAIN_AUTHORITIES) {
    if (profile.matches.test(q)) return profile;
  }
  return null;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/**
 * Assess a source's authority FOR A SPECIFIC QUESTION. Starts from the structural band
 * (source-quality.assessSource) and, when the source is a primary authority in the question's
 * detected field, promotes it to OFFICIAL/lead rank. Returns the detected `domain` so the box can
 * show WHY the source leads. Presentation weight only — never a truth claim.
 */
export function assessSourceForQuestion(
  input: { url: string; title?: string },
  question: string,
): SourceAssessment & { domain: string | null } {
  const base = assessSource(input);
  const profile = detectQuestionDomain(question);
  if (profile && hostOf(input.url) && profile.authorityHosts.test(hostOf(input.url))) {
    return {
      sourceClass: 'OFFICIAL',
      rank: Math.max(base.rank, 5),
      note: `Primary authority for ${profile.domain}. ${profile.note}`,
      domain: profile.domain,
    };
  }
  return { ...base, domain: profile?.domain ?? null };
}
