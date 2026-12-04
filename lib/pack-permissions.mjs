// lib/pack-permissions.mjs — THE PERMISSION MODEL of the one track (owner's corrected pack
// spec, 2026-11-05): a battery pack works like the Brain Library — same mount, same stream
// mechanics — but with FEWER permissions, because the library also streams weights, knowledge,
// and methods, and a pack streams none of that. It docks an external platform's login, and
// nothing more.
//
// Both mounts are expressed in ONE capability vocabulary so the subset claim is arithmetic,
// not adjectives. This module is the single source of both sets; the proof is computed here
// (permissionDiff) and asserted in test/pack-dock.test.mjs.

/** The capability vocabulary of the one track. Every mount's permissions are drawn from here. */
export const PERMISSION_UNIVERSE = Object.freeze({
  'mount': 'appear on the router\'s one candidate table',
  'inference': 'produce completions for the router',
  'egress': 'open network connections in service of the mount',
  'credential-custody': 'hold and draw a sealed credential in the installation vault',
  'weights-stream': 'stream/download model weights through the launcher link',
  'weights-execute': 'execute weights on the local runtime',
  'knowledge-read': 'read the library\'s knowledge — catalog and references',
  'methods-read': 'read method files from the library',
  'corpus-write': 'write synthesized sets and methods back into the local corpus',
});

/**
 * The Brain Library mount's permissions — all nine. It mounts and infers (through its local
 * brains); it egresses to the library repo; it draws the sealed launcher-link key from the
 * vault to pull (spec §8); and it alone can stream weights, execute them locally, serve the
 * library's knowledge and methods, and take the hunter's corpus write-backs.
 */
export const LIBRARY_PERMISSIONS = Object.freeze(Object.keys(PERMISSION_UNIVERSE));

/**
 * A battery pack's permissions — four. Mount, inference, egress to its one provider host,
 * and custody of its own sealed login. No weights (nothing streams), no knowledge, no
 * methods, no corpus: the pack is a docked login and nothing more.
 */
export const PACK_PERMISSIONS = Object.freeze(['mount', 'inference', 'egress', 'credential-custody']);

/** One pack's permission set, with the bindings that make the generic atoms concrete for it. */
export function packPermissionSet(descriptor) {
  return Object.freeze({
    permissions: PACK_PERMISSIONS,
    bindings: Object.freeze({
      egressHosts: Object.freeze([...descriptor.egressHosts]),
      credentialSlots: Object.freeze([`pack:${descriptor.id}:api-key`, `pack:${descriptor.id}:oauth`]),
    }),
  });
}

/**
 * The subset proof, computed: { shared, packOnly, libraryOnly, strictSubset }.
 * strictSubset is true only when the pack set is contained in the library set AND smaller.
 */
export function permissionDiff() {
  const lib = new Set(LIBRARY_PERMISSIONS);
  const pack = new Set(PACK_PERMISSIONS);
  const shared = PACK_PERMISSIONS.filter((p) => lib.has(p));
  const packOnly = PACK_PERMISSIONS.filter((p) => !lib.has(p));
  const libraryOnly = LIBRARY_PERMISSIONS.filter((p) => !pack.has(p));
  return Object.freeze({
    shared: Object.freeze(shared),
    packOnly: Object.freeze(packOnly),
    libraryOnly: Object.freeze(libraryOnly),
    strictSubset: packOnly.length === 0 && libraryOnly.length > 0,
  });
}
