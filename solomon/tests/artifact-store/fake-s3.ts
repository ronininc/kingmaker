// In-process fake S3 (Garage stand-in) on 127.0.0.1 that VERIFIES SigV4 on every request.
// The verifier is written independently of server/src/runtime/artifact-store/sigv4.ts (it re-derives
// the canonical request from the raw wire request) so the proof is not the signer checking itself.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeS3 {
  endpoint: string;
  objects: Map<string, Buffer>;
  requests: Array<{ method: string; path: string; status: number; reason?: string }>;
  close: () => Promise<void>;
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const mac = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();

function awsEncode(s: string): string {
  let out = '';
  for (const byte of Buffer.from(s, 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

function verify(req: IncomingMessage, body: Buffer, secrets: Map<string, string>, region: string): string | null {
  const auth = req.headers.authorization ?? '';
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([a-f0-9]{64})$/.exec(auth);
  if (!m) return 'malformed authorization';
  const [, akid, date, reg, signedHeaders, signature] = m as unknown as [string, string, string, string, string, string];
  const secret = secrets.get(akid);
  if (!secret) return 'unknown access key';
  if (reg !== region) return 'wrong region';
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  if (!amzDate.startsWith(date)) return 'date/scope mismatch';
  const skew = Math.abs(Date.parse(`${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`) - Date.now());
  if (!(skew < 15 * 60_000)) return 'request time skew';
  const payloadHash = String(req.headers['x-amz-content-sha256'] ?? '');
  if (payloadHash !== sha(body)) return 'payload hash mismatch';
  const names = signedHeaders.split(';');
  if (!names.includes('host') || !names.includes('x-amz-date') || !names.includes('x-amz-content-sha256')) return 'required headers unsigned';
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname.split('/').map((seg) => awsEncode(decodeURIComponent(seg))).join('/');
  const query = [...url.searchParams.entries()].map(([k, v]) => `${awsEncode(k)}=${awsEncode(v)}`).sort().join('&');
  const headerLines = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = [req.method, path, query, headerLines, signedHeaders, payloadHash].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amzDate, `${date}/${region}/s3/aws4_request`, sha(canonical)].join('\n');
  const key = mac(mac(mac(mac(`AWS4${secret}`, date), region), 's3'), 'aws4_request');
  const expected = createHmac('sha256', key).update(sts).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected) ? null : 'signature mismatch';
}

export async function startFakeS3(opts: { bucket: string; region: string; accessKeyId: string; secretAccessKey: string }): Promise<FakeS3> {
  const objects = new Map<string, Buffer>();
  const requests: FakeS3['requests'] = [];
  const secrets = new Map([[opts.accessKeyId, opts.secretAccessKey]]);
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://x');
      const deny = verify(req, body, secrets, opts.region);
      const log = (status: number, reason?: string) => requests.push({ method: req.method ?? '', path: url.pathname, status, reason });
      if (deny) {
        log(403, deny);
        res.writeHead(403, { 'content-type': 'application/xml' });
        return res.end(`<Error><Code>SignatureDoesNotMatch</Code><Message>${deny}</Message></Error>`);
      }
      const parts = url.pathname.split('/').slice(1);
      if (parts[0] !== opts.bucket) { log(404); res.writeHead(404); return res.end('<Error><Code>NoSuchBucket</Code></Error>'); }
      const key = parts.slice(1).map((p) => decodeURIComponent(p)).join('/');
      if (req.method === 'PUT' && key) { objects.set(key, body); log(200); res.writeHead(200, { etag: `"${sha(body).slice(0, 32)}"` }); return res.end(); }
      if ((req.method === 'GET' || req.method === 'HEAD') && key) {
        const obj = objects.get(key);
        if (!obj) { log(404); res.writeHead(404); return res.end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>'); }
        log(200);
        res.writeHead(200, { 'content-length': String(obj.length), etag: `"${sha(obj).slice(0, 32)}"` });
        return res.end(req.method === 'HEAD' ? undefined : obj);
      }
      if (req.method === 'GET' && !key && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const xml = `<?xml version="1.0"?><ListBucketResult><Name>${opts.bucket}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${esc(k)}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join('')}</ListBucketResult>`;
        log(200);
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(xml);
      }
      log(400); res.writeHead(400); return res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
