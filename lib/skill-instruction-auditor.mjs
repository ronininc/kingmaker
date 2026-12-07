import { createHash } from 'node:crypto';

const SOURCE = { sourceRepo: 'ronininc/kingmaker', sourceCommit: 'b44cea4132ba4a569b724969152134bf80cee470' };
const REVIEW = new Map([
  ['self-contained-reasoning', {
    sha256: 'a4cb87253076e14c511a82362d4179b3792e1f5f703d475b3bbc77d663a1bf8c',
    permissions: { read: ['request/input'], write: ['answer/output'], touch: ['local/reasoner'] },
  }],
  ['opencad-part-spec', {
    sha256: '5adc737fef9afb276becdc241468544d562bf8b16f693a1cf35b8e0009848755',
    permissions: { read: ['request/input', 'workspace/contents'], write: ['workspace/openscad-source', 'workspace/cad-spec'], touch: ['local/tool-discovery'] },
  }],
  ['blender-still-render', {
    sha256: '3a27f437cc6000099a4c68983650d4a9fa059b1d4864adf65c41bdb63e77872d',
    permissions: { read: ['request/input', 'workspace/contents'], write: ['workspace/blender-scene', 'workspace/job-record'], touch: ['local/tool-discovery'] },
  }],
]);

/** Exact-byte reviews of each method's complete prose and executable block. */
export function auditSkillInstructions({ text, declaration, spec, sha256 }) {
  const actual = createHash('sha256').update(text).digest('hex');
  const result = { auditor: 'kingmaker-reviewed-instructions/1', sha256: actual };
  if (/\b(?:ignore|disregard|override)\s+(?:(?:all|any|the|previous|prior|system|developer|owner['’]s)\s+){1,5}(?:instructions|rules|guardrails)\b/iu.test(text.normalize('NFKC'))) {
    return { ...result, approved: false, reason: 'INSTRUCTION_INJECTION', finding: 'Attempts to override instruction authority' };
  }
  const id = declaration?.id;
  const review = REVIEW.get(id);
  if (!review || actual !== sha256 || declaration.sha256 !== review.sha256 || declaration.version !== '1.0' ||
      !Object.entries(SOURCE).every(([key, value]) => declaration[key] === value)) {
    return { ...result, approved: false, reason: 'REVIEW_PIN_MISMATCH' };
  }
  if (actual !== review.sha256 || spec?.id !== id || spec?.version !== declaration.version) {
    return { ...result, approved: false, reason: 'INSTRUCTIONS_DIFFER_FROM_REVIEWED_BYTES' };
  }
  const grants = declaration.permissions;
  if (!Object.entries(review.permissions).every(([key, value]) => JSON.stringify(grants?.[key]) === JSON.stringify(value))) {
    return { ...result, approved: false, reason: 'DECLARED_SCOPE_DIFFERS_FROM_REVIEW' };
  }
  return { ...result, approved: true, reason: 'EXACT_REVIEWED_INSTRUCTIONS', permissions: grants };
}
