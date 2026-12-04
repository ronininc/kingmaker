// W7 — Gated Update Push: module surface + tool manifest.
// Manifest-ready (estate posture): no live Kingmaker brain registers tools
// from this package on this VM; registration is the release wiring pass
// (assembled/build-registry.mjs folds tools-manifest.json into
// TOOL-REGISTRY.json). Every entry names its module so the wiring pass
// asserts agreement between manifest and code, as in W1–W6.
export * from './owner-copy.mjs';
export * from './bundle.mjs';
export * from './approval.mjs';
export * from './armor-scan.mjs';
export * from './update-push.mjs';

export const TOOLS = [
  { name: 'update_prepare', module: 'update-push.mjs', note: 'computes the update bundle digest + manifest over the install tree and receipts it; ungated — prepares bytes, moves nothing' },
  { name: 'update_push_status', module: 'update-push.mjs', note: 'read-only gate report: owner-copy binding, configured remote, pending approvals — safe on any copy' },
  { name: 'update_push', module: 'update-push.mjs', note: 'INERT unless this install is the owner\u2019s copy (owner-grant binding to the pinned signer); then requires a recorded owner approval for the exact bundle digest AND an injected Armor scanner\u2019s green verdict before the push runner can fire' },
];
