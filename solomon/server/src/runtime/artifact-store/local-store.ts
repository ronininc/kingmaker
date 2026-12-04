// Local content-addressed immutable object store with signed manifests and tenant boundaries.
//
// Layout (all under an operator-chosen root on the operator's own disk):
//   <root>/tenants/<tenantId>/objects/<hash[0..2]>/<hash>      stored bytes (ciphertext when sensitive)
//   <root>/tenants/<tenantId>/manifests/<hash>.json            SignedManifest
//   <root>/quarantine/<tenantId>/<hash>.<ts>                   objects that failed verification on read
//
// Tenant boundary: every lookup is scoped by tenant path AND the signed manifest must name the same
// tenant AND (for sensitive objects) the tenant is bound into the GCM AAD. Knowing a hash from another
// tenant gets you OBJECT_NOT_FOUND, never bytes.
//
// Objects are immutable: a put of an existing hash is idempotent and never rewrites the bytes.
// Every read re-hashes the stored bytes; a mismatch quarantines the file and throws OBJECT_TAMPERED.
// Streaming variants (putFile / getToFile) keep peak memory flat so multi-GB weights fit an 8GB Mac.

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { assertHash, assertTenant, atomicWriteFile, fail, sha256File, sha256Hex, tempPathBeside } from './core.js';
import type { ArtifactKeyProvider } from './keys.js';
import {
  MANIFEST_SCHEMA,
  dataCipher,
  dataDecipher,
  envelopeDecrypt,
  envelopeEncrypt,
  signManifest,
  unwrapDek,
  verifyManifest,
  wrapDek,
  type ArtifactKind,
  type ArtifactManifest,
  type SignedManifest,
} from './manifest.js';

export interface PutOptions {
  name: string;
  kind?: ArtifactKind;
  mediaType?: string;
  /** Sensitive artifacts are envelope-encrypted at rest and before any replication. */
  sensitive?: boolean;
}

function hashingTap(hasher: ReturnType<typeof createHash>, counter: { bytes: number }): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hasher.update(chunk);
      counter.bytes += chunk.length;
      cb(null, chunk);
    },
  });
}

/** What a rewrap does NOT reach (returned with every rewrap report and in the drop refusal). */
export const REPLICA_NOTICE = 'Replicas pushed before the rewrap (S3/Garage, sync folders) still carry manifests wrapped by the retained KEK; they stay decryptable only while that KEK is kept. Re-push their manifests (refreshReplicaManifests / refreshSyncFolderManifests: the ciphertext is unchanged) before dropping it.';

export class LocalArtifactStore {
  readonly backend = 'local-disk' as const;
  constructor(readonly root: string, readonly keys: ArtifactKeyProvider) {
    mkdirSync(root, { recursive: true });
  }

  private tenantDir(tenantId: string): string {
    return join(this.root, 'tenants', assertTenant(tenantId));
  }
  objectPath(tenantId: string, hash: string): string {
    assertHash(hash);
    return join(this.tenantDir(tenantId), 'objects', hash.slice(0, 2), hash);
  }
  manifestPath(tenantId: string, hash: string): string {
    assertHash(hash);
    return join(this.tenantDir(tenantId), 'manifests', `${hash}.json`);
  }

  has(tenantId: string, hash: string): boolean {
    return existsSync(this.objectPath(tenantId, hash)) && existsSync(this.manifestPath(tenantId, hash));
  }

  list(tenantId: string): string[] {
    const dir = join(this.tenantDir(tenantId), 'manifests');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((h) => /^[a-f0-9]{64}$/.test(h)).sort();
  }

  private baseManifest(tenantId: string, opts: PutOptions, plaintextHash: string, plaintextSize: number) {
    return {
      schema: MANIFEST_SCHEMA,
      tenantId,
      plaintextHash,
      plaintextSizeBytes: plaintextSize,
      kind: opts.kind ?? 'generated-artifact',
      name: String(opts.name ?? '').slice(0, 256),
      mediaType: opts.mediaType ?? 'application/octet-stream',
      sensitive: opts.sensitive === true,
      createdAt: new Date().toISOString(),
    } as const;
  }

  private commit(tenantId: string, stored: { hash: string; size: number; tmp?: string; bytes?: Buffer }, manifest: Omit<ArtifactManifest, 'signerKeyId'>): SignedManifest {
    const objectPath = this.objectPath(tenantId, stored.hash);
    const manifestPath = this.manifestPath(tenantId, stored.hash);
    if (existsSync(objectPath) && existsSync(manifestPath)) {
      if (stored.tmp) rmSync(stored.tmp, { force: true });
      return this.getManifest(tenantId, stored.hash); // immutable: first writer wins
    }
    mkdirSync(join(objectPath, '..'), { recursive: true });
    if (stored.tmp) renameSync(stored.tmp, objectPath);
    else atomicWriteFile(objectPath, stored.bytes!, 0o600);
    const signed = signManifest(manifest, this.keys);
    atomicWriteFile(manifestPath, JSON.stringify(signed, null, 2), 0o600);
    return signed;
  }

  /** Store bytes. Returns the signed manifest; manifest.objectHash is the content address. */
  put(tenantId: string, data: Buffer, opts: PutOptions): SignedManifest {
    assertTenant(tenantId);
    const plaintextHash = sha256Hex(data);
    const base = this.baseManifest(tenantId, opts, plaintextHash, data.length);
    if (base.sensitive) {
      const { ciphertext, encryption } = envelopeEncrypt(data, tenantId, plaintextHash, this.keys);
      const objectHash = sha256Hex(ciphertext);
      return this.commit(tenantId, { hash: objectHash, size: ciphertext.length, bytes: ciphertext }, { ...base, objectHash, sizeBytes: ciphertext.length, encryption });
    }
    return this.commit(tenantId, { hash: plaintextHash, size: data.length, bytes: data }, { ...base, objectHash: plaintextHash, sizeBytes: data.length, encryption: null });
  }

  /** Streaming put for large files (model weights). Peak memory stays at one chunk. */
  async putFile(tenantId: string, sourcePath: string, opts: PutOptions): Promise<SignedManifest> {
    assertTenant(tenantId);
    const staging = join(this.root, 'staging');
    mkdirSync(staging, { recursive: true });
    const tmp = tempPathBeside(join(staging, 'x'));
    const sensitive = opts.sensitive === true;
    try {
      if (!sensitive) {
        const hasher = createHash('sha256');
        const counter = { bytes: 0 };
        await pipeline(createReadStream(sourcePath, { highWaterMark: 1 << 20 }), hashingTap(hasher, counter), createWriteStream(tmp, { mode: 0o600 }));
        const hash = hasher.digest('hex');
        const base = this.baseManifest(tenantId, opts, hash, counter.bytes);
        return this.commit(tenantId, { hash, size: counter.bytes, tmp }, { ...base, objectHash: hash, sizeBytes: counter.bytes, encryption: null });
      }
      const plain = await sha256File(sourcePath);
      const dek = randomBytes(32);
      const iv = randomBytes(12);
      const cipher = dataCipher(tenantId, plain.hash, dek, iv);
      const hasher = createHash('sha256');
      const counter = { bytes: 0 };
      await pipeline(createReadStream(sourcePath, { highWaterMark: 1 << 20 }), cipher, hashingTap(hasher, counter), createWriteStream(tmp, { mode: 0o600 }));
      const encryption = { algorithm: 'AES-256-GCM' as const, iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64'), dek: wrapDek(dek, tenantId, plain.hash, this.keys) };
      dek.fill(0);
      const objectHash = hasher.digest('hex');
      const base = this.baseManifest(tenantId, opts, plain.hash, plain.sizeBytes);
      return this.commit(tenantId, { hash: objectHash, size: counter.bytes, tmp }, { ...base, objectHash, sizeBytes: counter.bytes, encryption });
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  /** Verified manifest for (tenant, hash). Signature, tenant and address must all agree. */
  getManifest(tenantId: string, hash: string): SignedManifest {
    const path = this.manifestPath(tenantId, hash);
    if (!existsSync(path) || !existsSync(this.objectPath(tenantId, hash))) fail('OBJECT_NOT_FOUND', `no object ${hash.slice(0, 12)}… for tenant ${tenantId}`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return fail('MANIFEST_INVALID', 'manifest is not JSON');
    }
    const signed = verifyManifest(raw, this.keys);
    if (signed.manifest.tenantId !== tenantId) fail('TENANT_BOUNDARY', 'manifest belongs to a different tenant');
    if (signed.manifest.objectHash !== hash) fail('MANIFEST_ADDRESS_MISMATCH', 'manifest does not describe the requested object');
    return signed;
  }

  private quarantine(tenantId: string, hash: string): void {
    const dir = join(this.root, 'quarantine', tenantId);
    mkdirSync(dir, { recursive: true });
    try {
      renameSync(this.objectPath(tenantId, hash), join(dir, `${hash}.${Date.now()}`));
      rmSync(this.manifestPath(tenantId, hash), { force: true });
    } catch {
      // best effort; the read still fails closed below
    }
  }

  /** Raw stored bytes (ciphertext for sensitive objects) + verified manifest. Used for replication. */
  getStored(tenantId: string, hash: string): { bytes: Buffer; signed: SignedManifest } {
    const signed = this.getManifest(tenantId, hash);
    const bytes = readFileSync(this.objectPath(tenantId, hash));
    if (sha256Hex(bytes) !== hash || bytes.length !== signed.manifest.sizeBytes) {
      this.quarantine(tenantId, hash);
      fail('OBJECT_TAMPERED', `stored bytes for ${hash.slice(0, 12)}… do not match their content address`);
    }
    return { bytes, signed };
  }

  /** Verified plaintext. Decrypts sensitive objects with the sealed KEK. */
  get(tenantId: string, hash: string): { bytes: Buffer; manifest: ArtifactManifest } {
    const { bytes, signed } = this.getStored(tenantId, hash);
    if (!signed.manifest.encryption) return { bytes, manifest: signed.manifest };
    return { bytes: envelopeDecrypt(bytes, signed.manifest, this.keys), manifest: signed.manifest };
  }

  /** Streaming verified read to a destination file; the destination only appears if every check passed. */
  async getToFile(tenantId: string, hash: string, destPath: string): Promise<ArtifactManifest> {
    const signed = this.getManifest(tenantId, hash);
    const manifest = signed.manifest;
    mkdirSync(join(destPath, '..'), { recursive: true });
    const tmp = tempPathBeside(destPath);
    const storedHasher = createHash('sha256');
    const storedCount = { bytes: 0 };
    const plainHasher = createHash('sha256');
    const plainCount = { bytes: 0 };
    let dek: Buffer | null = null;
    try {
      const stages: NodeJS.ReadWriteStream[] = [hashingTap(storedHasher, storedCount)];
      if (manifest.encryption) {
        dek = unwrapDek(manifest, this.keys);
        stages.push(dataDecipher(manifest, dek));
      }
      stages.push(hashingTap(plainHasher, plainCount));
      let pipelineError: unknown = null;
      try {
        await pipeline([createReadStream(this.objectPath(tenantId, hash), { highWaterMark: 1 << 20 }), ...stages, createWriteStream(tmp, { mode: 0o600 })]);
      } catch (error) {
        pipelineError = error;
      }
      const storedHash = storedHasher.digest('hex');
      if (storedHash !== hash || storedCount.bytes !== manifest.sizeBytes) {
        this.quarantine(tenantId, hash);
        fail('OBJECT_TAMPERED', `stored bytes for ${hash.slice(0, 12)}… do not match their content address`);
      }
      if (pipelineError) {
        if (manifest.encryption) fail('CIPHERTEXT_AUTH_FAILED', 'ciphertext failed GCM authentication');
        throw pipelineError;
      }
      if (plainHasher.digest('hex') !== manifest.plaintextHash) fail('PLAINTEXT_HASH_MISMATCH', 'decrypted bytes do not match signed plaintext hash');
      renameSync(tmp, destPath);
      return manifest;
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    } finally {
      dek?.fill(0);
    }
  }

  /**
   * Accept an object + manifest that arrived from a replica (S3 / sync folder). Nothing is written
   * unless: signature verifies under a trusted signer, manifest names this tenant, bytes hash to the
   * signed address, and (plaintext) address == plaintext hash or (encrypted, KEK held) ciphertext
   * authenticates and decrypts to the signed plaintext hash.
   */
  importVerified(tenantId: string, bytes: Buffer, rawManifest: unknown): SignedManifest {
    assertTenant(tenantId);
    const signed = verifyManifest(rawManifest, this.keys);
    const m = signed.manifest;
    if (m.tenantId !== tenantId) fail('TENANT_BOUNDARY', 'replicated manifest belongs to a different tenant');
    assertHash(m.objectHash, 'manifest objectHash');
    if (sha256Hex(bytes) !== m.objectHash || bytes.length !== m.sizeBytes) fail('OBJECT_TAMPERED', 'replicated bytes do not match the signed content address');
    if (!m.encryption && m.plaintextHash !== m.objectHash) fail('MANIFEST_INVALID', 'plaintext object whose address is not its plaintext hash');
    if (m.encryption && this.keys.kekById(m.encryption.dek.kekId)) envelopeDecrypt(bytes, m, this.keys);
    const objectPath = this.objectPath(tenantId, m.objectHash);
    const manifestPath = this.manifestPath(tenantId, m.objectHash);
    if (!existsSync(objectPath)) atomicWriteFile(objectPath, bytes, 0o600);
    if (!existsSync(manifestPath)) atomicWriteFile(manifestPath, JSON.stringify(signed, null, 2), 0o600);
    return signed;
  }

  /** Every tenant that has a directory in this store. */
  tenants(): string[] {
    const dir = join(this.root, 'tenants');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((t) => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(t)).sort();
  }

  /** Encrypted manifests (per tenant) whose DEK is wrapped by `kekId`. Unverifiable manifests are counted
   *  as references too (fail-safe: a KEK is never dropped while something unreadable might need it). */
  kekReferences(kekId: string): Array<{ tenantId: string; hash: string }> {
    const refs: Array<{ tenantId: string; hash: string }> = [];
    for (const tenantId of this.tenants()) {
      for (const hash of this.list(tenantId)) {
        try {
          if (this.getManifest(tenantId, hash).manifest.encryption?.dek.kekId === kekId) refs.push({ tenantId, hash });
        } catch {
          refs.push({ tenantId, hash });
        }
      }
    }
    return refs;
  }

  /**
   * The REWRAP command after a KEK rotation: every encrypted manifest whose DEK is wrapped by a retained
   * (non-active) KEK gets its DEK unwrapped with that KEK and re-wrapped under the active one, then the
   * manifest is re-signed and atomically replaced. The stored ciphertext, its address and its data tag are
   * untouched (only the key wrapping changes). This rewrites THIS store's manifests only: a replica pushed
   * earlier (S3/Garage, a sync folder) still holds the old manifest, which stays decryptable only while the
   * retained KEK is kept — refresh it with refreshReplicaManifests / refreshSyncFolderManifests (the ciphertext
   * is unchanged, so only the manifest is re-pushed) before dropping that KEK. Idempotent; one failure never
   * stops the rest (reported per object).
   */
  rewrapKeks(opts: { tenantIds?: string[] } = {}): { activeKekId: string; rewrapped: Array<{ tenantId: string; hash: string; fromKekId: string }>; alreadyCurrent: number; failed: Array<{ tenantId: string; hash: string; code: string }>; replicaNotice: string } {
    const active = this.keys.kek();
    const report = { activeKekId: active.kekId, rewrapped: [] as Array<{ tenantId: string; hash: string; fromKekId: string }>, alreadyCurrent: 0, failed: [] as Array<{ tenantId: string; hash: string; code: string }>, replicaNotice: REPLICA_NOTICE };
    for (const tenantId of opts.tenantIds ?? this.tenants()) {
      for (const hash of this.list(tenantId)) {
        let dek: Buffer | null = null;
        try {
          const signed = this.getManifest(tenantId, hash);
          const enc = signed.manifest.encryption;
          if (!enc) continue;
          if (enc.dek.kekId === active.kekId) { report.alreadyCurrent += 1; continue; }
          dek = unwrapDek(signed.manifest, this.keys);
          const { signerKeyId: _signer, ...unsigned } = signed.manifest;
          const next = signManifest({ ...unsigned, encryption: { ...enc, dek: wrapDek(dek, tenantId, signed.manifest.plaintextHash, this.keys) } }, this.keys);
          atomicWriteFile(this.manifestPath(tenantId, hash), JSON.stringify(next, null, 2), 0o600);
          report.rewrapped.push({ tenantId, hash, fromKekId: enc.dek.kekId });
        } catch (error) {
          report.failed.push({ tenantId, hash, code: (error as { code?: string }).code ?? 'REWRAP_FAILED' });
        } finally {
          dek?.fill(0);
        }
      }
    }
    return report;
  }

  /**
   * Drop a retained KEK only when no manifest in THIS store still references it AND the caller explicitly
   * acknowledges replicas. The reference check sees this store's local manifests only; it cannot see a
   * replica pushed before the rewrap (S3/Garage, a sync folder), whose manifest still wraps its DEK with this
   * KEK and becomes undecryptable the moment the KEK is gone. So the drop requires `acknowledgeReplicas: true`
   * — the operator's statement that every replica was refreshed (refreshReplicaManifests /
   * refreshSyncFolderManifests) or is expendable.
   */
  dropRetiredKekIfUnreferenced(kekId: string, opts: { acknowledgeReplicas?: boolean } = {}) {
    const refs = this.kekReferences(kekId);
    if (refs.length) fail('KEK_STILL_REFERENCED', `${refs.length} manifest(s) still wrap their DEK with ${kekId}; run rewrapKeks first`);
    if (opts.acknowledgeReplicas !== true) fail('KEK_DROP_REPLICAS_UNACKNOWLEDGED', `no local manifest references ${kekId}, but this check cannot see replicas. ${REPLICA_NOTICE} Pass acknowledgeReplicas once every replica is refreshed or expendable.`);
    return this.keys.dropRetiredKek(kekId);
  }

  usageBytes(tenantId: string): number {
    return this.list(tenantId).reduce((sum, h) => {
      try { return sum + statSync(this.objectPath(tenantId, h)).size; } catch { return sum; }
    }, 0);
  }
}
