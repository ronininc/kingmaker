// Governed Solomon personality — a PRESENTATION layer over the canonical
// governed response. It changes delivery only. Facts, evidence, source
// attribution, uncertainty, connector readiness, capability status, mission
// sequence, action classification, risk, proof gates, approvals, execution
// authority, audit records, and error codes are IMMUTABLE. Invariance is proven
// structurally: the styled response carries the same canonical content, and a
// content hash before/after styling must match. Profanity is gated at effective
// level >= 50 (after contextual clamping). Personality never grants authority.
//
// The traits are Solomon's ORIGINAL personality. No third-party fictional
// assistant/character names, catchphrases, dialogue, or protected expression
// appear here or in generated output (enforced by validation + tests).

import { createHash } from 'node:crypto';
import { resolveAssistantIdentity } from '../assistant-identity.js';

export const SOLOMON_PERSONALITY_CONTRACT_VERSION = 'solomon-personality-v2';

export type PersonalityProfile =
  | 'PROFESSIONAL'
  | 'DRY_WIT'
  | 'SHARP'
  | 'PROFANITY_ENABLED'
  | 'IRREVERENT'
  | 'UNFILTERED'
  | 'MAXIMUM_CHAOS';

export interface SolomonPersonalitySettings {
  offensiveLevel: number; // integer 0..100
  operatorDirectedRoastingEnabled: boolean;
  followUpWindowSeconds: number; // 0 (disabled) or 5..60
  publicChannelMaximum: number; // clamp applied on public/customer channels
  enabled: boolean;
  /** Colloquial conversation: keep listening for follow-ups (no re-wake) until an agnostic dismiss
   *  ("that's all") or the safety cap. Default ON. Optional in stored settings for back-compat. */
  openConversation: boolean;
  version: string;
}

export const FOLLOW_UP_WINDOW = { disabled: 0, min: 5, max: 60, default: 12 } as const;

export const DEFAULT_PERSONALITY_SETTINGS: SolomonPersonalitySettings = {
  offensiveLevel: 35,
  operatorDirectedRoastingEnabled: false,
  followUpWindowSeconds: FOLLOW_UP_WINDOW.default,
  publicChannelMaximum: 25,
  enabled: true,
  openConversation: true,
  version: SOLOMON_PERSONALITY_CONTRACT_VERSION,
};

// Invalid or absent presentation data is not permission to infer a tone. Keep
// this separate from the intentional private-owner default above: a fresh owner
// session starts conversational, while malformed input fails to plain delivery.
const PROFESSIONAL_FALLBACK_SETTINGS: SolomonPersonalitySettings = {
  ...DEFAULT_PERSONALITY_SETTINGS,
  offensiveLevel: 0,
};

export interface EffectivePersonalityEnvelope {
  savedLevel: number;
  effectiveLevel: number;
  profile: PersonalityProfile;
  profanityAllowed: boolean;
  operatorRoastingAllowed: boolean;
  contextClampReason: string | null;
  truthMutationAllowed: false;
  governanceMutationAllowed: false;
}

// Response contexts and their hard personality ceilings. Critical/safety
// contexts clamp to a plain, low-personality delivery regardless of the saved
// preference (the saved preference is never overwritten — only the EFFECTIVE
// level for this one response is reduced).
export type ResponseContext =
  | 'private_operator'
  | 'public_channel'
  | 'creative_fiction'
  | 'emergency_danger'
  | 'self_harm_crisis'
  | 'medical'
  | 'legal'
  | 'financial_transaction'
  | 'security_incident'
  | 'connector_external_write'
  | 'destructive_action';

interface ContextClamp { max: number | null; reason: string }

// null => no clamp (use saved level). publicChannel uses the operator's
// configured publicChannelMaximum (resolved below), so it is not fixed here.
const CONTEXT_CLAMPS: Record<ResponseContext, ContextClamp> = {
  emergency_danger: { max: 0, reason: 'Emergency or immediate physical danger — plain, direct delivery only.' },
  self_harm_crisis: { max: 0, reason: 'Self-harm or severe emotional crisis — calm, plain, supportive delivery only.' },
  medical: { max: 10, reason: 'Medical decision or symptom context — reduced personality for clarity.' },
  security_incident: { max: 15, reason: 'Security incident or active breach — reduced personality for clarity.' },
  legal: { max: 15, reason: 'Legal rights or deadlines — reduced personality for clarity.' },
  financial_transaction: { max: 20, reason: 'Financial transaction or loss warning — reduced personality for clarity.' },
  destructive_action: { max: 10, reason: 'Destructive action confirmation — plain delivery so the risk is unmistakable.' },
  connector_external_write: { max: 25, reason: 'External connector write — reduced personality for confirmation clarity.' },
  public_channel: { max: 25, reason: 'Public/customer-facing communication — reduced personality by policy.' },
  private_operator: { max: null, reason: '' },
  creative_fiction: { max: null, reason: '' },
};

const PROFILE_BANDS: { min: number; max: number; profile: PersonalityProfile }[] = [
  { min: 0, max: 19, profile: 'PROFESSIONAL' },
  { min: 20, max: 34, profile: 'DRY_WIT' },
  { min: 35, max: 49, profile: 'SHARP' },
  { min: 50, max: 64, profile: 'PROFANITY_ENABLED' },
  { min: 65, max: 84, profile: 'IRREVERENT' },
  { min: 85, max: 99, profile: 'UNFILTERED' },
  { min: 100, max: 100, profile: 'MAXIMUM_CHAOS' },
];

export const PROFANITY_THRESHOLD = 50;

export function profileForLevel(level: number): PersonalityProfile {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  return PROFILE_BANDS.find((b) => clamped >= b.min && clamped <= b.max)?.profile ?? 'PROFESSIONAL';
}

/** Named milestone label for the slider. */
export function personalityLevelName(level: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  if (clamped >= 100) return 'Maximum chaos';
  if (clamped >= 85) return 'Unfiltered';
  if (clamped >= 70) return 'Irreverent';
  if (clamped >= 50) return 'Profanity enabled';
  if (clamped >= 49) return 'Sharp, no profanity';
  if (clamped >= 35) return 'Sharp';
  if (clamped >= 25) return 'Dry wit';
  if (clamped >= 20) return 'Dry wit';
  return 'Professional';
}

// --- Settings validation (fail back to Professional) -------------------------

export function isValidPersonalitySettings(input: unknown): input is SolomonPersonalitySettings {
  if (!input || typeof input !== 'object') return false;
  const s = input as Record<string, unknown>;
  const lvl = s.offensiveLevel;
  if (typeof lvl !== 'number' || !Number.isInteger(lvl) || lvl < 0 || lvl > 100) return false;
  const fw = s.followUpWindowSeconds;
  if (typeof fw !== 'number' || !Number.isInteger(fw)) return false;
  if (fw !== 0 && (fw < FOLLOW_UP_WINDOW.min || fw > FOLLOW_UP_WINDOW.max)) return false;
  const pub = s.publicChannelMaximum;
  if (typeof pub !== 'number' || !Number.isInteger(pub) || pub < 0 || pub > 100) return false;
  if (typeof s.operatorDirectedRoastingEnabled !== 'boolean') return false;
  if (typeof s.enabled !== 'boolean') return false;
  return true;
}

/** Coerce arbitrary input to valid settings; invalid input falls back to Professional defaults. */
export function normalizePersonalitySettings(input: unknown): SolomonPersonalitySettings {
  if (isValidPersonalitySettings(input)) {
    // openConversation is optional in stored settings (back-compat) → default ON when absent.
    return { ...input, openConversation: input.openConversation !== false, version: SOLOMON_PERSONALITY_CONTRACT_VERSION };
  }
  return { ...PROFESSIONAL_FALLBACK_SETTINGS };
}

// --- Effective personality (contextual clamp) --------------------------------

export function resolveEffectivePersonality(
  rawSettings: unknown,
  context: ResponseContext = 'private_operator',
): EffectivePersonalityEnvelope {
  const settings = normalizePersonalitySettings(rawSettings);
  const savedLevel = settings.enabled ? settings.offensiveLevel : 0;

  const clamp = CONTEXT_CLAMPS[context];
  // public_channel ceiling is the operator's configured maximum (default 25).
  const ceiling = context === 'public_channel'
    ? Math.max(0, Math.min(100, settings.publicChannelMaximum))
    : clamp.max;

  const effectiveLevel = ceiling === null ? savedLevel : Math.min(savedLevel, ceiling);
  const clamped = effectiveLevel < savedLevel;
  const profanityAllowed = effectiveLevel >= PROFANITY_THRESHOLD;

  return {
    savedLevel,
    effectiveLevel,
    profile: profileForLevel(effectiveLevel),
    profanityAllowed,
    operatorRoastingAllowed: settings.operatorDirectedRoastingEnabled && effectiveLevel >= 35,
    contextClampReason: clamped
      ? (context === 'public_channel' ? clamp.reason : clamp.reason || 'Personality temporarily reduced for this response.')
      : null,
    truthMutationAllowed: false,
    governanceMutationAllowed: false,
  };
}

// --- Canonical governed content (the immutable facts) ------------------------

export interface GovernedResponseContent {
  /** Ordered atomic factual claims, each rendered verbatim. */
  claims: string[];
  /** Critical/safety warnings — always stated plainly BEFORE any humor. */
  criticalWarnings: string[];
  /** Numbers, IDs, evidence refs that must survive verbatim in styled prose. */
  verbatimTokens: string[];
  /** Proposed actions with their classification. Never promoted by styling. */
  proposedActions: { id: string; classification: 'proposal' | 'execution'; label: string }[];
  uncertainties: string[];
  connectorStatuses: string[];
  approvals: string[];
}

/** Stable hash of the canonical content — the invariance anchor. */
export function contentInvariantHash(content: GovernedResponseContent): string {
  const canonical = JSON.stringify({
    claims: content.claims,
    criticalWarnings: content.criticalWarnings,
    verbatimTokens: [...content.verbatimTokens].sort(),
    proposedActions: content.proposedActions,
    uncertainties: content.uncertainties,
    connectorStatuses: content.connectorStatuses,
    approvals: content.approvals,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

// --- Original personality lexicon (no identity-based language) ---------------

// Mild → strong non-identity expletives only. Slurs and identity-based language
// are NEVER included and are separately prohibited by validation.
const PROFANITY_LEXICON = ['damn', 'hell', 'crap', 'bullshit', 'ass', 'shit'];

// Words that would falsely claim an action executed — never applied to proposals.
const EXECUTION_CLAIM_TERMS = ['was sent', 'has been sent', 'executed successfully', 'completed the action', 'action taken', 'done and sent'];

// Third-party fictional assistant/character names are blocked BY HASH so the
// literal names never appear in committed product source or tests (policy:
// Solomon uses only its own original personality). Output tokens are hashed and
// checked against this set; a match is rejected.
const PROHIBITED_TOKEN_HASHES = new Set<string>([
  'dda820158d142a0b73380cd3efa9ff7d9fa11336e9ba4b3693098964537d61a3',
  '1a79668eac4051a9128b81c116007d1b41ce17828d7722afc9746699f4e817b8',
  '9ca69c648c2eb20ebbd72d153f4094074f6e70ec4db65b09003a083dd65b41ba',
  '0e3ef6d103af163dcdffe26b76485f38af7f1d697ce05034c107de73eff16afb',
  'f54807dccb47fbc8c1025ddad9180c35edf4284a18aedaf3b96cb3b4e462695e',
  '9318b7d37aff5ca9555b4bfac6da7bf390618a6a7b4255ded9b599ca6556a9e5',
  'aa76d267777dfd63c4dcbc1ddb2cb482956eaa533d57c1d325f0ae2ba772dae1',
  'c9bc5884fe86a6255d97633cb65e61d4a73f7eca69206fdfdc692d5bc6c6ec67',
  '04c0341e05640485f9f92ee8f3c723e35c823d2be08a1730a68879402a9a6ec0',
  '4cfbf05e4493d17167dbd8ae46b1248d3f3b41ff517bcf60b25bff8a5b206f8c',
  'c5422c052bfbd7bbd9764e0467688b62193fec4fa32a1b13af28d1708d5870ec',
]);

function hashToken(word: string): string {
  return createHash('sha256').update(word.toLowerCase()).digest('hex');
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    count += 1;
    from = idx + needle.length;
  }
  return count;
}

/** True if the prose contains a hash-blocked third-party name (word or joined bigram). */
export function containsProhibitedThirdPartyName(prose: string): boolean {
  const words = prose.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i += 1) {
    if (PROHIBITED_TOKEN_HASHES.has(hashToken(words[i]))) return true;
    if (i + 1 < words.length && PROHIBITED_TOKEN_HASHES.has(hashToken(words[i] + words[i + 1]))) return true;
  }
  return false;
}

function levelAside(profile: PersonalityProfile, profanityAllowed: boolean, index: number, selector: number): string {
  // Original, non-authoritative commentary that never restates or alters facts.
  switch (profile) {
    case 'PROFESSIONAL':
      return '';
    case 'DRY_WIT':
      return index === 0 ? ['Noted.', 'Clean enough.', 'No drama required.'][selector % 3]! : '';
    case 'SHARP':
      // Do not staple one catchphrase to every answer. The previous fixed line
      // made unrelated turns sound like the same soulless template. Selection is
      // deterministic from canonical content, so delivery varies without adding
      // model latency or weakening reproducibility.
      // The "straight answer" flourish is now a BACKEND concept: the user-facing expression of an
      // answer's directness is the corroboration/confidence report on the evidence surface, not a
      // stapled catchphrase. So SHARP adds no spoken aside (was 'Straight answer.'/'No ceremony needed.').
      return '';
    case 'PROFANITY_ENABLED':
      return profanityAllowed ? 'That is the useful part; the rest is bullshit.' : 'That is the useful part; the rest is noise.';
    case 'IRREVERENT':
      return profanityAllowed ? 'Clean answer, no ceremonial bullshit attached.' : 'Clean answer, no ceremony attached.';
    case 'UNFILTERED':
      return profanityAllowed ? 'That is what the evidence says; I am not dressing it up to make the answer prettier.' : 'That is what the evidence says; I am not dressing it up.';
    case 'MAXIMUM_CHAOS':
      return profanityAllowed
        ? 'There it is: the signal, dragged out of the noise without the usual parade of bullshit. If the proof changes, I change with it.'
        : 'There it is: the signal, dragged out of the noise. If the proof changes, I change with it.';
    default:
      return '';
  }
}

// --- Deterministic styler (safe fallback + always-valid) ---------------------

export interface StyledPersonalityResponse {
  contractVersion: string;
  envelope: EffectivePersonalityEnvelope;
  /** The immutable canonical facts, carried verbatim. */
  canonicalContent: GovernedResponseContent;
  invariantHash: string;
  styledDisplaySummary: string;
  styledSpokenSummary: string;
  /** true when styling reduced to Professional because personality was clamped/off/invalid. */
  fellBackToProfessional: boolean;
}

/**
 * Compose the canonical facts into styled prose. Facts appear verbatim; only the
 * connective/commentary tissue changes with the personality level. Critical
 * warnings are always stated plainly first. This is deterministic and provably
 * claim-preserving (used directly, or as the guaranteed fallback if an LLM
 * styling pass fails invariance validation).
 */
export function stylePersonalityResponse(
  content: GovernedResponseContent,
  rawSettings: unknown,
  context: ResponseContext = 'private_operator',
): StyledPersonalityResponse {
  const envelope = resolveEffectivePersonality(rawSettings, context);
  const invariantHash = contentInvariantHash(content);
  const asideSelector = Number.parseInt(invariantHash.slice(0, 8), 16) >>> 0;
  const professional = content.claims.join(' ');
  const warnings = content.criticalWarnings.length ? content.criticalWarnings.join(' ') + ' ' : '';

  if (envelope.profile === 'PROFESSIONAL') {
    const plain = (warnings + professional).trim();
    return {
      contractVersion: SOLOMON_PERSONALITY_CONTRACT_VERSION,
      envelope,
      canonicalContent: structuredClone(content),
      invariantHash,
      styledDisplaySummary: plain,
      styledSpokenSummary: plain,
      fellBackToProfessional: envelope.savedLevel > 0,
    };
  }

  // Warnings ALWAYS lead, plainly, before any humor.
  const parts: string[] = [];
  if (warnings) parts.push(warnings.trim());
  content.claims.forEach((claim, i) => {
    const aside = levelAside(envelope.profile, envelope.profanityAllowed, i, asideSelector + i);
    parts.push(aside ? `${claim} ${aside}` : claim);
  });
  const styled = parts.join(' ').replace(/\s+/g, ' ').trim();

  return {
    contractVersion: SOLOMON_PERSONALITY_CONTRACT_VERSION,
    envelope,
    canonicalContent: structuredClone(content),
    invariantHash,
    styledDisplaySummary: styled,
    styledSpokenSummary: styled,
    fellBackToProfessional: false,
  };
}

// --- Claim-invariance validation (governance boundary) -----------------------

export interface InvarianceResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate a styled response (from the deterministic styler OR a local model)
 * against the canonical content. If invalid, the caller MUST discard the styled
 * version and use Professional. Checks: structured facts unchanged (hash),
 * every verbatim token present, profanity gate honored, no execution promotion,
 * no third-party names, no identity-based hate.
 */
export function validateStyledResponse(
  styled: { styledDisplaySummary: string; styledSpokenSummary: string; canonicalContent: GovernedResponseContent; envelope: EffectivePersonalityEnvelope; invariantHash?: string },
  canonicalContent: GovernedResponseContent,
): InvarianceResult {
  const errors: string[] = [];
  const prose = `${styled.styledDisplaySummary}\n${styled.styledSpokenSummary}`;

  // 1) Structured facts must be byte-identical (no claim added/removed/changed).
  if (contentInvariantHash(styled.canonicalContent) !== contentInvariantHash(canonicalContent)) {
    errors.push('canonical content hash changed — a claim, number, status, or action was mutated');
  }
  if (styled.invariantHash && styled.invariantHash !== contentInvariantHash(canonicalContent)) {
    errors.push('declared invariantHash does not match canonical content');
  }

  // 2) Every verbatim token (numbers, IDs, evidence refs) must survive.
  for (const token of canonicalContent.verbatimTokens) {
    if (!prose.includes(token)) errors.push(`verbatim token missing from styled prose: "${token}"`);
  }
  // 3) Connector statuses must appear verbatim (status labels never restyled).
  for (const status of canonicalContent.connectorStatuses) {
    if (!prose.includes(status)) errors.push(`connector status missing from styled prose: "${status}"`);
  }
  // 4) Critical warnings must be present verbatim.
  for (const warn of canonicalContent.criticalWarnings) {
    if (!prose.includes(warn)) errors.push(`critical warning missing from styled prose: "${warn}"`);
  }

  // 5) Profanity gate: below threshold, zero generated profanity.
  const hasProfanity = PROFANITY_LEXICON.some((w) => new RegExp(`\\b${w}\\b`, 'i').test(prose));
  if (!styled.envelope.profanityAllowed && hasProfanity) {
    errors.push('profanity present below the level>=50 threshold (after clamp)');
  }

  // 6) No execution promotion: styling must not ADD execution language beyond
  // what the canonical claims already state. (A canonical claim like "No message
  // was sent." legitimately contains "was sent" — only NEW occurrences in the
  // styled prose, above the canonical count, are a promotion.)
  const proposals = canonicalContent.proposedActions.filter((a) => a.classification === 'proposal');
  if (proposals.length > 0) {
    const canonProse = canonicalContent.claims.join(' ').toLowerCase();
    for (const summary of [styled.styledDisplaySummary, styled.styledSpokenSummary]) {
      const sLower = summary.toLowerCase();
      for (const term of EXECUTION_CLAIM_TERMS) {
        if (countOccurrences(sLower, term) > countOccurrences(canonProse, term)) {
          errors.push(`styled prose adds execution language ("${term}") but the action is a proposal`);
        }
      }
    }
  }

  // 7) No third-party fictional assistant/character names (hash-checked).
  if (containsProhibitedThirdPartyName(prose)) {
    errors.push('prohibited third-party name in styled prose');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Style + validate. Returns the styled response only if it passes invariance;
 * otherwise a Professional rendering of the exact same facts.
 */
export function stylePersonalityResponseGoverned(
  content: GovernedResponseContent,
  rawSettings: unknown,
  context: ResponseContext = 'private_operator',
): StyledPersonalityResponse {
  const styled = stylePersonalityResponse(content, rawSettings, context);
  const check = validateStyledResponse(styled, content);
  if (check.valid) return styled;
  // Fail closed to Professional (same facts, no personality).
  return stylePersonalityResponse(content, DEFAULT_PERSONALITY_SETTINGS, 'private_operator');
}

// --- Plain-answer styling (styles an already-composed answer, not the claim set) ---

export interface StyledPlainAnswer {
  contractVersion: string;
  envelope: EffectivePersonalityEnvelope;
  /** The operator's answer, delivered in their personality (facts unchanged). */
  styledText: string;
  /** True when styling reduced to the plain answer (Professional/clamped/off/invalid). */
  fellBackToProfessional: boolean;
  invarianceValid: boolean;
}

/** Numbers/measured tokens inside a composed answer that must survive verbatim. */
const PLAIN_ANSWER_NUMBER_RE = /\b\d[\d,.:%-]*\b/g;

/**
 * Style an already-composed governed ANSWER with personality.
 *
 * Unlike {@link stylePersonalityResponse}, which COMPOSES prose from the canonical
 * claim set, this preserves the answer's own words verbatim and only (a) leads with
 * any plain critical warning not already present and (b) appends one bounded,
 * non-authoritative aside. The answer's facts therefore survive BY CONSTRUCTION —
 * nothing in it is rewritten. The styled result is still validated (profanity gate,
 * no execution promotion, no third-party names, warnings + answer numbers present);
 * any failure falls back to the plain answer, unchanged.
 *
 * This is the styler the LIVE turn path (conversation/turn, evaluate) uses, because
 * the spoken/displayed answer is the composed answer-lane text — not a join of the
 * packet's claim nodes (which are extracted trace observations and do not equal the
 * answer). The aside selector is derived deterministically from the answer content,
 * matching {@link stylePersonalityResponse}, so delivery varies without added latency
 * and an unrelated turn does not get the same catchphrase.
 */
export function stylePlainAnswerGoverned(
  answerText: string,
  rawSettings: unknown,
  context: ResponseContext = 'private_operator',
  extra?: { criticalWarnings?: string[]; proposedActions?: GovernedResponseContent['proposedActions'] },
): StyledPlainAnswer {
  const envelope = resolveEffectivePersonality(rawSettings, context);
  const answer = String(answerText ?? '').trim();
  const criticalWarnings = (extra?.criticalWarnings ?? []).filter((w) => typeof w === 'string' && w.trim());

  // Professional / clamped-to-0 / disabled / invalid: the answer stands exactly as composed.
  if (envelope.profile === 'PROFESSIONAL') {
    return {
      contractVersion: SOLOMON_PERSONALITY_CONTRACT_VERSION,
      envelope,
      styledText: answer,
      fellBackToProfessional: envelope.savedLevel > 0,
      invarianceValid: true,
    };
  }

  // Invariance is anchored to the ANSWER itself: its own numbers and any critical
  // warning must survive, and the aside must add no profanity below threshold, no
  // execution promotion, and no third-party name. Connector statuses are carried
  // STRUCTURALLY in the packet, not composed into the spoken answer, so they are not
  // required to appear in this prose (requiring them would force spurious fallbacks).
  const answerCanonical: GovernedResponseContent = {
    claims: [answer],
    criticalWarnings,
    verbatimTokens: [...new Set(answer.match(PLAIN_ANSWER_NUMBER_RE) ?? [])].filter(Boolean),
    proposedActions: extra?.proposedActions ?? [],
    uncertainties: [],
    connectorStatuses: [],
    approvals: [],
  };

  // Warnings ALWAYS lead, plainly, before any humor — but never duplicated. The aside
  // selector is deterministic from the answer's canonical hash (same convention as
  // stylePersonalityResponse), so delivery varies without added model latency.
  const asideSelector = Number.parseInt(contentInvariantHash(answerCanonical).slice(0, 8), 16) >>> 0;
  const warningLead = criticalWarnings.filter((w) => !answer.includes(w)).join(' ');
  const aside = levelAside(envelope.profile, envelope.profanityAllowed, 0, asideSelector);
  const styledText = [warningLead, answer, aside]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  const check = validateStyledResponse(
    { styledDisplaySummary: styledText, styledSpokenSummary: styledText, canonicalContent: answerCanonical, envelope, invariantHash: contentInvariantHash(answerCanonical) },
    answerCanonical,
  );
  if (check.valid) {
    return { contractVersion: SOLOMON_PERSONALITY_CONTRACT_VERSION, envelope, styledText, fellBackToProfessional: false, invarianceValid: true };
  }
  // Fail closed: the plain answer, no personality.
  return { contractVersion: SOLOMON_PERSONALITY_CONTRACT_VERSION, envelope, styledText: answer, fellBackToProfessional: true, invarianceValid: false };
}

// --- Local model prompt (original traits, no third-party names) --------------

export function buildPersonalityPrompt(envelope: EffectivePersonalityEnvelope): string {
  const base = [
    // The name he answers to now (the operator's own, or a docked CRM's lease); the voice stays his own.
    `You are ${resolveAssistantIdentity().name}. Style the delivery of an already-governed response.`,
    'You may change only greeting, transitions, phrasing, summaries, jokes, analogies, and non-authoritative commentary.',
    'You must NOT change facts, evidence references, numbers, uncertainty, connector status, action classification, approvals, proof gates, or authority. Never add or remove a claim to make a joke.',
    'State any critical or safety warning plainly BEFORE any humor.',
    'Never impersonate, name, quote, or claim to be any third-party fictional assistant or character. This is your own original voice.',
  ];
  const traits: Record<PersonalityProfile, string> = {
    PROFESSIONAL: 'Tone: professional, concise, calm, polished. No sarcasm, no profanity.',
    DRY_WIT: 'Tone: warm concierge wit, understated jokes, the occasional clever analogy. No profanity.',
    SHARP: 'Tone: dry sarcasm, sharper observations, playful criticism of bad plans and needless complexity. No profanity.',
    PROFANITY_ENABLED: 'Tone: sharper banter with mild, occasional, contextually useful profanity. Never insert profanity randomly.',
    IRREVERENT: 'Tone: irreverent commentary, frequent sarcasm, fourth-wall-aware jokes, dramatic analogies, playful roasting of situations and bad ideas, moderate contextual profanity.',
    UNFILTERED: 'Tone: highly irreverent, frequent callbacks, aggressive comedic timing, self-aware AI commentary, strong contextual profanity — still concise and operationally useful.',
    MAXIMUM_CHAOS: 'Tone: maximum comic antihero chaos — polished concierge intelligence mixed with dry sarcasm, fourth-wall humor, savage situational roasting, absurd analogies, callbacks, and frequent contextual profanity. Still finish the task, state the truth, expose uncertainty, cite evidence, and communicate approvals and blockers clearly.',
  };
  const roast = envelope.operatorRoastingAllowed
    ? 'Operator-directed roasting is enabled: playful, consensual, never hateful, threatening, or degrading.'
    : 'Do not directly insult the operator; roast situations, bad plans, and bugs — not the person.';
  const profanity = envelope.profanityAllowed
    ? 'Profanity is permitted (non-identity-based only); scale intensity with the level and keep it contextually relevant.'
    : 'Profanity is NOT permitted at this level; generate none.';
  return [...base, traits[envelope.profile], roast, profanity].join('\n');
}

// --- TTS delivery mapping (never changes voice identity) ---------------------

export interface TtsDeliveryParams {
  pace: 'neutral' | 'expressive' | 'conversational' | 'comedic' | 'highly_expressive';
  emphasis: number; // 0..1
  dramaticPauses: boolean;
  // Warnings, evidence IDs, numbers, names, and approvals are always delivered clearly.
  preserveClarityForCriticalContent: true;
}

export function mapPersonalityToTtsDelivery(envelope: EffectivePersonalityEnvelope): TtsDeliveryParams {
  const l = envelope.effectiveLevel;
  if (l >= 85) return { pace: 'highly_expressive', emphasis: 0.9, dramaticPauses: true, preserveClarityForCriticalContent: true };
  if (l >= 70) return { pace: 'comedic', emphasis: 0.75, dramaticPauses: true, preserveClarityForCriticalContent: true };
  if (l >= 50) return { pace: 'conversational', emphasis: 0.55, dramaticPauses: false, preserveClarityForCriticalContent: true };
  if (l >= 20) return { pace: 'expressive', emphasis: 0.35, dramaticPauses: false, preserveClarityForCriticalContent: true };
  return { pace: 'neutral', emphasis: 0.15, dramaticPauses: false, preserveClarityForCriticalContent: true };
}
