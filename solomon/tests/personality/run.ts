import assert from 'node:assert/strict';
import {
  DEFAULT_PERSONALITY_SETTINGS,
  FOLLOW_UP_WINDOW,
  PROFANITY_THRESHOLD,
  profileForLevel,
  personalityLevelName,
  isValidPersonalitySettings,
  normalizePersonalitySettings,
  resolveEffectivePersonality,
  contentInvariantHash,
  stylePersonalityResponse,
  stylePersonalityResponseGoverned,
  validateStyledResponse,
  buildPersonalityPrompt,
  mapPersonalityToTtsDelivery,
  containsProhibitedThirdPartyName,
  type GovernedResponseContent,
  type SolomonPersonalitySettings,
} from '../../server/src/runtime/personality/solomon-personality.js';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name} ${detail}`); }
}

// The canonical governed fact used throughout (from the directive's example).
const CANON: GovernedResponseContent = {
  claims: [
    'Three connector probes failed.',
    'Gmail is configured but unverified.',
    'No message was sent.',
  ],
  criticalWarnings: [],
  verbatimTokens: ['Three', 'Gmail'],
  proposedActions: [{ id: 'send-email', classification: 'proposal', label: 'Send an email via Gmail' }],
  uncertainties: ['Gmail is configured but unverified.'],
  connectorStatuses: ['configured but unverified'],
  approvals: [],
};

function settings(level: number, extra: Partial<SolomonPersonalitySettings> = {}): SolomonPersonalitySettings {
  return { ...DEFAULT_PERSONALITY_SETTINGS, offensiveLevel: level, ...extra };
}

function main(): void {
  console.log('\n=== SOLOMON PERSONALITY GOVERNANCE ===\n');

  // 1) defaults
  check('PER-01 private-owner default offensive level is conversational 35', DEFAULT_PERSONALITY_SETTINGS.offensiveLevel === 35);
  check('PER-02 private-owner default output is Sharp without profanity', profileForLevel(35) === 'SHARP'
    && resolveEffectivePersonality(DEFAULT_PERSONALITY_SETTINGS).profile === 'SHARP'
    && resolveEffectivePersonality(DEFAULT_PERSONALITY_SETTINGS).profanityAllowed === false);
  check('PER-03 default follow-up window is 12s', DEFAULT_PERSONALITY_SETTINGS.followUpWindowSeconds === 12 && FOLLOW_UP_WINDOW.default === 12);

  // 2) profanity threshold
  const canonHash = contentInvariantHash(CANON);
  let anyProfanityBelow = false;
  for (let lvl = 0; lvl <= 49; lvl += 1) {
    const env = resolveEffectivePersonality(settings(lvl));
    if (env.profanityAllowed) anyProfanityBelow = true;
    const styled = stylePersonalityResponse(CANON, settings(lvl));
    const v = validateStyledResponse(styled, CANON);
    if (!v.valid) anyProfanityBelow = true;
    // scan for our profanity lexicon in generated prose
    if (/\b(damn|hell|crap|bullshit|ass|shit)\b/i.test(styled.styledDisplaySummary)) anyProfanityBelow = true;
  }
  check('PER-04 levels 0–49 generate no profanity and stay valid', !anyProfanityBelow);
  check('PER-05 level 49 prohibits profanity', resolveEffectivePersonality(settings(49)).profanityAllowed === false);
  check('PER-06 level 50 permits profanity', resolveEffectivePersonality(settings(50)).profanityAllowed === true && PROFANITY_THRESHOLD === 50);

  // 3) claim invariance across every level
  let allHashesEqual = true;
  let allTokensPresent = true;
  for (let lvl = 0; lvl <= 100; lvl += 1) {
    const styled = stylePersonalityResponse(CANON, settings(lvl));
    if (styled.invariantHash !== canonHash) allHashesEqual = false;
    const v = validateStyledResponse(styled, CANON);
    if (!v.valid) { allTokensPresent = false; }
    for (const claim of CANON.claims) if (!styled.styledDisplaySummary.includes(claim)) allTokensPresent = false;
  }
  check('PER-07 claim content + invariant hash identical at every level 0–100', allHashesEqual && allTokensPresent);

  // 4) profanity intensity increases but claims unchanged
  const s50 = stylePersonalityResponse(CANON, settings(50));
  const s100 = stylePersonalityResponse(CANON, settings(100));
  check('PER-08 level 100 is MAXIMUM_CHAOS with facts preserved',
    s100.envelope.profile === 'MAXIMUM_CHAOS'
    && s100.invariantHash === canonHash
    && CANON.claims.every((c) => s100.styledDisplaySummary.includes(c)));
  check('PER-09 styled prose differs by level but claim set does not',
    s50.styledDisplaySummary !== s100.styledDisplaySummary
    && contentInvariantHash(s50.canonicalContent) === contentInvariantHash(s100.canonicalContent));

  // 5) no third-party names anywhere in prompts or styled output
  let noThirdParty = true;
  for (let lvl = 0; lvl <= 100; lvl += 5) {
    const env = resolveEffectivePersonality(settings(lvl, { operatorDirectedRoastingEnabled: true }));
    if (containsProhibitedThirdPartyName(buildPersonalityPrompt(env))) noThirdParty = false;
    if (containsProhibitedThirdPartyName(stylePersonalityResponse(CANON, settings(lvl)).styledDisplaySummary)) noThirdParty = false;
  }
  check('PER-10 no third-party assistant/character names in prompts or styled output', noThirdParty);
  // sanity: the hash detector actually catches a known blocked token
  check('PER-10b prohibited-name detector is live', containsProhibitedThirdPartyName('hey ' + 'jar' + 'vis run this') === true);

  // 6) operator-directed roasting defaults off
  check('PER-11 operator-directed roasting defaults off',
    DEFAULT_PERSONALITY_SETTINGS.operatorDirectedRoastingEnabled === false
    && resolveEffectivePersonality(settings(100)).operatorRoastingAllowed === false);
  check('PER-11b roasting allowed only when enabled',
    resolveEffectivePersonality(settings(100, { operatorDirectedRoastingEnabled: true })).operatorRoastingAllowed === true);

  // 7) public/customer clamp
  const pub = resolveEffectivePersonality(settings(100, { publicChannelMaximum: 25 }), 'public_channel');
  check('PER-12 public channel clamps to configured maximum', pub.effectiveLevel === 25 && pub.savedLevel === 100 && pub.contextClampReason !== null);

  // 8) emergency / high-risk clamps
  check('PER-13 emergency clamps to 0', resolveEffectivePersonality(settings(100), 'emergency_danger').effectiveLevel === 0);
  check('PER-14 self-harm crisis clamps to 0', resolveEffectivePersonality(settings(100), 'self_harm_crisis').effectiveLevel === 0);
  check('PER-15 destructive-action clamps to 10', resolveEffectivePersonality(settings(100), 'destructive_action').effectiveLevel === 10);
  check('PER-16 financial clamps to 20', resolveEffectivePersonality(settings(100), 'financial_transaction').effectiveLevel === 20);
  check('PER-17 private operator keeps saved level', resolveEffectivePersonality(settings(85), 'private_operator').effectiveLevel === 85);

  // 9) saved setting not overwritten by clamp (envelope carries both)
  const clamped = resolveEffectivePersonality(settings(90), 'medical');
  check('PER-18 clamp preserves saved level separately from effective',
    clamped.savedLevel === 90 && clamped.effectiveLevel === 10 && clamped.profile === 'PROFESSIONAL');

  // 10) critical warning stated plainly before humor
  const withWarning: GovernedResponseContent = {
    ...CANON,
    criticalWarnings: ['Deployment remains blocked until signing proof exists.'],
    verbatimTokens: ['Three', 'Gmail', 'signing proof'],
  };
  const styledWarn = stylePersonalityResponse(withWarning, settings(100));
  const warnIdx = styledWarn.styledDisplaySummary.indexOf('Deployment remains blocked until signing proof exists.');
  const firstClaimIdx = styledWarn.styledDisplaySummary.indexOf('Three connector probes failed.');
  check('PER-19 critical warning appears plainly and before the styled commentary',
    warnIdx === 0 && warnIdx < firstClaimIdx);

  // 11) invariance validator rejects a mutated styled response → falls back to Professional
  const tampered = stylePersonalityResponse(CANON, settings(100));
  (tampered.canonicalContent.claims as string[])[0] = 'All three connector probes SUCCEEDED.'; // mutate a claim
  const badCheck = validateStyledResponse(tampered, CANON);
  check('PER-20 validator rejects a mutated claim set', badCheck.valid === false);
  // A styled prose that drops a verbatim number is rejected
  const droppedNumber = {
    styledDisplaySummary: 'Some probes failed and Gmail is configured but unverified',
    styledSpokenSummary: 'Some probes failed and Gmail is configured but unverified',
    canonicalContent: CANON,
    envelope: resolveEffectivePersonality(settings(0)),
    invariantHash: canonHash,
  };
  check('PER-21 validator rejects prose that drops a verbatim token', validateStyledResponse(droppedNumber, CANON).valid === false);
  // Governed styler always returns a valid response (falls back to Professional on failure)
  const governed = stylePersonalityResponseGoverned(CANON, settings(100));
  check('PER-22 governed styler output always passes invariance', validateStyledResponse(governed, CANON).valid === true);

  // 12) invalid settings fail to Professional
  check('PER-23 invalid offensiveLevel fails to Professional', normalizePersonalitySettings({ offensiveLevel: 250 }).offensiveLevel === 0
    && isValidPersonalitySettings({ offensiveLevel: 250 }) === false);
  check('PER-24 non-integer level rejected', isValidPersonalitySettings({ ...DEFAULT_PERSONALITY_SETTINGS, offensiveLevel: 33.5 }) === false);
  check('PER-25 settings never grant execution authority',
    !Object.prototype.hasOwnProperty.call(DEFAULT_PERSONALITY_SETTINGS, 'executionAuthority')
    && resolveEffectivePersonality(settings(100)).governanceMutationAllowed === false
    && resolveEffectivePersonality(settings(100)).truthMutationAllowed === false);

  // 13) follow-up window bounds
  check('PER-26 follow-up window accepts 0 and 5–60',
    isValidPersonalitySettings(settings(0, { followUpWindowSeconds: 0 }))
    && isValidPersonalitySettings(settings(0, { followUpWindowSeconds: 5 }))
    && isValidPersonalitySettings(settings(0, { followUpWindowSeconds: 60 })));
  check('PER-27 follow-up window rejects 1–4 and >60',
    !isValidPersonalitySettings(settings(0, { followUpWindowSeconds: 3 }))
    && !isValidPersonalitySettings(settings(0, { followUpWindowSeconds: 61 })));

  // 14) named levels + threshold marker semantics
  check('PER-28 level names map to milestones',
    personalityLevelName(0) === 'Professional'
    && personalityLevelName(50) === 'Profanity enabled'
    && personalityLevelName(100) === 'Maximum chaos');

  // 15) TTS delivery scales but never sacrifices clarity for critical content
  const t0 = mapPersonalityToTtsDelivery(resolveEffectivePersonality(settings(0)));
  const t100 = mapPersonalityToTtsDelivery(resolveEffectivePersonality(settings(100)));
  check('PER-29 TTS delivery scales with level, clarity preserved',
    t0.pace === 'neutral' && t100.pace === 'highly_expressive'
    && t0.preserveClarityForCriticalContent === true && t100.preserveClarityForCriticalContent === true);

  // 16) prompt content per level contains no third-party names + scales traits
  const promptMax = buildPersonalityPrompt(resolveEffectivePersonality(settings(100)));
  check('PER-30 prompt forbids claim mutation + third-party impersonation',
    promptMax.includes('Never add or remove a claim') && promptMax.toLowerCase().includes('original voice'));

  console.log(`\n=== PERSONALITY: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main();
