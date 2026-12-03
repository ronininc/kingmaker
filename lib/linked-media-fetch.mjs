import { createHash } from 'node:crypto';
import { lookup } from 'node:dns';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
  ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(address, prefix);

function publicLookup(host, options, callback) {
  lookup(host, { family: 4, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const allowed = addresses.filter(({ address }) => !blocked.check(address));
    if (!allowed.length) return callback(Error('MEDIA_PRIVATE_DESTINATION_REFUSED'));
    if (options.all) callback(null, allowed);
    else callback(null, allowed[0].address, 4);
  });
}

export function linkedMediaURL(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.hash || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.')) return null;
  if (url.search && !(url.hostname === 'www.youtube.com' && url.pathname === '/watch' &&
      /^\?v=[a-zA-Z0-9_-]{11}$/.test(url.search))) return null;
  return url;
}

export function requestMedia(url, accept = 'video/mp4, application/octet-stream', {
  signal = AbortSignal.timeout(60_000), method = 'GET', range, body,
} = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Accept: accept, 'Accept-Encoding': 'identity' };
    if (range) headers.Range = range;
    if (body) {
      headers['Content-Type'] = 'application/x-protobuf';
      headers['Content-Length'] = body.length;
    }
    const upstream = request(url, { agent: false, lookup: publicLookup, signal, method, headers }, resolve);
    upstream.once('error', reject);
    upstream.end(body);
  });
}

// The harness owns the only outbound GET and the only write path. Responses
// cannot add a destination, a header, a subprocess, or a staging filename.
export async function withPinnedLinkedMedia({ source, consume, record, kind = 'video', request }) {
  const url = linkedMediaURL(source);
  if (!url) throw Error('MEDIA_SOURCE_OUTSIDE_SCOPE');
  const text = kind === 'article' || kind === 'theory';
  if (!text && kind !== 'video') throw Error('MEDIA_SOURCE_KIND_REFUSED');
  request ??= target => requestMedia(target, text ? 'text/html' : undefined);
  const journalSource = url.href;
  const stage = await mkdtemp(join(tmpdir(), 'km-linked-media-'));
  const input = join(stage, text ? 'intake.html' : 'intake.mp4');
  let response;
  try {
    response = await request(url);
    if (response.statusCode >= 300 && response.statusCode < 400) throw Error('MEDIA_REDIRECT_REFUSED');
    if (response.statusCode !== 200) throw Error('MEDIA_HTTP_' + response.statusCode);
    const type = response.headers['content-type'] ?? '';
    const supported = text ? /^text\/html(?:;|$)/i.test(type) : /^(?:video\/mp4|application\/octet-stream)(?:;|$)/i.test(type);
    if (!supported) throw Error(text ? 'MEDIA_SOURCE_IS_NOT_HTML' : 'MEDIA_SOURCE_IS_NOT_DIRECT_MP4');
    const limit = text ? 4 * 1024 * 1024 : 512 * 1024 * 1024;
    const digest = createHash('sha256');
    let bytes = 0;
    await pipeline(response, new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > limit) return done(Error('MEDIA_BYTE_LIMIT'));
        digest.update(chunk);
        done(null, chunk);
      },
    }), createWriteStream(input, { flags: 'wx', mode: 0o400 }));
    if (!bytes) throw Error('MEDIA_EMPTY_RESPONSE');
    const sha256 = digest.digest('hex');
    await record({ event: 'media-pinned', source: journalSource, bytes, sha256 });
    return await consume({ input, inputSha256: sha256 });
  } catch (error) {
    await record({ event: 'media-intake-failed', source: journalSource,
      reason: /^MEDIA_[A-Z0-9_]+$/.test(error.message) ? error.message : error.code ?? 'MEDIA_IO_FAILED' });
    throw error;
  } finally {
    response?.destroy();
    await rm(stage, { recursive: true, force: true });
    await record({ event: 'media-staging-cleared', source: journalSource });
  }
}
