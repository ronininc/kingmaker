// MODEL TRIALS — may this model be used for the role we want to try it in?
//
// Every candidate's licence is recorded, and a licence that forbids the use is refused BEFORE a byte is
// downloaded. The roles tried here (coder, planner, classifier, general chat) are TOOL roles: Solomon is a
// personal program and what it sells is what it makes, not the model. Operator doctrine (2026-09-16): a
// non-commercial licence does not gate a tool-role model, because generated code is not the model's weights.
// So NC licences are ALLOWED here and flagged `commercialOutputOk:false` — the media output lane
// (media-weights-licence-gate.ts) stays the one place NC output is refused.
//
// The catalog (Hugging Bay) reports the declared licence AND the lineage: the chain of base models with each
// one's licence, and whether the declared licence looks laundered (more permissive than an ancestor's). The
// decision reads the whole chain, because a quant inherits its base model's terms.
//
// REFUSED: any licence in the chain whose terms exclude the place the device runs (MiniMax's "Excluded
//   Territories" names the USA — standing no-go, 2026-09-30), or that grants no use without separate permission.
// HOLD (not pulled, not refused forever): no licence stated anywhere, or one we cannot check automatically.
// ALLOWED with a warning: a known declared licence over an ancestor that states none (lineage incomplete).

export type ModelTrialRole = 'coder' | 'planner' | 'classifier' | 'general';

export type LicenceVerdict = 'ALLOWED' | 'REFUSED' | 'HOLD';

export interface LicenceLineageLink { repo: string; licence: string | null }

export interface ModelLicenceFacts {
  repo: string;
  /** The licence the artifact declares (catalog `license`, `license:<id>` tag). "unknown"/"" = none. */
  declared?: string | null;
  /** Licence name when the id is "other" (e.g. "qwen-research", "deepseek"). */
  declaredName?: string | null;
  /** The base-model chain, nearest first, as the catalog walked it (may be empty). */
  lineage?: LicenceLineageLink[];
  /** The catalog's own flag: the declared licence is more permissive than an ancestor's. */
  launderingSuspected?: boolean;
}

export interface ModelLicenceDecision {
  verdict: LicenceVerdict;
  /** The licence as recorded (normalised id, or `other:<name>`). */
  licence: string;
  /** False when the licence restricts commercial use of OUTPUT (or it cannot be told) — informational for tool roles. */
  commercialOutputOk: boolean;
  /** True when the licence carries use restrictions the operator should know (RAIL, community, NC, unclear lineage). */
  useRestrictions: boolean;
  reason: string;
  warnings: string[];
}

const PERMISSIVE = /^(?:apache-2\.0|mit|bsd(?:-[23]-clause)?|isc|cc0-1\.0|unlicense|zlib|cc-by-4\.0|cc-by-sa-4\.0|cc-by-3\.0|afl-3\.0|artistic-2\.0|bsl-1\.0|ecl-2\.0|mpl-2\.0)$/;
// Community / RAIL licences: use allowed, with an acceptable-use policy attached.
const USE_RESTRICTED = /^(?:llama[234](?:\.\d)?|gemma|openrail(?:\+\+)?|creativeml-openrail-m|bigscience-openrail-m|bigcode-openrail-m|bigscience-bloom-rail-1\.0|deepseek(?:-license)?|tongyi-qianwen|qwen|glm-4|yi-license|falcon-llm-license|exaone|nvidia-open-model-license|other:deepseek|other:tongyi-qianwen|other:yi-license|other:exaone)$/;
const NON_COMMERCIAL = /^(?:cc-by-nc(?:-sa|-nd)?-[234]\.0|qwen-research|other:qwen-research|deepseek-research|research-only|non-commercial|fair-noncommercial-research-license|other:fair-noncommercial-research-license)$/;
// Licences that grant nothing without separate permission.
const NO_GRANT = /^(?:proprietary|all-rights-reserved|other:proprietary)$/;
// Known licences whose terms forbid use where this device runs. Matched on repo ids and licence names in the
// whole chain, because the excluded-territory clause lives in the licence text, not in a tag.
const TERRITORY_EXCLUDED: Array<{ match: RegExp; note: string }> = [
  { match: /minimax/i, note: 'the MiniMax licence lists the USA (and the EU, UK, Korea) as Excluded Territories: use of the weights or their outputs there is not authorized, even through third-party hosting' },
];

const UNSTATED = new Set(['', 'unknown', 'none', 'no-license', 'null', 'undefined']);

function normaliseId(id: string | null | undefined, name?: string | null): string {
  const raw = String(id ?? '').trim().toLowerCase();
  const n = String(name ?? '').trim().toLowerCase();
  if (raw === 'other') return n ? `other:${n}` : 'other';
  return raw;
}

type Class = 'permissive' | 'restricted' | 'nc' | 'no-grant' | 'unstated' | 'uncheckable';

function classOf(id: string): Class {
  if (UNSTATED.has(id)) return 'unstated';
  if (NO_GRANT.test(id)) return 'no-grant';
  if (PERMISSIVE.test(id)) return 'permissive';
  if (NON_COMMERCIAL.test(id)) return 'nc';
  if (USE_RESTRICTED.test(id)) return 'restricted';
  return 'uncheckable';
}

/** Decide whether a candidate's licence permits a local tool-role trial. Pure. */
export function decideModelLicence(facts: ModelLicenceFacts, role: ModelTrialRole): ModelLicenceDecision {
  void role; // every role tried here is a tool role; kept so a media role can never reuse this verdict silently
  const declared = normaliseId(facts.declared, facts.declaredName);
  const chain = (facts.lineage ?? []).filter((l) => l.repo && l.repo !== facts.repo);
  const warnings: string[] = [];

  const chainText = [facts.repo, facts.declaredName ?? '', ...chain.map((l) => `${l.repo} ${l.licence ?? ''}`)].join(' ');
  for (const rule of TERRITORY_EXCLUDED) {
    if (rule.match.test(chainText)) {
      return { verdict: 'REFUSED', licence: declared || 'unstated', commercialOutputOk: false, useRestrictions: true, reason: rule.note, warnings };
    }
  }
  for (const link of chain) {
    const id = normaliseId(link.licence);
    if (classOf(id) === 'no-grant') {
      return { verdict: 'REFUSED', licence: declared || 'unstated', commercialOutputOk: false, useRestrictions: true, reason: `its base model ${link.repo} is under ${id}, which grants no right to use the weights without separate permission`, warnings };
    }
  }

  // The licence that governs: the declared one, or — when the artifact states none — the nearest ancestor that does.
  let governing = declared;
  let inherited: string | null = null;
  if (UNSTATED.has(governing)) {
    const stated = chain.find((l) => !UNSTATED.has(normaliseId(l.licence)));
    if (stated) { governing = normaliseId(stated.licence); inherited = stated.repo; }
  }
  const cls = classOf(governing);
  const unknownAncestors = chain.filter((l) => UNSTATED.has(normaliseId(l.licence))).map((l) => l.repo);
  if (facts.launderingSuspected || unknownAncestors.length) {
    warnings.push(`licence lineage is incomplete: ${unknownAncestors.length ? `${unknownAncestors.join(', ')} states no licence` : 'the catalog suspects the declared licence is broader than the base model\'s'}; the declared licence may not be the real one`);
  }
  const from = inherited ? ` (inherited from ${inherited}; the artifact states none of its own)` : '';
  const ncAncestor = chain.find((l) => classOf(normaliseId(l.licence)) === 'nc');
  if (ncAncestor && cls !== 'nc') warnings.push(`its base model ${ncAncestor.repo} is non-commercial (${normaliseId(ncAncestor.licence)})`);
  // An ancestor under a licence that can't be checked ("other" with no name — e.g. the Qwen research licence as the
  // catalog shows it) leaves the real terms unknown: never commercial-clean, and said.
  const opaqueAncestor = inherited ? undefined : chain.find((l) => classOf(normaliseId(l.licence)) === 'uncheckable');
  if (opaqueAncestor) warnings.push(`its base model ${opaqueAncestor.repo} is under a licence I can't check (${normaliseId(opaqueAncestor.licence)}); the declared ${governing} may not be the real terms`);
  const lineageClean = !warnings.length;

  switch (cls) {
    case 'no-grant':
      return { verdict: 'REFUSED', licence: governing, commercialOutputOk: false, useRestrictions: true, reason: `the licence (${governing}) grants no right to use the weights without separate permission${from}`, warnings };
    case 'permissive':
      return { verdict: 'ALLOWED', licence: governing, commercialOutputOk: lineageClean, useRestrictions: !lineageClean, reason: `${governing} is a permissive licence${from}`, warnings };
    case 'nc':
      return { verdict: 'ALLOWED', licence: governing, commercialOutputOk: false, useRestrictions: true, reason: `${governing} is non-commercial${from}; allowed for a local tool role (Solomon sells what it makes, not the model), never for output that IS the sold artifact`, warnings };
    case 'restricted':
      return { verdict: 'ALLOWED', licence: governing, commercialOutputOk: lineageClean && !ncAncestor, useRestrictions: true, reason: `${governing} allows use under an acceptable-use policy${from}`, warnings };
    case 'unstated':
      return { verdict: 'HOLD', licence: 'unstated', commercialOutputOk: false, useRestrictions: true, reason: 'no licence is stated on the model or any base model the catalog could see, so I cannot tell whether use is allowed', warnings };
    default:
      return { verdict: 'HOLD', licence: governing, commercialOutputOk: false, useRestrictions: true, reason: `the licence (${governing}) is not one I can check automatically${from}`, warnings };
  }
}
