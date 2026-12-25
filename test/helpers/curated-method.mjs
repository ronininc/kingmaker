// A method as the curated library has to offer it since 2026-11-29: its index entry carries a declaration, or it is not
// offered (lib/skill-library-declaration.mjs), and its exact bytes were reviewed, or it is not taken
// (lib/skill-instruction-auditor.mjs, which knows the real methods only; a sample one needs a review of its own).
import { createHash } from 'node:crypto';

export function curatedEntry(id, title, domain, bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    id, title, domain, file: `${id}.method.md`, size: bytes.length, sha256, quality: { tier: 'vetted', score: 90, basis: 'curated fixture' },
    declaration: {
      schema: 'ronin.skill-declaration/1', id, version: '1.0', sha256, sourceRepo: 'ronininc/kingmaker', sourceCommit: 'a'.repeat(40), license: 'MIT', requests: { en: [title] },
      requires: { weightsClass: 'local-reasoning', softwareLevel: 'kingmaker-method-conductor-1', dependencies: [] }, permissions: { read: ['request/input'], write: ['answer/output'], touch: [] },
    },
  };
}
/** A review of exactly these entries, for createLocalBrain's auditLibraryInstructions. */
export const reviewOf = (...entries) => ({ sha256 }) => ({ auditor: 'fixture', sha256, approved: entries.some((e) => e.sha256 === sha256), reason: 'sample review' });
