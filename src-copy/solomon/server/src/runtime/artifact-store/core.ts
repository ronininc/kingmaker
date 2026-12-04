// Operator-owned artifact store — shared primitives.
//
// Content addressing (sha256), deep-canonical JSON for signing, tenant-id validation, atomic file
// writes and streaming file hashing. Everything here is node:crypto / node:fs only; no npm deps, so
// the store runs identically on an 8GB Mac worker and in the packaged bundle.

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SHA256_HEX = /^[a-f0-9]{64}$/;
/** Tenant ids become path segments and S3 key prefixes, so they are tightly constrained. */
export const TENANT_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export class ArtifactStoreError extends Error {
  constructor(public readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ArtifactStoreError';
  }
}

export function fail(code: string, message: string): never {
  throw new ArtifactStoreError(code, message);
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export async function sha256File(path: string): Promise<{ hash: string; sizeBytes: number }> {
  const hasher = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
    const buf = chunk as Buffer;
    sizeBytes += buf.length;
    hasher.update(buf);
  }
  return { hash: hasher.digest('hex'), sizeBytes };
}

export function assertHash(hash: string, what = 'content hash'): string {
  if (typeof hash !== 'string' || !SHA256_HEX.test(hash)) fail('INVALID_HASH', `${what} must be 64 lowercase hex chars`);
  return hash;
}

export function assertTenant(tenantId: string): string {
  if (typeof tenantId !== 'string' || !TENANT_ID.test(tenantId)) fail('INVALID_TENANT', `tenant id ${JSON.stringify(tenantId)} is not a safe tenant segment`);
  return tenantId;
}

/** Deep canonical JSON: object keys sorted at every depth, no whitespace. Signed bytes are exactly this. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) fail('NON_CANONICAL', 'non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/** Atomic write: temp file in the same directory, fsync, rename. A crash never leaves a torn object. */
export function atomicWriteFile(path: string, data: Buffer | string, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  const fd = openSync(tmp, 'wx', mode);
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw error;
  }
  closeSync(fd);
  renameSync(tmp, path);
}

export function tempPathBeside(path: string): string {
  return join(dirname(path), `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
}
