import type { DecisionRequest, DecisionResponse } from '../../../contracts/types.js';
import { sha256 } from '../utils/hashing.js';

export type PersonaProfile = 'professional' | 'rogue';

export interface PersonaRenderMetadata {
  [key: string]: unknown;
schemaVersion: 'persona-renderer-v1';
  profile: PersonaProfile;
  lexiconPolicy: string;
  rendererVersion: 'rc4-persona-router-v1';
  presentationOnly: true;
  invariantHash: string;
  profanityEnabled: boolean;
}

export interface CanonicalEvidencePacket {
  [key: string]: unknown;
  schemaVersion: 'canonical-evidence-packet-v1';
  evidence: Record<string, unknown>;
  reasoning: Record<string, unknown>;
  governance: Record<string, unknown>;
  truthEnvelope: unknown;
  audit: Record<string, unknown>;
  projectTwin: unknown;
  immutableHash: string;
}
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function profileToken(value: unknown): PersonaProfile | null {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[_\s-]+/g, '_');
  if (normalized === 'rogue' || normalized === 'rogue_operator') return 'rogue';
  if (normalized === 'professional' || normalized === 'enterprise' || normalized === 'formal') return 'professional';
  return null;
}

export function resolvePersonaProfile(request: DecisionRequest & Record<string, unknown>): PersonaProfile {
  const structuredInputs = asRecord(request.structuredInputs);
  return profileToken(request.personaProfile)
    ?? profileToken(request.persona)
    ?? profileToken(request.presentationProfile)
    ?? profileToken(structuredInputs.personaProfile)
    ?? profileToken(structuredInputs.persona)
    ?? 'professional';
}

function profanityEnabled(request: DecisionRequest & Record<string, unknown>): boolean {
  const structuredInputs = asRecord(request.structuredInputs);
  return request.allowProfanity === true || structuredInputs.allowProfanity === true;
}

function canonicalAnswer(response: DecisionResponse & Record<string, unknown>): string {
  return String(
    response.answer
      ?? response.executiveSummary
      ?? response.decision
      ?? response.plainLanguageSummary
      ?? 'Solomon completed the governed evaluation.',
  ).trim();
}

export function buildPersonaInvariantPayload(response: DecisionResponse & Record<string, unknown>): Record<string, unknown> {
  return {
    evidence: {
      sourceMaterials: response.sourceMaterials ?? [],
      sourceTriage: response.sourceTriage ?? null,
      acceptedSources: response.acceptedSources ?? [],
      rejectedSources: response.rejectedSources ?? [],
      sourcesUsed: response.sourcesUsed ?? [],
      sourcesUsedCount: response.sourcesUsedCount ?? 0,
    },
    reasoning: {
      confidence: response.confidence ?? null,
      confidenceBand: response.confidenceBand ?? null,
      verdict: response.verdict ?? null,
      policyStatus: response.policyStatus ?? null,
      decisionHighlight: response.decisionHighlight ?? null,
      recommendation: asRecord(response.truthEnvelope).recommendation ?? response.answer ?? response.executiveSummary ?? null,
      keyRisks: response.keyRisks ?? [],
      changeMindFactors: response.changeMindFactors ?? [],
      changeMindClause: response.changeMindClause ?? null,
    },
    governance: {
      requestPath: response.requestPath ?? null,
      governanceApplied: response.governanceApplied ?? null,
      inquiryPipeline: response.inquiryPipeline ?? null,
      actionAuthority: response.actionAuthority ?? null,
      integrityFlags: response.integrityFlags ?? null,
    },
    truthEnvelope: response.truthEnvelope ?? null,
    audit: {
      auditHash: response.auditHash ?? null,
      previousHash: response.previousHash ?? null,
      replayAvailable: response.replayAvailable ?? null,
      sessionHistory: response.sessionHistory ?? null,
    },
    projectTwin: response.projectTwin ?? null,
  };
}

export function personaInvariantHash(response: DecisionResponse & Record<string, unknown>): string {
  return sha256(buildPersonaInvariantPayload(response));
}

export function buildCanonicalEvidencePacket(response: DecisionResponse & Record<string, unknown>): CanonicalEvidencePacket {
  const payload = buildPersonaInvariantPayload(response);
  return {
    schemaVersion: 'canonical-evidence-packet-v1',
    ...payload,
    evidence: asRecord(payload.evidence),
    reasoning: asRecord(payload.reasoning),
    governance: asRecord(payload.governance),
    truthEnvelope: payload.truthEnvelope,
    audit: asRecord(payload.audit),
    projectTwin: payload.projectTwin,
    immutableHash: sha256(payload),
  };
}

function withoutPresentationFields(
  response: DecisionResponse & Record<string, unknown>,
): DecisionResponse & Record<string, unknown> {
  const {
    persona: _persona,
    personaRenderedAnswer: _personaRenderedAnswer,
    spokenAnswer: _spokenAnswer,
    personaInvariantHash: _personaInvariantHash,
    presentationRender: _presentationRender,
    ...canonical
  } = response;
  return canonical as DecisionResponse & Record<string, unknown>;
}

function renderProfessional(answer: string): string {
  return `Professional briefing:\n${answer}`;
}

function renderRogue(answer: string, allowProfanity: boolean): string {
  const aside = allowProfanity
    ? 'Rogue operator read: same evidence, less corporate fog. If the workflow was sloppy, it gets called sloppy.'
    : 'Rogue operator read: same evidence, less corporate fog. Bad assumptions get called out without cheap shots.';
  return `${aside}\n${answer}`;
}

export function renderPersonaPresentation(answer: string, profile: PersonaProfile, allowProfanity = false): string {
  return profile === 'rogue' ? renderRogue(answer, allowProfanity) : renderProfessional(answer);
}

function buildPersonaMetadata(profile: PersonaProfile, invariantHash: string, allowProfanity: boolean): PersonaRenderMetadata {
  return {
    schemaVersion: 'persona-renderer-v1',
    profile,
    lexiconPolicy: profile === 'rogue'
      ? 'Presentation may be sharp, sarcastic, and witty; facts, source selection, confidence, recommendation, governance, audit, and Project Twin state are immutable.'
      : 'Formal enterprise-safe presentation; facts, source selection, confidence, recommendation, governance, audit, and Project Twin state are immutable.',
    rendererVersion: 'rc4-persona-router-v1',
    presentationOnly: true,
    invariantHash,
    profanityEnabled: allowProfanity,
  };
}

function existingCanonicalEvidencePacket(response: DecisionResponse & Record<string, unknown>): CanonicalEvidencePacket | null {
  const packet = asRecord(response.canonicalEvidencePacket);
  return packet.schemaVersion === 'canonical-evidence-packet-v1' && typeof packet.immutableHash === 'string'
    ? packet as unknown as CanonicalEvidencePacket
    : null;
}

export function applyPersonaRenderer(
  request: DecisionRequest & Record<string, unknown>,
  response: DecisionResponse,
): DecisionResponse & {
  canonicalEvidencePacket: CanonicalEvidencePacket;
  persona: PersonaRenderMetadata;
  personaRenderedAnswer: string;
  spokenAnswer: string;
  personaInvariantHash: string;
  presentationRender: Record<string, unknown>;
} {
  const responseRecord = response as DecisionResponse & Record<string, unknown>;
  const profile = resolvePersonaProfile(request);
  const allowProfanity = profanityEnabled(request);
  const canonicalEvidencePacket = buildCanonicalEvidencePacket(responseRecord);
  const invariantHash = canonicalEvidencePacket.immutableHash;
  const personaRenderedAnswer = renderPersonaPresentation(canonicalAnswer(responseRecord), profile, allowProfanity);
  const metadata = buildPersonaMetadata(profile, invariantHash, allowProfanity);


  return {
    ...response,
    canonicalEvidencePacket,
    persona: metadata,
    personaRenderedAnswer,
    spokenAnswer: personaRenderedAnswer,
    personaInvariantHash: invariantHash,
    presentationRender: {
      schemaVersion: 'presentation-render-v1',
      target: profile,
      presentationOnly: true,
      retrievalPerformed: false,
      governanceRecomputed: false,
      evidenceMutated: false,
      auditMutated: false,
    },
  };
}

export function renderDecisionPresentation(params: {
  response: DecisionResponse & Record<string, unknown>;
  personaProfile: PersonaProfile;
  allowProfanity?: boolean;
}): ReturnType<typeof applyPersonaRenderer> {
  const canonical = withoutPresentationFields(params.response);
  const allowProfanity = params.allowProfanity === true;
  const canonicalEvidencePacket = existingCanonicalEvidencePacket(params.response) ?? buildCanonicalEvidencePacket(canonical);
  const invariantHash = String(params.response.personaInvariantHash ?? canonicalEvidencePacket.immutableHash);
  const personaRenderedAnswer = renderPersonaPresentation(canonicalAnswer(canonical), params.personaProfile, allowProfanity);
  return {
    ...canonical,
    canonicalEvidencePacket,
    persona: buildPersonaMetadata(params.personaProfile, invariantHash, allowProfanity),
    personaRenderedAnswer,
    spokenAnswer: personaRenderedAnswer,
    personaInvariantHash: invariantHash,
    presentationRender: {
      schemaVersion: 'presentation-render-v1',
      target: params.personaProfile,
      presentationOnly: true,
      retrievalPerformed: false,
      governanceRecomputed: false,
      evidenceMutated: false,
      auditMutated: false,
    },
  } as ReturnType<typeof applyPersonaRenderer>;
}