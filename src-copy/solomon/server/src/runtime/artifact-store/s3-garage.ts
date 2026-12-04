// S3-compatible adapter for Garage (or any S3 API) hosted on operator-owned machines.
//
// * SigV4 signed by hand (sigv4.ts); path-style URLs (http(s)://host:port/<bucket>/<key>) as Garage
//   expects; PUT / GET / HEAD / ListObjectsV2 over node:http / node:https.
// * The endpoint is operator-configured. It is labelled `operator-owned` ONLY when the operator declares
//   it so AND the host is not a known third-party storage provider. A known third-party host (AWS S3,
//   R2, B2, Wasabi, Storj, Filebase, free-tier object stores, …) is refused by default and, if the
//   operator explicitly allows it, labelled `third-party-hosted` — it is never described as
//   operator-owned. Declaring a third-party host operator-owned is a configuration error.
// * Replication ships the STORED bytes: sensitive artifacts are already envelope-encrypted at rest,
//   so ciphertext is all that ever leaves the node. Import re-verifies signature + hashes locally.

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { assertHash, assertTenant, fail, sha256Hex } from './core.js';
import type { LocalArtifactStore } from './local-store.js';
import type { SignedManifest } from './manifest.js';
import { amzDate, signV4, uriEncode, type SigV4Credentials } from './sigv4.js';

export type StorageOwnership = 'operator-owned' | 'operator-unverified' | 'third-party-hosted';

export interface EndpointClassification {
  host: string;
  ownership: StorageOwnership;
  label: string;
  thirdPartyProvider: string | null;
  transport: 'tls' | 'plaintext-private-network';
  reason: string;
}

/** Hostname suffixes of third-party object storage (many with free tiers). Never operator-owned. */
export const THIRD_PARTY_STORAGE_HOSTS: ReadonlyArray<readonly [suffix: string, provider: string]> = [
  ['amazonaws.com', 'Amazon S3'],
  ['r2.cloudflarestorage.com', 'Cloudflare R2'],
  ['r2.dev', 'Cloudflare R2'],
  ['backblazeb2.com', 'Backblaze B2'],
  ['wasabisys.com', 'Wasabi'],
  ['digitaloceanspaces.com', 'DigitalOcean Spaces'],
  ['storage.googleapis.com', 'Google Cloud Storage'],
  ['googleapis.com', 'Google Cloud'],
  ['blob.core.windows.net', 'Azure Blob'],
  ['supabase.co', 'Supabase Storage'],
  ['storjshare.io', 'Storj'],
  ['storj.io', 'Storj'],
  ['filebase.com', 'Filebase'],
  ['tebi.io', 'Tebi'],
  ['idrivee2.com', 'IDrive e2'],
  ['idrivee2-1.com', 'IDrive e2'],
  ['contabostorage.com', 'Contabo'],
  ['linodeobjects.com', 'Akamai/Linode'],
  ['scw.cloud', 'Scaleway'],
  ['cloud.ovh.net', 'OVHcloud'],
  ['io.cloud.ovh.net', 'OVHcloud'],
  ['vultrobjects.com', 'Vultr'],
  ['aliyuncs.com', 'Alibaba OSS'],
  ['myqcloud.com', 'Tencent COS'],
  ['oraclecloud.com', 'Oracle Cloud'],
  ['4everland.co', '4EVERLAND'],
  ['synologyc2.net', 'Synology C2'],
  ['hetzner.cloud', 'Hetzner Object Storage'],
  ['your-objectstorage.com', 'Hetzner Object Storage'],
  ['play.min.io', 'MinIO Play (public)'],
];

function isPrivateOrLoopback(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || h.endsWith('.home.arpa') || h.endsWith('.ts.net')) return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  if (kind === 6) return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  return false;
}

export function classifyStorageEndpoint(endpoint: string, operatorDeclaredOwned: boolean): EndpointClassification {
  let url: URL;
  try { url = new URL(endpoint); } catch { return fail('ENDPOINT_INVALID', 'endpoint is not a URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('ENDPOINT_INVALID', 'endpoint must be http(s)');
  if (url.username || url.password) fail('ENDPOINT_INVALID', 'credentials must not be embedded in the endpoint URL');
  const host = url.hostname.toLowerCase();
  const match = THIRD_PARTY_STORAGE_HOSTS.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`));
  const privateNet = isPrivateOrLoopback(host);
  if (url.protocol === 'http:' && !privateNet) fail('ENDPOINT_INSECURE', 'plaintext http is only allowed to loopback/private-network hosts');
  const transport = url.protocol === 'https:' ? 'tls' : 'plaintext-private-network';
  if (match) {
    return {
      host, ownership: 'third-party-hosted', thirdPartyProvider: match[1], transport,
      label: `third-party-hosted (${match[1]}) — NOT operator-owned infrastructure`,
      reason: operatorDeclaredOwned
        ? `operator declared ownership, but ${host} is ${match[1]}; third-party storage is never labelled operator-owned`
        : `${host} is ${match[1]}`,
    };
  }
  if (operatorDeclaredOwned) {
    return { host, ownership: 'operator-owned', thirdPartyProvider: null, transport, label: 'operator-owned (declared by operator)', reason: 'operator declared this endpoint runs on machines they own' };
  }
  return { host, ownership: 'operator-unverified', thirdPartyProvider: null, transport, label: 'operator-configured, ownership not declared', reason: 'operator has not declared this endpoint operator-owned' };
}

export interface GarageConfig {
  endpoint: string;
  region?: string;
  bucket: string;
  credentials: SigV4Credentials;
  /** The operator's own declaration that this endpoint runs on machines they own. */
  operatorDeclaredOwned: boolean;
  /** Explicit opt-in to use a recognised third-party host at all. It is still labelled third-party. */
  allowThirdPartyHost?: boolean;
  timeoutMs?: number;
}

export interface S3Response {
  status: number;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

export class GarageS3Client {
  readonly classification: EndpointClassification;
  private readonly url: URL;
  private readonly region: string;

  constructor(private readonly config: GarageConfig) {
    this.classification = classifyStorageEndpoint(config.endpoint, config.operatorDeclaredOwned);
    if (this.classification.ownership === 'third-party-hosted') {
      if (config.operatorDeclaredOwned) fail('OWNERSHIP_MISLABEL_REFUSED', this.classification.reason);
      if (!config.allowThirdPartyHost) fail('THIRD_PARTY_HOST_REFUSED', `${this.classification.reason}; Garage replication targets operator-owned machines only`);
    }
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)) fail('BUCKET_INVALID', 'bucket name is not S3-safe');
    if (!config.credentials?.accessKeyId || !config.credentials?.secretAccessKey) fail('CREDENTIALS_MISSING', 'access key id and secret are required');
    this.url = new URL(config.endpoint);
    this.region = config.region ?? 'garage';
  }

  get ownershipLabel(): string { return this.classification.label; }

  private objectPath(key: string): string {
    return `${this.url.pathname.replace(/\/$/, '')}/${this.config.bucket}${key ? `/${uriEncode(key, false)}` : ''}`;
  }

  async send(method: 'GET' | 'PUT' | 'HEAD', key: string, body: Buffer | null = null, query: Record<string, string> = {}, extraHeaders: Record<string, string> = {}): Promise<S3Response> {
    const payload = body ?? Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);
    const path = this.objectPath(key);
    const headers: Record<string, string> = {
      host: this.url.host,
      'x-amz-date': amzDate(),
      'x-amz-content-sha256': payloadHash,
      ...extraHeaders,
    };
    if (method === 'PUT') headers['content-length'] = String(payload.length);
    const { authorization } = signV4({ method, path, query, headers, payloadHash }, this.config.credentials, this.region);
    const qs = Object.entries(query).map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&');
    const requester = this.url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise<S3Response>((resolve, reject) => {
      const req = requester({
        protocol: this.url.protocol,
        hostname: this.url.hostname.replace(/^\[|\]$/g, ''),
        port: this.url.port || undefined,
        method,
        path: qs ? `${path}?${qs}` : path,
        headers: { ...headers, authorization },
        timeout: this.config.timeoutMs ?? 60_000,
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('S3_TIMEOUT')));
      req.on('error', reject);
      if (method === 'PUT') req.end(payload); else req.end();
    });
  }

  private static ensureOk(res: S3Response, op: string, key: string): void {
    if (res.status < 200 || res.status >= 300) {
      const code = /<Code>([^<]+)<\/Code>/.exec(res.body.toString('utf8'))?.[1] ?? `HTTP_${res.status}`;
      fail('S3_REQUEST_FAILED', `${op} ${key} → ${res.status} ${code}`);
    }
  }

  async putObject(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
    const res = await this.send('PUT', key, body, {}, { 'content-type': contentType });
    GarageS3Client.ensureOk(res, 'PUT', key);
  }

  async getObject(key: string): Promise<Buffer | null> {
    const res = await this.send('GET', key);
    if (res.status === 404) return null;
    GarageS3Client.ensureOk(res, 'GET', key);
    return res.body;
  }

  async headObject(key: string): Promise<{ sizeBytes: number; etag: string | null } | null> {
    const res = await this.send('HEAD', key);
    if (res.status === 404) return null;
    GarageS3Client.ensureOk(res, 'HEAD', key);
    return { sizeBytes: Number(res.headers['content-length'] ?? 0), etag: (res.headers.etag as string | undefined) ?? null };
  }

  /** ListObjectsV2 with continuation. */
  async listObjects(prefix: string): Promise<Array<{ key: string; sizeBytes: number }>> {
    const out: Array<{ key: string; sizeBytes: number }> = [];
    let token: string | null = null;
    for (let page = 0; page < 10_000; page += 1) {
      const query: Record<string, string> = { 'list-type': '2', prefix };
      if (token) query['continuation-token'] = token;
      const res = await this.send('GET', '', null, query);
      GarageS3Client.ensureOk(res, 'LIST', prefix);
      const xml = res.body.toString('utf8');
      for (const block of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []) {
        const key = decodeXml(/<Key>([\s\S]*?)<\/Key>/.exec(block)?.[1] ?? '');
        const size = Number(/<Size>(\d+)<\/Size>/.exec(block)?.[1] ?? 0);
        if (key) out.push({ key, sizeBytes: size });
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
      token = truncated ? decodeXml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') : null;
      if (!token) break;
    }
    return out;
  }
}

function decodeXml(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function remoteObjectKey(tenantId: string, objectHash: string): string {
  return `tenants/${assertTenant(tenantId)}/objects/${assertHash(objectHash)}`;
}
export function remoteManifestKey(tenantId: string, objectHash: string): string {
  return `tenants/${assertTenant(tenantId)}/manifests/${assertHash(objectHash)}.json`;
}

/** Push one object (stored bytes — ciphertext when sensitive) and its signed manifest. */
export async function replicateToS3(store: LocalArtifactStore, client: GarageS3Client, tenantId: string, objectHash: string): Promise<{ objectKey: string; manifestKey: string; ownership: StorageOwnership; label: string }> {
  const { bytes, signed } = store.getStored(tenantId, objectHash);
  if (signed.manifest.sensitive && !signed.manifest.encryption) fail('ENCRYPT_BEFORE_REPLICATION', 'sensitive artifact is not envelope-encrypted');
  const objectKey = remoteObjectKey(tenantId, objectHash);
  const manifestKey = remoteManifestKey(tenantId, objectHash);
  await client.putObject(objectKey, bytes);
  const head = await client.headObject(objectKey);
  if (!head || head.sizeBytes !== bytes.length) fail('S3_REPLICATION_UNCONFIRMED', 'HEAD after PUT did not confirm the object size');
  await client.putObject(manifestKey, Buffer.from(JSON.stringify(signed), 'utf8'), 'application/json');
  return { objectKey, manifestKey, ownership: client.classification.ownership, label: client.classification.label };
}

/**
 * After a KEK rewrap: re-push the CURRENT (rewrapped, re-signed) manifest for each object that is already
 * replicated to this bucket. The ciphertext is unchanged by a rewrap, so only the manifest moves; an object
 * this bucket never held is reported `notReplicated` and nothing is pushed for it. The remote object's size is
 * checked against the local stored bytes first, so a manifest is never pushed next to a different object.
 */
export async function refreshReplicaManifests(store: LocalArtifactStore, client: GarageS3Client, targets: Array<{ tenantId: string; hash: string }>): Promise<{ refreshed: Array<{ tenantId: string; hash: string }>; notReplicated: Array<{ tenantId: string; hash: string }>; failed: Array<{ tenantId: string; hash: string; code: string }> }> {
  const report = { refreshed: [] as Array<{ tenantId: string; hash: string }>, notReplicated: [] as Array<{ tenantId: string; hash: string }>, failed: [] as Array<{ tenantId: string; hash: string; code: string }> };
  for (const { tenantId, hash } of targets) {
    try {
      const manifestKey = remoteManifestKey(tenantId, hash);
      if (!(await client.headObject(manifestKey))) { report.notReplicated.push({ tenantId, hash }); continue; }
      const { bytes, signed } = store.getStored(tenantId, hash);
      const remote = await client.headObject(remoteObjectKey(tenantId, hash));
      if (!remote || remote.sizeBytes !== bytes.length) fail('S3_REPLICA_OBJECT_MISMATCH', 'the replicated object does not match the local stored bytes; re-replicate it instead');
      await client.putObject(manifestKey, Buffer.from(JSON.stringify(signed), 'utf8'), 'application/json');
      report.refreshed.push({ tenantId, hash });
    } catch (error) {
      report.failed.push({ tenantId, hash, code: (error as { code?: string }).code ?? 'REPLICA_REFRESH_FAILED' });
    }
  }
  return report;
}

/** Pull one object + manifest and admit it only through the store's verified import. */
export async function importFromS3(store: LocalArtifactStore, client: GarageS3Client, tenantId: string, objectHash: string): Promise<SignedManifest> {
  const manifestRaw = await client.getObject(remoteManifestKey(tenantId, objectHash));
  if (!manifestRaw) fail('OBJECT_NOT_FOUND', 'remote manifest missing');
  const bytes = await client.getObject(remoteObjectKey(tenantId, objectHash));
  if (!bytes) fail('OBJECT_NOT_FOUND', 'remote object missing');
  let parsed: unknown;
  try { parsed = JSON.parse(manifestRaw.toString('utf8')); } catch { return fail('MANIFEST_INVALID', 'remote manifest is not JSON'); }
  const signed = store.importVerified(tenantId, bytes, parsed);
  if (signed.manifest.objectHash !== objectHash) fail('MANIFEST_ADDRESS_MISMATCH', 'remote manifest describes a different object');
  return signed;
}

export async function listRemoteObjects(client: GarageS3Client, tenantId: string): Promise<string[]> {
  const prefix = `tenants/${assertTenant(tenantId)}/manifests/`;
  return (await client.listObjects(prefix))
    .map((o) => o.key.slice(prefix.length).replace(/\.json$/, ''))
    .filter((h) => /^[a-f0-9]{64}$/.test(h));
}
