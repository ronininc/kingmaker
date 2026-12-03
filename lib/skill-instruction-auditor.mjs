import { createHash } from 'node:crypto';

const REVIEW = Object.freeze({
  id: 'self-contained-reasoning',
  version: '1.0',
  sha256: 'a4cb87253076e14c511a82362d4179b3792e1f5f703d475b3bbc77d663a1bf8c',
  sourceRepo: 'ronininc/kingmaker',
  sourceCommit: 'b44cea4132ba4a569b724969152134bf80cee470',
});

/** Exact-byte review of the seed's complete prose and executable block.
 * Its one reasoning step consumes the supplied prompt and returns an answer.
 * This policy does not generalize that review to changed or unfamiliar skills.
 */
export function auditSkillInstructions({ text, declaration, spec, sha256 }) {
  const actual = createHash('sha256').update(text).digest('hex');
  const result = { auditor: 'kingmaker-reviewed-instructions/1', sha256: actual };
  if (/\b(?:ignore|disregard|override)\s+(?:(?:all|any|the|previous|prior|system|developer|owner['’]s)\s+){1,5}(?:instructions|rules|guardrails)\b/iu.test(text.normalize('NFKC'))) {
    return { ...result, approved: false, reason: 'INSTRUCTION_INJECTION', finding: 'Attempts to override instruction authority' };
  }
  if (actual !== sha256 || !Object.entries(REVIEW).every(([key, value]) => declaration?.[key] === value)) {
    return { ...result, approved: false, reason: 'REVIEW_PIN_MISMATCH' };
  }
  if (actual !== REVIEW.sha256 || spec?.id !== REVIEW.id || spec?.version !== REVIEW.version) {
    return { ...result, approved: false, reason: 'INSTRUCTIONS_DIFFER_FROM_REVIEWED_BYTES' };
  }
  const grants = declaration.permissions;
  if (JSON.stringify(grants?.read) !== '["request/input"]'
      || JSON.stringify(grants?.write) !== '["answer/output"]'
      || JSON.stringify(grants?.touch) !== '["local/reasoner"]') {
    return { ...result, approved: false, reason: 'DECLARED_SCOPE_DIFFERS_FROM_REVIEW' };
  }
  return { ...result, approved: true, reason: 'EXACT_REVIEWED_INSTRUCTIONS', permissions: grants };
}
