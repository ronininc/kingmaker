// AWS Signature Version 4, implemented by hand (node:crypto only) for S3-compatible stores such as
// Garage. Path-style requests; the payload is always hashed (never UNSIGNED-PAYLOAD) so the server
// can reject a body altered in flight.

import { createHash, createHmac } from 'node:crypto';

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SigV4Request {
  method: string;
  /** Already-encoded path, e.g. /bucket/tenants/a/objects/abc */
  path: string;
  query?: Record<string, string>;
  /** Header names are lowercased by the signer. Must include host. */
  headers: Record<string, string>;
  payloadHash: string;
}

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** RFC 3986 encoding as SigV4 requires (encodeURIComponent leaves !'()* unescaped). */
export function uriEncode(value: string, encodeSlash = true): string {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return encodeSlash ? encoded : encoded.replace(/%2F/g, '/');
}

export function canonicalQuery(query: Record<string, string> = {}): string {
  return Object.keys(query)
    .map((k) => [uriEncode(k), uriEncode(query[k] ?? '')] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

export function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), 'aws4_request');
}

export function amzDate(now = new Date()): string {
  return now.toISOString().replace(/[:-]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Sign a request. `headers` must already carry x-amz-date and x-amz-content-sha256 (the caller decides
 * the timestamp so tests can use fixed vectors). Returns the Authorization header value plus the
 * intermediate strings for diagnostics.
 */
export function signV4(req: SigV4Request, creds: SigV4Credentials, region: string, service = 's3') {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) lower[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const stamp = lower['x-amz-date'];
  if (!stamp || !lower.host) throw new Error('SIGV4_HEADERS_MISSING: host and x-amz-date are required');
  const date = stamp.slice(0, 8);
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [req.method.toUpperCase(), req.path, canonicalQuery(req.query), canonicalHeaders, signedHeaders, req.payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, createHash('sha256').update(canonicalRequest, 'utf8').digest('hex')].join('\n');
  const signature = createHmac('sha256', signingKey(creds.secretAccessKey, date, region, service)).update(stringToSign, 'utf8').digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signature,
    canonicalRequest,
    stringToSign,
  };
}
