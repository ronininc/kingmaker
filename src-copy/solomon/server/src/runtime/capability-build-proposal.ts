// GOVERNED BUILD-PROPOSAL ENGINE (handoff task #1) — the foundation that turns ANY discovered public
// resource (an OSIRIS-like data source, an open-source tool, a model-improvement method) into a
// concise, user-gated build proposal. Discovery may run in the background; code acquisition,
// implementation, install and activation stay OPERATOR-GATED — this engine never builds or installs,
// it only decides + explains. Pure and deterministic: same input → same proposal.
//
// The three acquisition catalogs (open-data-source-catalog, capability-tool-integrations,
// model-improvement-pipeline) each map their entries to a DiscoveredResource and get a uniform
// proposal here, so the operator sees one shape: what Solomon found, why it matters, what runs
// locally vs what stays externally dependent, and the exact acceptance proof it must pass.
//
// OWNER GATES (structured fields only — never the resource's own text):
//   • Licence truth is candidateLicenceClass (→ code-licence-gate.classifyCodeLicence). Only permissive is
//     licenseClear. Copyleft, weak copyleft and unknown each carry an explicit owner-review reason; a process
//     boundary is a staging arrangement, never a licence clearance.
//   • An open security advisory DISQUALIFIES the resource until the owner taps.
//   • An archived or inactive repository needs the owner's tap before it even enters the sandbox.
//   Each of these is an external dependency, so such a proposal never "runs locally now".
//
// RISK CLASS FROM STRUCTURED FIELDS: structuredCapabilityRequest builds the Kingmaker request text from
// Solomon-owned values only (gap labels, licence class, advisory count, activity flags, pinned commit,
// acceptance proof) plus a structured risk floor. A repository's description or name never reaches the
// risk classifier, so its own wording can neither raise nor lower its class.

import {
  candidateLicenceClass,
  type CandidateAdvisory,
  type CandidateLicenceClass,
  type CandidateScorecard,
  type OwnerTapReason,
  type SensitiveWiring,
} from './github-capability-contracts.js';
import type { KingmakerRiskClass } from './kingmaker-risk-classifier.js';

export type ResourceKind = 'data-source' | 'tool' | 'model-method';

/** The neutral, provider-agnostic description a catalog hands the proposal engine. Deliberately does
 *  NOT carry vendor branding or copied implementation — only observable capabilities and boundaries. */
export interface DiscoveredResource {
  id: string;
  name: string;
  kind: ResourceKind;
  /** Neutral capabilities this resource would give Solomon (e.g. "active-fire geolocation feed"). */
  capabilities: string[];
  /** SPDX id or null when unknown. */
  license: string | null;
  /** 'none' = public read; 'api-key' = needs a credential (stays externally dependent until sealed). */
  auth?: 'none' | 'api-key';
  /** Hardware boundary — a CUDA-only method is externally gated on a non-CUDA host. */
  hardware?: { requiresCuda?: boolean; platform?: string };
  dataDependencies?: string[];
  updateCadence?: string;
  endpoints?: string[];
  description: string;
  /** Catalog-supplied acceptance proof; a deterministic default is synthesized when absent. */
  acceptanceProof?: string;
  /** Rough ongoing-maintenance signal from the catalog (heavyweight installs cost more). */
  heavyweight?: boolean;
  /** Repository activity, for resources found by the GitHub capability search. */
  activity?: { pushedAt: string; archived: boolean; monthsSincePush: number; inactive: boolean };
  /** OPEN security advisories against the resource. Any entry disqualifies it until the owner taps. */
  advisories?: CandidateAdvisory[];
  /** OpenSSF Scorecard, when that host is approved and the repo has one. */
  scorecard?: CandidateScorecard | null;
  /** Commit sha the resource is pinned to; research, trial and build all use exactly this commit. */
  pinnedSha?: string;
}

export interface GovernedBuildProposal {
  resourceId: string;
  name: string;
  kind: ResourceKind;
  /** Neutral capability decomposition. */
  capabilities: string[];
  /** Capabilities already covered by a registered local skill (do not rebuild). */
  reuse: string[];
  /** Capabilities nothing local covers yet (the actual build). */
  gaps: string[];
  /** What could run locally now vs what stays externally dependent (auth/hardware/license). */
  runsLocal: boolean;
  externalDependencies: string[];
  license: string | null;
  /** True ONLY for a permissive licence. Copyleft / weak copyleft / unknown are owner-review, never clear. */
  licenseClear: boolean;
  /** The licence bucket from the one licence truth (candidateLicenceClass → classifyCodeLicence). */
  licenceClass: CandidateLicenceClass;
  /** Why this cannot move without the owner's explicit tap — derived from structured fields only. */
  ownerTapReasons: OwnerTapReason[];
  /** True while an open security advisory is unresolved: nothing proceeds until the owner taps. */
  disqualified: boolean;
  dataDependencies: string[];
  hardwareRequirement: string | null;
  maintenanceCost: 'low' | 'medium' | 'high';
  acceptanceProof: string;
  /** One-line operator summary: found → why it matters → local vs external. */
  summary: string;
  /** ALWAYS true and build ALWAYS false: acquisition/implementation is operator-gated. */
  userGated: true;
  build: false;
  /** Present only when the resource cannot even be proposed for a local build right now. */
  blockedReason: string | null;
}

/** Normalize a registered-skill list to the capability tokens it already covers (lowercased). */
function coveredTokens(registeredSkillIds: string[]): Set<string> {
  return new Set(registeredSkillIds.map((s) => String(s).toLowerCase().trim()).filter(Boolean));
}

/** A capability is "reused" when a registered skill id/name shares a meaningful token with it. */
function isCovered(capability: string, covered: Set<string>): boolean {
  const words = capability.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  for (const token of covered) {
    for (const w of words) if (token.includes(w) || w.includes(token)) return true;
  }
  return false;
}

/** Canonical order of owner-tap reasons, so the same fields always produce the same list. */
const OWNER_TAP_ORDER: OwnerTapReason[] = [
  'LICENCE_COPYLEFT', 'LICENCE_WEAK_COPYLEFT', 'LICENCE_UNKNOWN', 'OPEN_ADVISORY', 'ARCHIVED', 'INACTIVE', 'SENSITIVE_WIRING',
];

/**
 * Why a resource cannot move without the owner's explicit tap, from STRUCTURED fields only: the licence id
 * (through the one licence truth), the open-advisory list and the repository activity flags. Never the
 * description, name, topics or any other text the resource's authors wrote.
 */
export function ownerTapReasonsFor(resource: Pick<DiscoveredResource, 'license' | 'advisories' | 'activity'>): OwnerTapReason[] {
  const reasons: OwnerTapReason[] = [];
  const licenceClass = candidateLicenceClass(resource.license);
  if (licenceClass === 'copyleft') reasons.push('LICENCE_COPYLEFT');
  if (licenceClass === 'weak-copyleft') reasons.push('LICENCE_WEAK_COPYLEFT');
  if (licenceClass === 'unknown') reasons.push('LICENCE_UNKNOWN');
  if ((resource.advisories ?? []).length > 0) reasons.push('OPEN_ADVISORY');
  if (resource.activity?.archived === true) reasons.push('ARCHIVED');
  if (resource.activity?.inactive === true) reasons.push('INACTIVE');
  return reasons;
}

function monthsSincePush(resource: Pick<DiscoveredResource, 'activity'>): number | null {
  const months = resource.activity?.monthsSincePush;
  return typeof months === 'number' && Number.isFinite(months) ? Math.max(0, Math.floor(months)) : null;
}

/** The plain external-dependency line for one owner-tap reason (Solomon's own wording, never resource text). */
function ownerTapPlain(reason: OwnerTapReason, resource: DiscoveredResource): string {
  const shown = String(resource.license ?? '').trim() || 'none stated';
  const advisories = (resource.advisories ?? []).length;
  const months = monthsSincePush(resource);
  switch (reason) {
    case 'LICENCE_COPYLEFT': return `owner licence review: copyleft (${shown}) — only ever across a process boundary, never into the core`;
    case 'LICENCE_WEAK_COPYLEFT': return `owner licence review: weak copyleft (${shown}) — file or package boundary only, never into the core`;
    case 'LICENCE_UNKNOWN': return `owner licence review: licence unknown (${shown}) — ask the owner, do not import`;
    case 'OPEN_ADVISORY': return `owner tap: ${advisories} open security advisor${advisories === 1 ? 'y' : 'ies'} — disqualified until the owner taps`;
    case 'ARCHIVED': return 'owner tap: repository is archived — required before the sandbox';
    case 'INACTIVE': return `owner tap: repository inactive${months === null ? '' : ` (${months} months since the last push)`} — required before the sandbox`;
    case 'SENSITIVE_WIRING': return 'owner approval: sensitive wiring — required per capability';
  }
}

export function buildGovernedProposal(
  resource: DiscoveredResource,
  context: { registeredSkillIds?: string[]; hasCuda?: boolean },
): GovernedBuildProposal {
  const covered = coveredTokens(context.registeredSkillIds ?? []);
  const capabilities = [...new Set(resource.capabilities.map((c) => c.trim()).filter(Boolean))];
  const reuse = capabilities.filter((c) => isCovered(c, covered));
  const gaps = capabilities.filter((c) => !reuse.includes(c));

  // ONE licence truth. A process boundary is how a copyleft service is STAGED, never a licence clearance:
  // copyleft, weak copyleft and unknown are all owner-review, so only permissive is clear.
  const licenceClass = candidateLicenceClass(resource.license);
  const licenseClear = licenceClass === 'permissive';
  const ownerTapReasons = ownerTapReasonsFor(resource);
  const disqualified = ownerTapReasons.includes('OPEN_ADVISORY');
  const needsCuda = resource.hardware?.requiresCuda === true;
  const cudaUnavailable = needsCuda && context.hasCuda !== true;
  const needsKey = resource.auth === 'api-key';

  const externalDependencies: string[] = [];
  if (needsKey) externalDependencies.push('provider credential (seal before use)');
  if (cudaUnavailable) externalDependencies.push('CUDA GPU (activates on the NVIDIA/Studio upgrade)');
  const tapPlain = ownerTapReasons.map((reason) => ownerTapPlain(reason, resource));
  externalDependencies.push(...tapPlain);
  // A public-read resource with a permissive licence, no owner tap pending and no hardware gate runs locally now.
  const runsLocal = !cudaUnavailable && !needsKey && ownerTapReasons.length === 0;

  const hardwareRequirement = needsCuda ? 'CUDA GPU' : resource.hardware?.platform ?? null;
  const maintenanceCost: GovernedBuildProposal['maintenanceCost'] =
    resource.heavyweight || needsCuda ? 'high' : resource.kind === 'data-source' && !needsKey ? 'low' : 'medium';

  const acceptanceProof = resource.acceptanceProof
    ?? (resource.kind === 'data-source'
      ? `A live read of ${resource.name} returns real, timestamped records for a sample query (or an honest empty), rendered as cited evidence — never fabricated.`
      : resource.kind === 'model-method'
        ? `The method runs on qualifying hardware and produces a measurably improved model on a held-out eval; gated + inert on non-qualifying hardware.`
        : `The tool is invoked through a governed adapter on a sample task and its output is verified; nothing auto-installs.`);

  const tapSentence = tapPlain.join('; ');
  const blockedReason = disqualified
    ? `Disqualified until the owner taps: ${tapSentence}.`
    : cudaUnavailable
      ? `Requires a CUDA GPU — stage it now, it activates on the hardware upgrade.${tapPlain.length ? ` The owner's tap is also needed: ${tapSentence}.` : ''}`
      : tapPlain.length
        ? `Needs the owner's tap before any build: ${tapSentence}.`
        : null;

  const whereItRuns = runsLocal
    ? 'runs locally now'
    : disqualified ? 'disqualified until the owner taps'
      : cudaUnavailable ? 'stages now, runs on the CUDA upgrade'
        : ownerTapReasons.length ? 'needs the owner\'s tap first'
          : 'runs once its credential is sealed';
  const summary = `${resource.name}: ${gaps.length ? `${gaps.length} new capabilit${gaps.length === 1 ? 'y' : 'ies'}` : 'no new capability'} (${capabilities.length} total, ${reuse.length} already covered) — ${resource.description.replace(/\.$/, '')}; ${whereItRuns}.`;

  return {
    resourceId: resource.id,
    name: resource.name,
    kind: resource.kind,
    capabilities,
    reuse,
    gaps,
    runsLocal,
    externalDependencies,
    license: resource.license,
    licenseClear,
    licenceClass,
    ownerTapReasons,
    disqualified,
    dataDependencies: [...new Set(resource.dataDependencies ?? [])],
    hardwareRequirement,
    maintenanceCost,
    acceptanceProof,
    summary,
    userGated: true,
    build: false,
    blockedReason,
  };
}

/** Rank proposals for the operator in tiers: buildable-now first, then not-local-but-unblocked
 *  (e.g. seal a credential now), then blocked/hardware-gated (e.g. waiting on the CUDA upgrade or the
 *  owner's tap), then disqualified by an open advisory last; within a tier by new-capability count, then
 *  name. Deterministic. Ranking is presentation only — it never auto-builds. */
export function rankProposals(proposals: GovernedBuildProposal[]): GovernedBuildProposal[] {
  const tier = (p: GovernedBuildProposal) => (p.disqualified ? 3 : p.runsLocal ? 0 : p.blockedReason ? 2 : 1);
  return [...proposals].sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    if (a.gaps.length !== b.gaps.length) return b.gaps.length - a.gaps.length;
    return a.name.localeCompare(b.name);
  });
}

// ── STRUCTURED CAPABILITY REQUEST — what the Kingmaker risk classifier is allowed to see ─────────────

export interface StructuredCapabilityRequest {
  /** Built ONLY from Solomon-owned / structured values. Never the resource's description or name. */
  requestPlain: string;
  /** Floor for kingmaker-lifecycle-join.enterKingmakerLifecycle({ structuredRiskFloor }). */
  structuredRiskFloor: { riskClass: KingmakerRiskClass; reasons: string[] };
}

const SENSITIVE_WIRING_ORDER: SensitiveWiring[] = ['money', 'comms', 'credentials', 'customer-data'];

/** Neutral acceptance proofs by kind — unlike the proposal default, these never name the resource. */
const NEUTRAL_ACCEPTANCE: Record<ResourceKind, string> = {
  'data-source': 'A live read returns real, timestamped records for a sample query (or an honest empty), rendered as cited evidence — never fabricated.',
  'model-method': 'The method runs on qualifying hardware and produces a measurably improved model on a held-out eval; gated + inert on non-qualifying hardware.',
  tool: 'The tool is invoked through a governed adapter on a sample task and its output is verified; nothing auto-installs.',
};

/** One line, bounded: a value can never forge an extra line of the request. */
function oneLine(value: string, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * The Kingmaker request for a discovered resource, built from structured fields only, plus a risk floor:
 *   RED    any sensitive wiring (money, comms, credentials, customer data) — per-capability owner approval;
 *   YELLOW any owner-tap reason (licence, open advisory, archived, inactive) or the proposal cannot run locally;
 *   GREEN  otherwise.
 * The floor is applied with applyStructuredRiskFloor, so the request text can raise the class but never lower
 * it. Contract for callers: `resource.capabilities` are the GAP's capability labels and `resource.acceptanceProof`
 * is the gap's acceptance-test description — Solomon-owned values — never repository text.
 */
export function structuredCapabilityRequest(
  resource: DiscoveredResource,
  proposal: GovernedBuildProposal,
  opts: { wiring?: SensitiveWiring[] } = {},
): StructuredCapabilityRequest {
  const wiring = SENSITIVE_WIRING_ORDER.filter((w) => (opts.wiring ?? []).includes(w));
  // Recomputed from the resource as well as read from the proposal: a hand-built proposal cannot drop a reason.
  const reasonSet = new Set<OwnerTapReason>([...ownerTapReasonsFor(resource), ...proposal.ownerTapReasons]);
  if (wiring.length) reasonSet.add('SENSITIVE_WIRING');
  const tapReasons = OWNER_TAP_ORDER.filter((r) => reasonSet.has(r));

  const licenceClass = candidateLicenceClass(resource.license);
  const advisoryCount = (resource.advisories ?? []).length;
  const archived = resource.activity?.archived === true;
  const inactive = resource.activity?.inactive === true;
  const months = monthsSincePush(resource);
  const pinned = /^[0-9a-f]{7,64}$/i.test(String(resource.pinnedSha ?? '')) ? String(resource.pinnedSha).toLowerCase() : null;
  const runsLocal = proposal.runsLocal && tapReasons.length === 0;
  const labels = [...new Set((proposal.gaps.length ? proposal.gaps : proposal.capabilities).map((label) => oneLine(label, 120)).filter(Boolean))];
  const acceptance = oneLine(resource.acceptanceProof ?? '', 400) || NEUTRAL_ACCEPTANCE[resource.kind];

  let riskClass: KingmakerRiskClass;
  const reasons: string[] = [];
  if (wiring.length) {
    riskClass = 'RED';
    reasons.push(...wiring.map((w) => `sensitive wiring: ${w} — per-capability owner approval`));
  } else if (tapReasons.length || !runsLocal) {
    riskClass = 'YELLOW';
  } else {
    riskClass = 'GREEN';
    reasons.push('structured fields clear: permissive licence, no open advisory, active repository, runs locally');
  }
  if (riskClass !== 'GREEN') {
    reasons.push(...tapReasons.filter((r) => r !== 'SENSITIVE_WIRING').map((r) => `owner tap: ${r}`));
    if (!proposal.runsLocal && !tapReasons.length) reasons.push(`not runnable locally: ${proposal.externalDependencies.join('; ') || 'external dependency'}`);
  }

  const requestPlain = [
    `Build governed capability for: ${labels.join('; ') || 'unlabelled gap'}.`,
    `Licence class: ${licenceClass}.`,
    `Open security advisories: ${advisoryCount}.`,
    `Repository archived: ${archived ? 'yes' : 'no'}. Repository inactive: ${inactive ? `yes${months === null ? '' : ` (${months} months since the last push)`}` : 'no'}.`,
    `Pinned commit: ${pinned ?? 'not pinned'}.`,
    `Runs locally: ${runsLocal ? 'yes' : 'no'}.`,
    `Owner tap required: ${tapReasons.length ? tapReasons.join(', ') : 'none'}.`,
    `Sensitive wiring: ${wiring.length ? wiring.join(', ') : 'none'}.`,
    `Acceptance proof: ${acceptance}`,
    riskClass === 'GREEN' ? '' : `Research required before build: ${reasons.join('; ')}.`,
  ].filter(Boolean).join('\n');

  return { requestPlain, structuredRiskFloor: { riskClass, reasons } };
}
