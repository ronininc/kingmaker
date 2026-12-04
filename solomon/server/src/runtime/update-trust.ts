import { readFileSync, writeFileSync } from 'node:fs';
import type { RuntimeUpdateManifest, UpdateTrustMode, UpdateTrustStatus } from '../../../contracts/types.js';
import { getGovernanceKeyRecord, signGovernedPayload, verifyGovernedPayload } from './key-hierarchy.js';
import { resolveRuntimeSurface } from './runtime-surface.js';

/**
 * The update path used to accept any bundle whose payload hash matched the hash written inside its
 * own manifest, which proves only that the manifest is self-consistent — anyone who can drop a
 * directory on disk can also write a matching hash. Origin has to be proven by a signature.
 *
 * ed25519 (key-hierarchy) is used rather than the HMAC signer in update-signer.ts for two reasons:
 *   1. It is asymmetric. A merchant install can hold the publisher's PUBLIC key only, so compromising
 *      an install does not yield the ability to forge a bundle. The update-signer secret is symmetric
 *      and locally generated, so holding it means holding signing authority — it can never establish
 *      publisher origin.
 *   2. update-signer's canonicalJson() uses JSON.stringify's array-replacer form, which applies the
 *      top-level key list at every depth and therefore drops nested keys. The manifest's
 *      `compatibility` bounds would fall outside the signed segment and stay tamperable.
 */
const UPDATE_TRUST_KEY_PATH = 'root_authority/system';

// Domain separation: a signature over an update manifest must not be replayable as a signature over
// any other governed payload signed with the same root authority key.
const SIGNATURE_DOMAIN = 'solomon.runtime-update-manifest.v1';

export interface UpdateSignatureVerdict {
  verified: boolean;
  trust: UpdateTrustStatus;
  reasonPlain: string;
}

function canonicalize(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalize(entryValue)}`).join(',')}}`;
}

function signaturePayload(manifest: RuntimeUpdateManifest): string {
  const { signature: _signature, ...unsigned } = manifest;
  return `${SIGNATURE_DOMAIN}:${canonicalize(unsigned)}`;
}

function hold(reasonPlain: string): UpdateTrustStatus {
  return { mode: 'CONFIG_HOLD', trustKeyId: null, canSignLocally: false, reasonPlain };
}

export function resolveUpdateTrust(): UpdateTrustStatus {
  let key;
  try {
    key = getGovernanceKeyRecord(UPDATE_TRUST_KEY_PATH);
  } catch (error) {
    return hold(`Update trust anchor ${UPDATE_TRUST_KEY_PATH} is unavailable: ${(error as Error).message}`);
  }

  if (key.algorithm !== 'ed25519' || !key.publicKey) {
    return hold(`Update trust anchor ${UPDATE_TRUST_KEY_PATH} is not an ed25519 verification key.`);
  }

  // A verification-only anchor carries no secret material: it was provisioned from the publisher's
  // authority manifest, so a signature it validates really does attest to publisher origin.
  if (key.metadata.verificationOnly === true) {
    return {
      mode: 'RELEASE_ANCHOR',
      trustKeyId: key.id,
      canSignLocally: false,
      reasonPlain: `Publisher release key ${key.id} is provisioned; update signatures are checked against it.`,
    };
  }

  // A merchant install receives updates from the publisher. Its own self-generated root keypair says
  // nothing about where a bundle came from, so treating it as an update anchor would be a trust claim
  // this runtime cannot back. Hold instead of pretending.
  if (resolveRuntimeSurface() === 'merchant') {
    return hold(
      `No publisher release key is provisioned for ${UPDATE_TRUST_KEY_PATH}; this install's self-generated root key cannot attest to update origin.`,
    );
  }

  return {
    mode: 'LOCAL_GOVERNANCE',
    trustKeyId: key.id,
    canSignLocally: true,
    reasonPlain: `No publisher release key is provisioned; update signatures are checked against this install's own root authority key ${key.id}, which attests to local signing only — not to publisher origin.`,
  };
}

export function verifyManifestSignature(manifest: RuntimeUpdateManifest): UpdateSignatureVerdict {
  const trust = resolveUpdateTrust();
  if (trust.mode === 'CONFIG_HOLD') {
    return {
      verified: false,
      trust,
      reasonPlain: `CONFIG_HOLD: ${trust.reasonPlain} No bundle can be verified, so none is accepted.`,
    };
  }

  const signature = manifest.signature;
  if (!signature?.value) {
    return {
      verified: false,
      trust,
      reasonPlain: 'FAIL_CLOSED: Runtime update manifest carries no signature. Unsigned bundles are refused.',
    };
  }
  if (signature.algorithm !== 'ed25519') {
    return {
      verified: false,
      trust,
      reasonPlain: `FAIL_CLOSED: Runtime update manifest signature algorithm "${signature.algorithm}" is not accepted; ed25519 is required.`,
    };
  }

  // The keyId is deliberately NOT passed through to verifyGovernedPayload. Supplying one makes it
  // resolve that exact row regardless of status, which would let a bundle name a REVOKED key and
  // still verify. Resolving by key path restricts the candidates to ACTIVE and ROTATED keys.
  const verified = verifyGovernedPayload(UPDATE_TRUST_KEY_PATH, signaturePayload(manifest), signature.value);
  if (!verified) {
    return {
      verified: false,
      trust,
      reasonPlain: `FAIL_CLOSED: Runtime update manifest signature (keyId ${signature.keyId}) did not verify against the ${trust.mode} trust anchor.`,
    };
  }

  return {
    verified: true,
    trust,
    reasonPlain: `Signature verified against the ${trust.mode} trust anchor ${trust.trustKeyId}.`,
  };
}

export function signRuntimeUpdateManifest(manifest: RuntimeUpdateManifest): RuntimeUpdateManifest {
  const trust = resolveUpdateTrust();
  if (!trust.canSignLocally) {
    throw new Error(
      `FAIL_CLOSED: This runtime cannot sign update manifests (${trust.mode}): ${trust.reasonPlain}`,
    );
  }
  const { signature: _existing, ...unsigned } = manifest;
  const signed = signGovernedPayload(UPDATE_TRUST_KEY_PATH, signaturePayload(unsigned as RuntimeUpdateManifest));
  return {
    ...unsigned,
    signature: {
      algorithm: 'ed25519',
      keyId: signed.keyId,
      value: signed.signature,
    },
  };
}

export function signRuntimeUpdateManifestFile(manifestPath: string): RuntimeUpdateManifest {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RuntimeUpdateManifest;
  const signed = signRuntimeUpdateManifest(manifest);
  writeFileSync(manifestPath, JSON.stringify(signed, null, 2), 'utf8');
  return signed;
}

export type { UpdateTrustMode, UpdateTrustStatus };
