export type EvidenceKind =
  | 'DIRECT_MEASUREMENT'
  | 'PRIMARY_RECORD'
  | 'SOURCE_DOCUMENT'
  | 'SECONDARY_REPORT'
  | 'OPINION'
  | 'MODEL_INFERENCE';

export type ClaimTruthState = 'PROVEN' | 'BOUNDED' | 'CONTESTED' | 'UNVERIFIED';
export type ConsequenceLevel = 'LOW' | 'NORMAL' | 'HIGH';

export interface ClaimEvidenceInput {
  evidenceId: string;
  originGroupId: string;
  kind: EvidenceKind;
  traceable: boolean;
  supports: boolean;
  contradicts?: boolean;
  current?: boolean;
  excerpt?: string;
  /** Descriptive only. It never changes the verdict. */
  publisher?: string;
  country?: string;
  owner?: string;
}

export interface UniversalTruthVerdict {
  state: ClaimTruthState;
  mayStateAsFact: boolean;
  confidenceCeiling: number;
  independentSupportingGroups: number;
  independentContradictingGroups: number;
  acceptedEvidenceIds: string[];
  rejectedEvidenceIds: string[];
  disclosures: string[];
  proofRequired: string[];
  policy: 'UNIVERSAL_EVIDENCE_FIRST_V1';
}

/**
 * Apply one evidence-first rule to every factual claim.
 *
 * Publisher prestige, nationality, ownership, operator agreement, and political
 * alignment are deliberately absent from every decision. Consequence level can
 * demand more corroboration, but LOW never permits an unsupported factual claim.
 */
export function evaluateUniversalTruth(input: {
  claim: string;
  evidence: ClaimEvidenceInput[];
  consequenceLevel?: ConsequenceLevel;
}): UniversalTruthVerdict {
  const consequenceLevel = input.consequenceLevel ?? 'NORMAL';
  const usable = input.evidence.filter((entry) =>
    entry.traceable
      && entry.current !== false
      && entry.excerpt?.trim()
      && entry.kind !== 'OPINION'
      && entry.kind !== 'MODEL_INFERENCE');
  const rejected = input.evidence.filter((entry) => !usable.includes(entry));
  const supporting = usable.filter((entry) => entry.supports && !entry.contradicts);
  const contradicting = usable.filter((entry) => entry.contradicts === true);
  const supportingGroups = new Set(supporting.map((entry) => entry.originGroupId));
  const contradictingGroups = new Set(contradicting.map((entry) => entry.originGroupId));
  const directGroups = new Set(supporting
    .filter((entry) => entry.kind === 'DIRECT_MEASUREMENT' || entry.kind === 'PRIMARY_RECORD')
    .map((entry) => entry.originGroupId));
  const requiredGroups = consequenceLevel === 'HIGH' ? 3 : 2;
  const disclosures: string[] = [];
  const proofRequired: string[] = [];

  if (!input.claim.trim()) disclosures.push('No factual claim was supplied.');
  if (rejected.length > 0) disclosures.push(`${rejected.length} item(s) were excluded because they were untraceable, stale, opinion, model inference, or lacked an evidence excerpt.`);
  if (contradictingGroups.size > 0) disclosures.push(`Conflicting evidence remains across ${contradictingGroups.size} independent origin group(s).`);
  if (supportingGroups.size < requiredGroups) proofRequired.push(`Obtain ${requiredGroups - supportingGroups.size} more independent supporting origin group(s), unless a bounded direct measurement or primary record is sufficient for the exact claim.`);

  let state: ClaimTruthState = 'UNVERIFIED';
  let mayStateAsFact = false;
  let confidenceCeiling = 0.2;

  if (supportingGroups.size === 0) {
    disclosures.push('No traceable evidence supports the claim; it must not be stated as fact.');
  } else if (contradictingGroups.size > 0) {
    state = 'CONTESTED';
    confidenceCeiling = 0.45;
    disclosures.push('The conflict must be shown with the claim; Solomon may describe the competing evidence but must not collapse it into certainty.');
  } else if (supportingGroups.size >= requiredGroups) {
    state = 'PROVEN';
    mayStateAsFact = true;
    confidenceCeiling = consequenceLevel === 'HIGH' ? 0.9 : 0.95;
  } else if (directGroups.size > 0) {
    state = 'BOUNDED';
    mayStateAsFact = true;
    confidenceCeiling = consequenceLevel === 'HIGH' ? 0.68 : 0.78;
    disclosures.push('The claim is bounded to the cited direct measurement or primary record and is not generalized beyond it.');
  } else {
    state = 'UNVERIFIED';
    confidenceCeiling = 0.4;
    disclosures.push('A single secondary/source-document origin is insufficient to state the claim as settled fact.');
  }

  return {
    state,
    mayStateAsFact,
    confidenceCeiling,
    independentSupportingGroups: supportingGroups.size,
    independentContradictingGroups: contradictingGroups.size,
    acceptedEvidenceIds: usable.map((entry) => entry.evidenceId),
    rejectedEvidenceIds: rejected.map((entry) => entry.evidenceId),
    disclosures,
    proofRequired,
    policy: 'UNIVERSAL_EVIDENCE_FIRST_V1',
  };
}
