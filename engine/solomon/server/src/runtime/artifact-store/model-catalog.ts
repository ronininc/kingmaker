// Signed model catalog: model name -> the sha256 content hash of its weights, signed (Ed25519) by the
// operator's artifact signing key.
//
// Why: model acquisition used to be "run the acquirer, trust whatever lands". With the catalog, a model is
// acquired through the BoundedWorkerCache (budget + pins + verify) ONLY against a content hash the operator
// signed, so the cache's hash check has a trustworthy expectation to check against.
//
// Invariants (same as manifests):
//   * An entry is honoured only when its signature verifies under a signer the local node already trusts
//     (the provider's own key or a peer added with trustSigner). A key carried by the entry is never used.
//   * A present-but-invalid entry is an ERROR (MODEL_CATALOG_*), never silently "not in the catalog" — a
//     tampered catalog must be loud.
//   * The catalog file is written atomically (0600). Entries are keyed by model name; re-registering a model
//     replaces its entry (new content hash, new signature).

import { sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { assertHash, assertTenant, atomicWriteFile, canonicalJson, fail } from './core.js';
import type { ArtifactKeyProvider } from './keys.js';
import type { LocalArtifactStore } from './local-store.js';
import type { CacheRef } from './worker-cache.js';

export const MODEL_CATALOG_SCHEMA = 'solomon.model-catalog-entry/v1';
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface ModelCatalogEntry {
  schema: typeof MODEL_CATALOG_SCHEMA;
  /** The model id jobs ask for (e.g. "ltx-video-2b-quantized"). */
  model: string;
  /** Tenant whose operator-owned store holds the weights (the cache key's tenant). */
  tenantId: string;
  /** sha256 of the plaintext weight bytes — what the cache verifies before admitting them. */
  contentHash: string;
  sizeBytes: number;
  name: string;
  /** Where the bytes are acquired from (informational; the hash is the contract). */
  source: string;
  createdAt: string;
  signerKeyId: string;
}

export interface SignedModelCatalogEntry {
  entry: ModelCatalogEntry;
  signature: string;
}

export function signModelCatalogEntry(input: { model: string; tenantId: string; contentHash: string; sizeBytes: number; name?: string; source?: string; createdAt?: string }, keys: ArtifactKeyProvider): SignedModelCatalogEntry {
  if (!MODEL_NAME.test(String(input.model ?? ''))) fail('MODEL_CATALOG_INVALID', `model name ${JSON.stringify(input.model)} is not a safe model id`);
  assertTenant(input.tenantId);
  assertHash(input.contentHash);
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) fail('MODEL_CATALOG_INVALID', 'sizeBytes must be a positive integer');
  const signer = keys.signingKey();
  const entry: ModelCatalogEntry = {
    schema: MODEL_CATALOG_SCHEMA,
    model: input.model,
    tenantId: input.tenantId,
    contentHash: input.contentHash,
    sizeBytes: input.sizeBytes,
    name: String(input.name ?? input.model).slice(0, 256),
    source: String(input.source ?? 'operator-artifact-store').slice(0, 256),
    createdAt: input.createdAt ?? new Date().toISOString(),
    signerKeyId: signer.keyId,
  };
  return { entry, signature: sign(null, Buffer.from(canonicalJson(entry), 'utf8'), signer.privateKeyPem).toString('base64') };
}

/** Throws unless the entry is well-formed and signed by a signer this node already trusts. */
export function verifyModelCatalogEntry(signed: unknown, keys: ArtifactKeyProvider): SignedModelCatalogEntry {
  if (!signed || typeof signed !== 'object') fail('MODEL_CATALOG_INVALID', 'catalog entry envelope missing');
  const { entry, signature } = signed as Partial<SignedModelCatalogEntry>;
  if (!entry || typeof entry !== 'object' || entry.schema !== MODEL_CATALOG_SCHEMA) fail('MODEL_CATALOG_INVALID', 'unknown catalog entry schema');
  if (typeof signature !== 'string' || !signature) fail('MODEL_CATALOG_UNSIGNED', 'catalog entry carries no signature');
  const publicKeyPem = keys.trustedSigners().get(String(entry.signerKeyId));
  if (!publicKeyPem) fail('MODEL_CATALOG_UNTRUSTED_SIGNER', `catalog signer ${String(entry.signerKeyId)} is not trusted by this node`);
  let ok = false;
  try { ok = verify(null, Buffer.from(canonicalJson(entry), 'utf8'), publicKeyPem, Buffer.from(signature, 'base64')); } catch { ok = false; }
  if (!ok) fail('MODEL_CATALOG_SIGNATURE_INVALID', `catalog entry for ${String(entry.model)} does not verify`);
  if (!MODEL_NAME.test(String(entry.model))) fail('MODEL_CATALOG_INVALID', 'catalog entry model id is unsafe');
  assertTenant(entry.tenantId);
  assertHash(entry.contentHash);
  if (!Number.isInteger(entry.sizeBytes) || entry.sizeBytes <= 0) fail('MODEL_CATALOG_INVALID', 'catalog entry sizeBytes invalid');
  return { entry: entry as ModelCatalogEntry, signature };
}

/** The cache ref a verified entry authorizes. */
export function cacheRefForEntry(signed: SignedModelCatalogEntry): CacheRef {
  const { entry } = signed;
  return { tenantId: entry.tenantId, contentHash: entry.contentHash, name: entry.model, sizeBytes: entry.sizeBytes };
}

export class ModelCatalog {
  constructor(readonly path: string, readonly keys: ArtifactKeyProvider) {}

  private readRaw(): unknown[] {
    if (!existsSync(this.path)) return [];
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.path, 'utf8')); } catch { return fail('MODEL_CATALOG_INVALID', 'catalog file is not JSON'); }
    const entries = (raw as { entries?: unknown })?.entries;
    if (!Array.isArray(entries)) fail('MODEL_CATALOG_INVALID', 'catalog file has no entries array');
    return entries;
  }

  /** Every entry with its verification outcome (for the operator surface). */
  list(): Array<{ model: string; verified: boolean; code: string | null; entry: ModelCatalogEntry | null }> {
    return this.readRaw().map((raw) => {
      try { const v = verifyModelCatalogEntry(raw, this.keys); return { model: v.entry.model, verified: true, code: null, entry: v.entry }; }
      catch (error) { return { model: String((raw as { entry?: { model?: unknown } })?.entry?.model ?? '?'), verified: false, code: (error as { code?: string }).code ?? 'MODEL_CATALOG_INVALID', entry: null }; }
    });
  }

  /** The verified entry for `model`; null when the catalog has none. Throws when an entry exists but fails verification. */
  lookup(model: string): SignedModelCatalogEntry | null {
    const raw = this.readRaw().find((candidate) => (candidate as { entry?: { model?: unknown } })?.entry?.model === model);
    return raw ? verifyModelCatalogEntry(raw, this.keys) : null;
  }

  /** Add or replace a (verified) entry. Unverifiable entries are refused. */
  add(signed: SignedModelCatalogEntry): SignedModelCatalogEntry {
    const verified = verifyModelCatalogEntry(signed, this.keys);
    const kept = this.readRaw().filter((candidate) => (candidate as { entry?: { model?: unknown } })?.entry?.model !== verified.entry.model);
    atomicWriteFile(this.path, JSON.stringify({ schema: 'solomon.model-catalog/v1', entries: [...kept, verified] }, null, 2), 0o600);
    return verified;
  }

  /** Register weights already in the operator's store as `model`: signs {model -> plaintext hash}. */
  registerFromStore(store: LocalArtifactStore, input: { model: string; tenantId: string; objectHash: string }): SignedModelCatalogEntry {
    const manifest = store.getManifest(input.tenantId, input.objectHash).manifest;
    return this.add(signModelCatalogEntry({
      model: input.model,
      tenantId: input.tenantId,
      contentHash: manifest.plaintextHash,
      sizeBytes: manifest.plaintextSizeBytes,
      name: manifest.name,
      source: `operator-artifact-store:${manifest.objectHash}`,
    }, this.keys));
  }

  /** Resolver for asDistributedAcquireModel: only verified entries resolve. */
  resolver(): (model: string) => CacheRef | null {
    return (model) => {
      const signed = this.lookup(model);
      return signed ? cacheRefForEntry(signed) : null;
    };
  }
}
