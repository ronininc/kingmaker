// Key custody for the artifact store.
//
// Two providers, one contract:
//   * sealedStorageKeyProvider() — the default. Keeps the Ed25519 manifest-signing key and the AES-256
//     KEK inside Solomon's existing sealed storage (storage/sealed-storage.ts: AES-256-GCM sealed rows
//     under the durable runtime seal key), scope `artifact-store`. Nothing new on disk.
//   * localKeyfileKeyProvider(dir) — for a bare worker with no governance DB. A clearly-scoped keyfile
//     directory (0700) holding two 0600 files; refuses to load files that group/other can read.
//
// Verification never trusts a public key carried inside a manifest: signers are resolved from the
// provider's own key plus peers the operator explicitly trusts (trustSigner).
//
// KEK rotation: rotateKek() mints a new ACTIVE KEK and moves the previous one onto a RETAINED ring (in the
// same custody: a second sealed row / a second 0600 keyfile). New DEKs are always wrapped by the active KEK;
// kekById() still resolves every retained KEK, so objects wrapped before the rotation keep decrypting.
// LocalArtifactStore.rewrapKeks() then re-wraps each old DEK under the active KEK (the ciphertext is never
// touched — only the manifest's wrapped DEK changes, and the manifest is re-signed). A retained KEK is
// dropped only by an explicit dropRetiredKek() the store refuses while any manifest still references it.

import { createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getSealedSecret, storeSealedSecret } from '../../storage/sealed-storage.js';
import { atomicWriteFile, fail, sha256Hex } from './core.js';

export interface SigningKeyMaterial {
  keyId: string;
  privateKeyPem: string;
  publicKeyPem: string;
}

export interface KekMaterial {
  kekId: string;
  key: Buffer;
}

export interface KekRing {
  active: string;
  /** Previously active KEKs, oldest first. Still able to unwrap; never used to wrap. */
  retained: string[];
}

export interface ArtifactKeyProvider {
  readonly source: 'sealed-storage' | 'local-keyfile' | 'memory';
  signingKey(): SigningKeyMaterial;
  /** The ACTIVE KEK: every new DEK is wrapped by this one. */
  kek(): KekMaterial;
  /** Active or retained KEK by id (unwrap only); null when this node holds no such KEK. */
  kekById(kekId: string): Buffer | null;
  /** Ids only — never key material. */
  kekRing(): KekRing;
  /** Mint a new active KEK; the previous active one is retained for unwrapping. */
  rotateKek(): KekRing;
  /** Forget a RETAINED KEK. Refuses the active one. Callers must first prove nothing references it
   *  (LocalArtifactStore.dropRetiredKekIfUnreferenced). */
  dropRetiredKek(kekId: string): KekRing;
  /** keyId -> public key PEM for every signer whose manifests this node accepts. */
  trustedSigners(): Map<string, string>;
  trustSigner(publicKeyPem: string): string;
}

export const SEALED_SCOPE = 'artifact-store';
const SIGNING_TYPE = 'manifest-signing-ed25519';
const KEK_TYPE = 'kek-aes-256';
const KEK_RETAINED_TYPE = 'kek-aes-256-retained';

export function signerKeyId(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ format: 'der', type: 'spki' });
  return `ed25519:${sha256Hex(der).slice(0, 24)}`;
}

function newSigningKey(): SigningKeyMaterial {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
  return {
    keyId: signerKeyId(publicKeyPem),
    privateKeyPem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKeyPem,
  };
}

function newKek(): { kekId: string; keyHex: string } {
  const key = randomBytes(32);
  return { kekId: `kek:${sha256Hex(key).slice(0, 16)}`, keyHex: key.toString('hex') };
}

function parseKek(raw: { kekId?: unknown; keyHex?: unknown }): KekMaterial {
  const key = Buffer.from(String(raw.keyHex ?? ''), 'hex');
  if (key.length !== 32 || typeof raw.kekId !== 'string') fail('KEK_INVALID', 'stored KEK is malformed');
  return { kekId: raw.kekId, key };
}

function parseSigning(raw: Partial<SigningKeyMaterial>): SigningKeyMaterial {
  if (typeof raw.privateKeyPem !== 'string' || typeof raw.publicKeyPem !== 'string') fail('SIGNING_KEY_INVALID', 'stored signing key is malformed');
  return { keyId: signerKeyId(raw.publicKeyPem), privateKeyPem: raw.privateKeyPem, publicKeyPem: raw.publicKeyPem };
}

interface RetainedKekRecord { kekId: string; keyHex: string; retiredAt: string }

function parseRetained(raw: unknown): RetainedKekRecord[] {
  if (!Array.isArray(raw)) fail('KEK_INVALID', 'retained KEK ring is malformed');
  return raw.map((entry) => {
    const parsed = parseKek(entry as { kekId?: unknown; keyHex?: unknown });
    return { kekId: parsed.kekId, keyHex: parsed.key.toString('hex'), retiredAt: String((entry as { retiredAt?: unknown }).retiredAt ?? '') };
  });
}

abstract class BaseProvider implements ArtifactKeyProvider {
  abstract readonly source: ArtifactKeyProvider['source'];
  private readonly peers = new Map<string, string>();
  abstract signingKey(): SigningKeyMaterial;
  abstract kek(): KekMaterial;
  /** Custody hooks for the retained ring and the active KEK. */
  protected abstract loadRetained(): RetainedKekRecord[];
  protected abstract saveRetained(ring: RetainedKekRecord[]): void;
  protected abstract saveActive(kek: { kekId: string; keyHex: string }): void;
  kekById(kekId: string): Buffer | null {
    const active = this.kek();
    if (active.kekId === kekId) return active.key;
    const retained = this.loadRetained().find((entry) => entry.kekId === kekId);
    return retained ? Buffer.from(retained.keyHex, 'hex') : null;
  }
  kekRing(): KekRing {
    return { active: this.kek().kekId, retained: this.loadRetained().map((entry) => entry.kekId) };
  }
  rotateKek(): KekRing {
    const current = this.kek();
    const ring = this.loadRetained();
    // Retain FIRST, then replace the active KEK: a crash between the two writes leaves the old KEK both
    // active and retained (harmless), never lost.
    if (!ring.some((entry) => entry.kekId === current.kekId)) {
      ring.push({ kekId: current.kekId, keyHex: current.key.toString('hex'), retiredAt: new Date().toISOString() });
      this.saveRetained(ring);
    }
    let next = newKek();
    while (next.kekId === current.kekId || ring.some((entry) => entry.kekId === next.kekId)) next = newKek();
    this.saveActive(next);
    return this.kekRing();
  }
  dropRetiredKek(kekId: string): KekRing {
    if (this.kek().kekId === kekId) fail('KEK_ACTIVE', 'the active KEK cannot be dropped; rotate first');
    const ring = this.loadRetained();
    if (!ring.some((entry) => entry.kekId === kekId)) fail('KEK_UNKNOWN', `no retained KEK ${kekId}`);
    this.saveRetained(ring.filter((entry) => entry.kekId !== kekId));
    return this.kekRing();
  }
  trustedSigners(): Map<string, string> {
    const own = this.signingKey();
    return new Map([...this.peers, [own.keyId, own.publicKeyPem]]);
  }
  trustSigner(publicKeyPem: string): string {
    const keyId = signerKeyId(publicKeyPem);
    this.peers.set(keyId, publicKeyPem);
    return keyId;
  }
}

class SealedStorageProvider extends BaseProvider {
  readonly source = 'sealed-storage' as const;
  private signing: SigningKeyMaterial | null = null;
  private kekMat: KekMaterial | null = null;
  signingKey(): SigningKeyMaterial {
    if (this.signing) return this.signing;
    const existing = getSealedSecret({ scope: SEALED_SCOPE, secretType: SIGNING_TYPE });
    if (existing) {
      this.signing = parseSigning(JSON.parse(existing.clearText));
    } else {
      const created = newSigningKey();
      storeSealedSecret({ scope: SEALED_SCOPE, secretType: SIGNING_TYPE, clearText: JSON.stringify(created), metadata: { keyId: created.keyId, purpose: 'artifact manifest signing' } });
      this.signing = created;
    }
    return this.signing;
  }
  kek(): KekMaterial {
    // Re-read every time (one sealed-row read): a rotation made through ANOTHER provider instance (the
    // operator route, the CLI) is honoured immediately, so no instance ever wraps with a stale KEK.
    const existing = getSealedSecret({ scope: SEALED_SCOPE, secretType: KEK_TYPE });
    if (existing) {
      this.kekMat = parseKek(JSON.parse(existing.clearText));
    } else {
      const created = newKek();
      storeSealedSecret({ scope: SEALED_SCOPE, secretType: KEK_TYPE, clearText: JSON.stringify(created), metadata: { kekId: created.kekId, purpose: 'artifact DEK wrapping' } });
      this.kekMat = parseKek(created);
    }
    return this.kekMat;
  }
  protected loadRetained(): RetainedKekRecord[] {
    const existing = getSealedSecret({ scope: SEALED_SCOPE, secretType: KEK_RETAINED_TYPE });
    return existing ? parseRetained(JSON.parse(existing.clearText)) : [];
  }
  protected saveRetained(ring: RetainedKekRecord[]): void {
    storeSealedSecret({ scope: SEALED_SCOPE, secretType: KEK_RETAINED_TYPE, clearText: JSON.stringify(ring.length ? ring : []), metadata: { kekIds: ring.map((entry) => entry.kekId), purpose: 'retained artifact KEKs (unwrap only)' } });
  }
  protected saveActive(kek: { kekId: string; keyHex: string }): void {
    storeSealedSecret({ scope: SEALED_SCOPE, secretType: KEK_TYPE, clearText: JSON.stringify(kek), metadata: { kekId: kek.kekId, purpose: 'artifact DEK wrapping', rotatedAt: new Date().toISOString() } });
    this.kekMat = parseKek(kek);
  }
}

class LocalKeyfileProvider extends BaseProvider {
  readonly source = 'local-keyfile' as const;
  private signing: SigningKeyMaterial | null = null;
  private kekMat: KekMaterial | null = null;
  constructor(private readonly dir: string) {
    super();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(dir, 0o700);
  }
  private load<T>(file: string, create: () => T): T {
    const path = join(this.dir, file);
    if (existsSync(path)) {
      if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
        fail('KEYFILE_PERMISSIONS', `${path} is readable by group/other; expected 0600`);
      }
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    }
    const value = create();
    atomicWriteFile(path, JSON.stringify(value), 0o600);
    if (process.platform !== 'win32') chmodSync(path, 0o600);
    return value;
  }
  signingKey(): SigningKeyMaterial {
    this.signing ??= parseSigning(this.load('artifact-manifest-signing.ed25519.json', newSigningKey));
    return this.signing;
  }
  kek(): KekMaterial {
    this.kekMat ??= parseKek(this.load('artifact-kek.aes256.json', newKek));
    return this.kekMat;
  }
  protected loadRetained(): RetainedKekRecord[] {
    const path = join(this.dir, RETAINED_KEYFILE);
    if (!existsSync(path)) return [];
    return parseRetained(this.load<unknown>(RETAINED_KEYFILE, () => []));
  }
  protected saveRetained(ring: RetainedKekRecord[]): void {
    atomicWriteFile(join(this.dir, RETAINED_KEYFILE), JSON.stringify(ring), 0o600);
    if (process.platform !== 'win32') chmodSync(join(this.dir, RETAINED_KEYFILE), 0o600);
  }
  protected saveActive(kek: { kekId: string; keyHex: string }): void {
    atomicWriteFile(join(this.dir, 'artifact-kek.aes256.json'), JSON.stringify(kek), 0o600);
    if (process.platform !== 'win32') chmodSync(join(this.dir, 'artifact-kek.aes256.json'), 0o600);
    this.kekMat = parseKek(kek);
  }
}

const RETAINED_KEYFILE = 'artifact-kek-retained.aes256.json';

class MemoryProvider extends BaseProvider {
  readonly source = 'memory' as const;
  private readonly signing = newSigningKey();
  private kekMat = parseKek(newKek());
  private retained: RetainedKekRecord[] = [];
  signingKey(): SigningKeyMaterial { return this.signing; }
  kek(): KekMaterial { return this.kekMat; }
  protected loadRetained(): RetainedKekRecord[] { return this.retained.map((entry) => ({ ...entry })); }
  protected saveRetained(ring: RetainedKekRecord[]): void { this.retained = ring.map((entry) => ({ ...entry })); }
  protected saveActive(kek: { kekId: string; keyHex: string }): void { this.kekMat = parseKek(kek); }
}

/** Default: Solomon's sealed storage (requires the governance DB to be initialised). */
export function sealedStorageKeyProvider(): ArtifactKeyProvider {
  return new SealedStorageProvider();
}

/** Bare-worker fallback: a dedicated 0700 directory with 0600 keyfiles. */
export function localKeyfileKeyProvider(dir: string): ArtifactKeyProvider {
  return new LocalKeyfileProvider(dir);
}

/** Ephemeral keys — proofs and throwaway fixtures only. */
export function memoryKeyProvider(): ArtifactKeyProvider {
  return new MemoryProvider();
}
