// W6 — Family Protection Extension: module surface + tool manifest.
// Manifest-ready only (estate posture): no live Kingmaker brain registers
// tools from this package on this VM; registration is the release wiring
// pass. Every entry names its module so the wiring pass asserts agreement
// between manifest and code, as in W1–W5.
export * from './family-registry.mjs';
export * from './enrollment.mjs';
export * from './apply-package.mjs';
export * from './revocation.mjs';

export const TOOLS = [
  { name: 'family_registry_init', module: 'family-registry.mjs', note: 'one signer pin per installation; second signer refused' },
  { name: 'family_validate_enrollment', module: 'enrollment.mjs', note: 'public identity only; private-shaped fields refused by name' },
  { name: 'family_admit', module: 'enrollment.mjs', note: 'halts AWAITING-OWNER-SIGNATURE without an injected signer (owner tap)' },
  { name: 'family_apply_package', module: 'apply-package.mjs', note: 'halts AWAITING-ARMOR-SEAL without an injected armor sealer (armor lane + owner tap)' },
  { name: 'family_record_receipt', module: 'apply-package.mjs', note: 'coverage only for the issued package at the current epoch' },
  { name: 'family_revoke', module: 'revocation.mjs', note: 'revokes + advances the family epoch; list publishing halts at signing' },
  { name: 'family_status', module: 'apply-package.mjs', note: 'per-device coverage + the gap list (active but behind epoch)' },
];
