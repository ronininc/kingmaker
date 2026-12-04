// Owner-copy binding — decides whether THIS installation is the owner's own
// copy. The update-push capability exists ONLY in the owner's copy; in every
// other installation the code path is inert and refuses with a named reason.
//
// Owner order (Robbie, 2026-10-31): Kingmaker is "ready to be downloaded
// once and for all with the ability to push gated approved updates to his
// own github — but only my copy."
//
// The binding point is the installation's owner identity as the tree already
// defines it: the W6 family registry (w6-family-armor/src/family-registry.mjs)
// pins ONE signer fingerprint per installation — the origin's signer, a
// second signer refused in code. An installation knows its owner by that pin.
//
// An installation becomes the OWNER'S COPY when the owner-grant import (an
// owner act at install, part of the W6 gate) records the binding: a record
// naming the SAME installation id and the SAME pinned signer fingerprint.
// This mirrors the estate's file-record trust model (W5's owner release
// records, W4's intent-approval records): the record is the owner's act,
// dropped at the owner's tap; code consumes it, never mints it.
//
// This module is READ-ONLY on both records. It never writes the binding and
// never touches the registry. No key material is involved: fingerprints and
// installation ids are public identity, exactly as in the W6 registry.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRegistry, isFingerprint } from '../../w6-family-armor/src/family-registry.mjs';

export const OWNER_COPY_FORMAT = 'ronin.owner-copy/1';
export const OWNER_COPY_FILE = 'owner-copy.json';
export const OWNER_COPY_BOUND_VIA = 'owner-grant-import';

export function loadOwnerCopyBinding(stateDir) {
  const path = join(stateDir, OWNER_COPY_FILE);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { malformed: true };
  }
}

// checkOwnerCopy(stateDir) ->
//   { enabled: true, installationId, signerFingerprint }
//   { enabled: false, code } where code is one of:
//     NO-INSTALLATION-SIGNER        no W6 family registry: the install has
//                                   no pinned signer, hence no owner identity
//     OWNER-COPY-NOT-BOUND          registry exists, no binding record: this
//                                   copy was never bound by owner-grant import
//     OWNER-COPY-RECORD-INVALID     binding record malformed or off-format
//     OWNER-COPY-INSTALLATION-MISMATCH  binding names a different installation
//     OWNER-COPY-SIGNER-MISMATCH    binding names a different signer than the
//                                   installation's pin (another owner's copy,
//                                   or a copy whose origin signer differs)
export function checkOwnerCopy(stateDir) {
  const registry = loadRegistry(stateDir);
  if (!registry || !isFingerprint(registry.signerFingerprint)) {
    return { enabled: false, code: 'NO-INSTALLATION-SIGNER' };
  }
  const binding = loadOwnerCopyBinding(stateDir);
  if (!binding) return { enabled: false, code: 'OWNER-COPY-NOT-BOUND' };
  if (
    binding.malformed ||
    binding.format !== OWNER_COPY_FORMAT ||
    binding.boundVia !== OWNER_COPY_BOUND_VIA ||
    typeof binding.installationId !== 'string' ||
    !isFingerprint(binding.signerFingerprint)
  ) {
    return { enabled: false, code: 'OWNER-COPY-RECORD-INVALID' };
  }
  if (binding.installationId !== registry.installationId) {
    return { enabled: false, code: 'OWNER-COPY-INSTALLATION-MISMATCH' };
  }
  if (binding.signerFingerprint !== registry.signerFingerprint) {
    return { enabled: false, code: 'OWNER-COPY-SIGNER-MISMATCH' };
  }
  return {
    enabled: true,
    installationId: registry.installationId,
    signerFingerprint: registry.signerFingerprint,
  };
}
