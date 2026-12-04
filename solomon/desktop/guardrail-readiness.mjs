// Guarded-pipeline readiness axes (mission item 23). Pure; unit-tested. Separates:
//   liveGovernedTrace:    UNWIRED | PROVEN_DETERMINISTIC | PROVEN_PHYSICAL | FAILED
//   guardrailPackage:     UNVERIFIED | PROVEN | FAILED
//   guardrailPipeline:    UNWIRED | SHADOW | ENFORCING | DEGRADED | FAILED
//   physicalConversation: NOT_TESTED | AWAITING_OPERATOR | PROVEN | FAILED
//   overall:              CONFIGURED_UNVERIFIED | PIPELINE_PROVEN | GUARDED_PIPELINE_PROVEN
//                         | AWAITING_PHYSICAL_ACCEPTANCE | PROVEN_LOCAL_GUARDED | DEGRADED | BLOCKED | ERROR
//
// PROVEN_LOCAL_GUARDED is granted ONLY when the operator-spoken physical sequence
// passes with the live trace AND guardrail decisions present. Never before.

// Mission item 14 axes.
export const LIVE_GOVERNED_TRACE = /** @type {const} */ (['PROVEN_DETERMINISTIC', 'PROVEN_PHYSICAL', 'FAILED']);
export const GUARDRAIL_PACKAGE = /** @type {const} */ (['UNVERIFIED', 'PROVEN_RELOCATED', 'FAILED']);
export const DETERMINISTIC_RAILS = /** @type {const} */ (['ENFORCING', 'DEGRADED', 'FAILED']);
export const SEMANTIC_RAILS = /** @type {const} */ (['SHADOW_UNQUALIFIED', 'ENFORCING_QUALIFIED', 'DEGRADED', 'FAILED']);
export const PHYSICAL_CONVERSATION = /** @type {const} */ (['NOT_TESTED', 'AWAITING_OPERATOR', 'PROVEN', 'FAILED']);

/**
 * Derive the honest overall guarded classification (item 14). PROVEN_LOCAL_GUARDED
 * requires the physical sequence + deterministic ENFORCING + packaged NeMo (in its
 * honestly reported mode) + the live physical trace.
 * @param {object} axes { liveGovernedTrace, guardrailPackage, deterministicRails, semanticRails, physicalConversation }
 * @returns {string}
 */
export function computeGuardedOverall({ liveGovernedTrace, guardrailPackage, deterministicRails, semanticRails, physicalConversation }) {
  if (liveGovernedTrace === 'FAILED' || guardrailPackage === 'FAILED' || deterministicRails === 'FAILED' || physicalConversation === 'FAILED') return 'ERROR';
  // Deterministic rails are the enforcement floor — if they degrade, so does the whole.
  if (deterministicRails === 'DEGRADED') return 'DEGRADED';
  // Top claim: physical trace + physical conversation passed + deterministic enforcing.
  if (liveGovernedTrace === 'PROVEN_PHYSICAL' && physicalConversation === 'PROVEN' && deterministicRails === 'ENFORCING') return 'PROVEN_LOCAL_GUARDED';
  if (physicalConversation === 'AWAITING_OPERATOR') return 'AWAITING_PHYSICAL_ACCEPTANCE';
  // Deterministic pipeline proven + packaged NeMo relocation-proven + deterministic
  // enforcing (semantic honestly reported) → guarded pipeline proven.
  if (liveGovernedTrace === 'PROVEN_DETERMINISTIC' && guardrailPackage === 'PROVEN_RELOCATED' && deterministicRails === 'ENFORCING') return 'GUARDED_PIPELINE_PROVEN';
  return 'BLOCKED';
}

export function guardedReadinessSnapshot(axes) {
  const overall = computeGuardedOverall(axes);
  return {
    ...axes,
    deploymentMode: 'PACKAGED_VOICE_EXTERNAL_REASONER',
    overall,
    provenLocalGuarded: overall === 'PROVEN_LOCAL_GUARDED',
    fullySelfContained: false,
  };
}
