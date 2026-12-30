import { classifyPlayback, playbackBodyLimit, playbackGrant, playbackResponseAllowed } from './resolver-playback-grant.mjs';
import { directCaptureSource } from './resolver-direct-source.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { request, createServer } from 'node:http';
import { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { createSecureContext, TLSSocket } from 'node:tls';
import { resolveWatchStream, scopedVideo } from './named-source-resolver.mjs';
import { appendResponseChunk, chunkSize, envelopeLimit, responseDigest, validateResponseManifest } from './resolver-response-sequence.mjs';
import { join } from 'node:path';
import { loadBundleIdentity, openBundlePackage, sealBundlePackage } from './armor-bundle.mjs';

const [state, bindingStore, window, source, helper, adapterSocket, directory] = process.argv.slice(2);
const target = new URL(source);
const journal = event => process.stdout.write(JSON.stringify({ ...event, binding: window }) + '\n');
const credentialChannel = new Socket({ fd: 3, readable: true, writable: true });
const credential = Buffer.alloc(32);
let credentialLength = 0;
for await (const chunk of credentialChannel) {
  if (credentialLength + chunk.length > credential.length) throw Error('RESOLVER_PROXY_CREDENTIAL_FRAME');
  chunk.copy(credential, credentialLength);
  chunk.fill(0);
  credentialLength += chunk.length;
}
if (credentialLength !== 32 || !credential.some(Boolean)) throw Error('RESOLVER_PROXY_CREDENTIAL_FRAME');
const bindings = join(bindingStore, window);
const { generation, status } = JSON.parse(readFileSync(join(bindings, 'binding.json')));
if (status !== 'active' || !/^[0-9a-f-]{36}$/.test(generation)) throw Error('RESOLVER_PROXY_BINDING_INACTIVE');
const identity = loadBundleIdentity(join(bindings, generation));
const relay = loadBundleIdentity(join(state, 'relay-identity'));
const secureContext = createSecureContext({ key: readFileSync(join(directory, 'leaf.key')), cert: readFileSync(join(directory, 'leaf.pem')) });
let authorizedMedia = source === directCaptureSource ? target : undefined;
let mediaContext;
let root;
let grant;
let grantOpened;
const deliveryContexts = new Map();
let queue = Promise.resolve();
let waiting = 0;
let birth;
let stopping = false;
const connections = new Set();
function stop() {
  if (stopping) return;
  stopping = true;
  if (grantOpened) journal({ event: 'proxy-playback-grant-closed', at: new Date().toISOString() });
  grant = undefined;
  deliveryContexts.clear();
  credential.fill(0);
  for (const socket of connections) socket.destroy();
  proxy.close();
}
async function exchange(order) {
  if (stopping) throw Error('RESOLVER_PROXY_CLOSED');
  const bytes = Buffer.from(JSON.stringify(order));
  const envelope = Buffer.from(sealBundlePackage(bytes, identity, relay.publicPeer));
  journal({ event: 'proxy-envelope-sealed', sha256: responseDigest(envelope) });
  const reply = await new Promise((resolve, reject) => {
    const upstream = request({ socketPath: adapterSocket, method: 'POST', path: '/resolver/envelope',
      headers: { authorization: 'Bearer ' + credential.toString('hex'), 'content-length': envelope.length } }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > envelopeLimit) upstream.destroy(Error('RELAY_HANDOFF_RESPONSE_LIMIT'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(Error('RESOLVER_ADAPTER_RESPONSE_' + response.statusCode));
        resolve(Buffer.concat(chunks));
      });
    });
    upstream.setTimeout(25_000, () => upstream.destroy(Error('RESOLVER_ADAPTER_RESPONSE_TIMEOUT')));
    upstream.on('error', reject);
    upstream.end(envelope);
  });
  return openBundlePackage(reply.toString(), identity, { expectSenderSignFp: relay.signFp, expectSenderMldsaFp: relay.mldsaFp });
}

function deliveryContext(host) {
  if (deliveryContexts.has(host)) return deliveryContexts.get(host);
  const name = 'playback-' + deliveryContexts.size;
  writeFileSync(join(directory, name + '.ext'), 'subjectAltName=DNS:' + host +
    '\nextendedKeyUsage=serverAuth\n', { mode: 0o600, flag: 'wx' });
  execFileSync('/usr/bin/openssl', ['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem',
    '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', name + '.ext', '-out', name + '.pem'],
  { cwd: directory, timeout: 5_000, stdio: 'ignore' });
  const context = createSecureContext({ key: readFileSync(join(directory, 'leaf.key')),
    cert: readFileSync(join(directory, name + '.pem')) });
  deliveryContexts.set(host, context);
  return context;
}

function mseLedgerBootstrap() {
  const Native = globalThis.MediaSource;
  const rows = [];
  let index = 0;
  const push = (event, detail = {}) => {
    if (rows.length < 512) rows.push({ event, at: performance.now(), ...detail });
  };
  Object.defineProperty(globalThis, '__kingmakerMseLedger', { value: rows });
  if (!Native) { push('missing'); return; }
  const sabr = input => {
    try {
      const url = new URL(typeof input === 'string' ? input : input?.url);
      return /^[a-z0-9-]+\.googlevideo\.com$/.test(url.hostname) && url.pathname === '/videoplayback';
    } catch { return false; }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function(input, init) {
    if (!sabr(input)) return Reflect.apply(originalFetch, this, arguments);
    const request = ++index;
    push('sabr-fetch', { request });
    try {
      const response = await Reflect.apply(originalFetch, this, arguments);
      push('sabr-headers', { request, status: response.status, type: response.headers.get('content-type'),
        body: Boolean(response.body) });
      if (response.body?.getReader) {
        const getReader = response.body.getReader;
        response.body.getReader = function(...args) {
          const reader = Reflect.apply(getReader, this, args);
          const read = reader.read;
          reader.read = async function(...params) {
            try {
              const result = await Reflect.apply(read, this, params);
              push('sabr-read', { request, done: result.done, bytes: result.value?.byteLength ?? 0 });
              return result;
            } catch (e) { push('sabr-read-error', { request, message: String(e.message).replace(/https?:\/\/[^\s)]+/g, '<url>').slice(0, 300) }); throw e; }
          };
          return reader;
        };
      }
      return response;
    } catch (e) { push('sabr-fetch-error', { request, message: String(e.message).replace(/https?:\/\/[^\s)]+/g, '<url>').slice(0, 300) }); throw e; }
  };
  const xhr = globalThis.XMLHttpRequest?.prototype;
  if (xhr?.open && xhr?.send) {
    const open = xhr.open;
    xhr.open = function(method, url, ...args) {
      const result = Reflect.apply(open, this, [method, url, ...args]);
      if (sabr(url)) {
        const request = ++index;
        push('sabr-xhr', { request });
        this.addEventListener('readystatechange', () => push('sabr-xhr-state', {
          request, state: this.readyState, status: this.status, responseType: this.responseType,
        }));
        for (const type of ['progress','load','error','abort','timeout']) {
          this.addEventListener(type, event => push('sabr-xhr-' + type, {
            request, status: this.status, bytes: event.loaded ?? this.response?.byteLength ?? 0,
          }));
        }
      }
      return result;
    };
  }
  const sourceIds = new WeakMap();
  const bufferIds = new WeakMap();
  const ctor = new Proxy(Native, { construct(target, args, receiver) {
    const out = Reflect.construct(target, args, receiver);
    const source = ++index;
    sourceIds.set(out, source);
    push('construct', { source, state: out.readyState });
    for (const event of ['sourceopen', 'sourceended', 'sourceclose']) {
      out.addEventListener(event, () => push(event, { source, state: out.readyState }));
    }
    return out;
  }});
  globalThis.MediaSource = ctor;
  const support = Native.isTypeSupported;
  Native.isTypeSupported = function(type) {
    const supported = Reflect.apply(support, this, arguments);
    push('support', { type: String(type).slice(0, 220), supported });
    return supported;
  };
  const wrap = (proto, name, identify, observe) => {
    const original = proto?.[name];
    if (typeof original !== 'function') return;
    proto[name] = function(...args) {
      const detail = identify(this, args);
      try {
        const result = Reflect.apply(original, this, args);
        push(name, { ...detail, ok: true });
        observe?.(this, result);
        return result;
      } catch (error) {
        push(name, { ...detail, ok: false, name: error.name, message: String(error.message).slice(0, 400) });
        throw error;
      }
    };
  };
  wrap(Native.prototype, 'addSourceBuffer', (self, [type]) => ({
    source: sourceIds.get(self), type: String(type).slice(0, 220), buffer: index + 1,
  }), (self, buffer) => {
    const id = ++index;
    bufferIds.set(buffer, id);
    for (const event of ['updatestart','update','updateend','error','abort']) {
      buffer.addEventListener(event, () => push(event, { buffer: id, updating: buffer.updating,
        ranges: Array.from({length: Math.min(8, buffer.buffered.length)}, (_, i) =>
          [buffer.buffered.start(i), buffer.buffered.end(i)]) }));
    }
  });
  wrap(globalThis.SourceBuffer?.prototype, 'appendBuffer', (self, [data]) => ({
    buffer: bufferIds.get(self), bytes: data?.byteLength,
  }));
  wrap(Native.prototype, 'endOfStream', self => ({ source: sourceIds.get(self), state: self.readyState }));
}

function watchHtmlWithLedger(body) {
  const html = body.toString('utf8');
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const start = doctype ? doctype[0].length : 0;
  return Buffer.from(html.slice(0, start) + '<script>(' + mseLedgerBootstrap.toString() +
    ')();</script>' + html.slice(start));
}

async function handleRequest(req, res) {
  const requestUrl = typeof req.headers.host === 'string' && req.url.startsWith('/') &&
    !req.url.startsWith('//') ? URL.parse('https://' + req.headers.host + req.url) : null;
  const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const kind = classifyPlayback(grant, req.method, requestUrl, range);
  const attempt = { method: req.method, host: requestUrl?.host, path: requestUrl?.pathname?.slice(0, 240),
    range, scope: kind ?? 'exact', grantOpen: Boolean(grant) };
  journal({ event: 'proxy-request-attempt', ...attempt });
  if (!kind && grant && req.method === 'POST' && requestUrl?.pathname === '/videoplayback') {
    const fields = [...requestUrl.searchParams.keys()].slice(0, 100);
    const candidates = (grant.endpoints.get(requestUrl.host) ?? []).filter(x => x.mode === 'sabr');
    const safeKey = x => /^[a-zA-Z0-9_]{1,32}$/.test(x);
    journal({ event: 'proxy-sabr-scope-diagnostic', ...attempt,
      rule: candidates.length ? 'sabr-endpoint-query' : 'sabr-endpoint-authority',
      contentType: String(req.headers['content-type'] ?? '').slice(0, 80),
      runtimeShape: fields.filter(x => ['cpn','cver','rn','alr','n'].includes(x)).map(key => {
        const value = requestUrl.searchParams.get(key);
        return { key, length: value.length, asciiToken: /^[A-Za-z0-9_-]+$/.test(value),
          ...(key === 'alr' && /^(?:[01]|yes|no)$/.test(value) ? { flag: value } : {}) };
      }),
      candidates: candidates.map(({url}) => ({
        added: fields.filter(x => safeKey(x) && !url.searchParams.has(x)),
        changed: [...url.searchParams].filter(([x,v]) => safeKey(x) && requestUrl.searchParams.has(x) && requestUrl.searchParams.get(x)!==v).map(([x])=>x),
        missing: [...url.searchParams.keys()].filter(x => safeKey(x) && !requestUrl.searchParams.has(x)),
      })) });
  }
  const isMedia = !kind && Boolean(authorizedMedia && req.headers.host === authorizedMedia.host &&
    req.url === authorizedMedia.pathname + authorizedMedia.search);
  const destination = kind ? requestUrl : isMedia ? authorizedMedia : target;
  if (stopping || (!kind && req.method !== 'GET') || req.headers.host !== destination.host) {
    journal({ event: 'proxy-scope-refused', ...attempt, rule: stopping ? 'session-closed' : req.method !== 'GET' ? 'exact-method' : 'exact-host' });
    res.writeHead(403).end();
    return;
  }
  if (!kind && !isMedia && req.url !== target.pathname + target.search) {
    // Canonical same-host watch URLs still require the resident relay's named-video check.
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw Error();
      const alternate = new URL(req.url, target.origin);
      if (alternate.origin !== target.origin) throw Error();
      scopedVideo(alternate.href);
      await exchange({ window, method: 'GET', url: alternate.href, responseFormat: 'resolver-response/1' });
      journal({ event: 'proxy-scope-invariant-violated' });
      res.writeHead(502).end();
      return;
    } catch {
      journal({ event: 'proxy-scope-refused', ...attempt, rule: 'exact-url-or-playback-resource' });
      res.writeHead(403).end();
      return;
    }
  }
  try {
    journal({ event: 'proxy-scoped-get-accepted' });
    const initial = { window, method: req.method, url: destination.href, responseFormat: 'resolver-response/1' };
    if (kind === 'media' && range) initial.range = range;
    if (kind === 'sabr') {
      const contentType = req.headers['content-type'];
      // This player sends a raw binary body without a Content-Type header.
      // Only the already-classified, session-pinned SABR endpoint gets it.
      if (contentType && !/^(?:application\/x-protobuf|application\/octet-stream)(?:;|$)/i.test(contentType)) {
        journal({ event: 'proxy-scope-refused', ...attempt, rule: 'sabr-protobuf-content-type' });
        res.writeHead(415).end();
        return;
      }
      let size = 0;
      const parts = [];
      for await (const part of req) {
        size += part.length;
        if (size > playbackBodyLimit) throw Error('RELAY_PLAYBACK_BODY_LIMIT');
        parts.push(part);
      }
      if (!size) { journal({ event: 'proxy-scope-refused', ...attempt, rule: 'sabr-nonempty-body' }); res.writeHead(400).end(); return; }
      initial.body = Buffer.concat(parts).toString('base64');
    }
    const requestAt = Date.now();
    const frame = await exchange(initial);
    const manifestAt = Date.now();
    const manifest = JSON.parse(frame.toString('utf8'));
    const requestSha256 = responseDigest(Buffer.from(JSON.stringify(initial)));
    if (manifest?.requestSha256 === requestSha256 &&
        /^RELAY_(REQUEST_SCAN|EGRESS|RESPONSE_READ|RESPONSE_SCAN)_DEADLINE$/.test(manifest.refusal ?? '')) {
      journal({ event: 'proxy-relay-refused', reason: manifest.refusal });
      res.writeHead(504).end();
      return;
    }
    validateResponseManifest(manifest, requestSha256);
    const sequence = responseDigest(frame);
    const body = Buffer.alloc(manifest.bytes);
    for (let index = 0; index < manifest.chunks; index++) {
      const part = await exchange({ window, method: 'NEXT', url: destination.href, sequence, index });
      const offset = index * chunkSize;
      appendResponseChunk(part, sequence, index, Math.min(chunkSize, body.length - offset)).copy(body, offset);
    }
    const sha256 = responseDigest(body);
    if (sha256 !== manifest.sha256 || stopping) throw Error('RELAY_RESPONSE_REASSEMBLY_FAILED');
    journal({ event: 'proxy-relay-response', sha256, bytes: body.length, chunks: manifest.chunks, sequence });
    if (kind) {
      if (manifest.playback !== kind || !playbackResponseAllowed(kind, manifest.type, manifest.status, range)) {
        throw Error('RELAY_PLAYBACK_RESPONSE_TYPE_REFUSED');
      }
      if (manifest.status === 206 && !/^bytes \d{1,12}-\d{1,12}\/(?:\d{1,12}|\*)$/.test(manifest.range ?? '')) {
        throw Error('RELAY_PLAYBACK_CONTENT_RANGE_REFUSED');
      }
      res.once('finish', () => journal({ event: 'proxy-playback-request-carried', host: destination.host, media: kind !== 'script',
        method: req.method, bytes: body.length, requestBytes: initial.body ? Buffer.from(initial.body, 'base64').length : 0,
        bodySha256: initial.body ? responseDigest(Buffer.from(initial.body, 'base64')) : undefined }));
      if (kind === 'sabr') journal({ event: 'proxy-watch-stream-timing', host: destination.host,
        requestAt, manifestAt, deliveryAt: Date.now(), bytes: body.length, mode: 'store-and-forward',
        upstream: manifest.upstream });
      res.writeHead(manifest.status, { 'content-type': manifest.type, 'content-length': body.length,
        'access-control-allow-origin': target.origin,
        ...(kind !== 'script' ? { 'access-control-allow-credentials': 'true' } : {}),
        ...(manifest.status === 206 ? { 'content-range': manifest.range } : {}) }).end(body);
      return;
    }
    if (!isMedia && !grantOpened && target.hostname === 'www.youtube.com') {
      grant = playbackGrant(target.href, body.toString('utf8'));
      if (grant) {
        grantOpened = true;
        journal({ event: 'proxy-playback-grant-opened', at: new Date().toISOString(), source: target.href });
        journal({ event: 'window-watch-response-metadata', metadata: grant.metadata });
      }
    }
    if (isMedia) {
      if (body.subarray(4, 8).toString('ascii') !== 'ftyp') throw Error('RELAY_DIRECT_MP4_REQUIRED');
      writeFileSync(join(directory, sha256 + '.mp4'), body, { flag: 'wx', mode: 0o600 });
      res.once('finish', () => journal({ event: 'proxy-verified-media', bytes: body.length, sha256 }));
    } else if (manifest.media) {
      const exact = resolveWatchStream({ source: target.href, html: body.toString('utf8') });
      if (exact.href !== manifest.media) throw Error('RELAY_MEDIA_GRANT_MISMATCH');
      writeFileSync(join(directory, 'media-extensions'), 'subjectAltName=DNS:' + exact.hostname +
        '\nextendedKeyUsage=serverAuth\n', { mode: 0o600, flag: 'wx' });
      execFileSync('/usr/bin/openssl', ['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem',
        '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'media-extensions', '-out', 'media.pem'],
      { cwd: directory, timeout: 5_000, stdio: 'ignore' });
      mediaContext = createSecureContext({ key: readFileSync(join(directory, 'leaf.key')), cert: readFileSync(join(directory, 'media.pem')) });
      authorizedMedia = exact;
      journal({ event: 'proxy-named-media-grant', url: exact.href });
    } else {
      journal({ event: 'proxy-named-media-refused', reason: manifest.mediaRefusal ?? 'MEDIA_STREAM_UNAVAILABLE' });
    }
    const delivered = !isMedia && grantOpened && target.hostname === 'www.youtube.com' ? watchHtmlWithLedger(body) : body;
    res.writeHead(200, { 'content-type': isMedia ? 'video/mp4' : 'text/html', 'content-length': delivered.length,
      ...(isMedia ? { 'access-control-allow-origin': target.origin } : {}) }).end(delivered);
  } catch (error) {
    const reason = error?.code ?? error?.message;
    journal({ event: 'proxy-relay-refused', reason: /^(?:RELAY_|RESOLVER_|ARMOR_)[A-Z0-9_]+$/.test(reason ?? '') ? reason : 'RESOLVER_RELAY_FAILED' });
    res.writeHead(502).end();
  }
}

const decrypted = createServer((req, res) => {
  if (waiting >= 16) { res.writeHead(503).end(); return; }
  waiting++;
  queue = queue.then(() => handleRequest(req, res)).catch(() => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }).finally(() => { waiting--; });
});
decrypted.requestTimeout = 30_000;
decrypted.headersTimeout = 5_000;
const proxy = createServer((_req, res) => res.writeHead(403).end());
proxy.on('connection', wire => {
  connections.add(wire);
  wire.once('close', () => connections.delete(wire));
  wire.setTimeout(30_000, () => wire.destroy());
  try {
    if (!root || stopping) throw Error('RESOLVER_WINDOW_NOT_READY');
    execFileSync(helper, ['check', String(wire.remotePort), String(wire.localPort), root, birth],
      { timeout: 1_000, stdio: 'ignore' });
  } catch {
    journal({ event: 'proxy-peer-refused' });
    wire.destroy();
  }
});
proxy.on('connect', (req, wire, head) => {
  if (wire.destroyed || stopping) return;
  let context = req.url === target.hostname + ':443' ? secureContext :
    authorizedMedia && req.url === authorizedMedia.hostname + ':443' ? mediaContext : null;
  const host = /^([a-z0-9-]+\.googlevideo\.com):443$/.exec(req.url)?.[1];
  if (!context && host && grant?.endpoints.has(host)) {
    try { context = deliveryContext(host); } catch { /* Fail closed on a TLS setup error. */ }
  }
  if (!context || head.length) {
    journal({ event: 'proxy-connect-refused', authority: String(req.url).replace(/[^a-z0-9.:-]/gi, '').slice(0, 180), rule: head.length ? 'connect-pipelined-bytes' : 'connect-exact-or-granted-authority', pipelinedBytes: head.length });
    wire.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  wire.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  const tls = new TLSSocket(wire, { isServer: true, secureContext: context });
  tls.on('error', error => {
    journal({ event: 'proxy-tls-refused', code: error.code ?? null });
    wire.destroy();
  });
  tls.once('secure', () => {
    journal({ event: 'proxy-tls-established' });
    decrypted.emit('connection', tls);
    tls.resume();
  });
});
proxy.headersTimeout = 5_000;
process.once('SIGTERM', stop);
const control = createInterface({ input: process.stdin });
control.once('close', stop);
control.once('line', line => {
  if (!/^\d+$/.test(line)) return stop();
  try {
    birth = execFileSync(helper, ['birth', line], { timeout: 1_000, encoding: 'utf8' }).trim();
    if (!/^\d+$/.test(birth)) return stop();
    root = line;
    journal({ event: 'proxy-window-attribution-ready' });
  } catch { stop(); }
});
proxy.listen(0, '127.0.0.1', () => journal({ event: 'proxy-credential-binding-acknowledged', port: proxy.address().port }));
