import { classifyPlayback, playbackBodyLimit, playbackGrant, playbackResponseAllowed } from './resolver-playback-grant.mjs';
import { directCaptureSource } from './resolver-direct-source.mjs';
import { createHash } from 'node:crypto';
import { chunkSize, describeResponse, envelopeLimit, responseLimit } from './resolver-response-sequence.mjs';
import { describeWatchFormats, resolveWatchStream, scopedVideo } from './named-source-resolver.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// The Launcher supplies this binding once per dedicated window. The window
// cannot set the peer pin, the authorized URL, or the verdict channel.
export function createWindowRelay({ binding, store, identity, open, seal, verdict, request, record }) {
  if (typeof binding?.window !== 'string' || typeof binding.url !== 'string' ||
      typeof store?.activePeer !== 'function' || typeof store?.accepts !== 'function') throw Error('RELAY_BINDING_INVALID');
  const scope = new URL(binding.url);
  if (scope.protocol !== 'https:' || scope.username || scope.password ||
      scope.hash || scope.port || scope.href !== binding.url) {
    throw Error('RELAY_SCOPE_INVALID');
  }
  if (scope.hostname === 'youtube.com' || scope.hostname.endsWith('.youtube.com') ||
      scope.hostname === 'youtu.be') {
    // A YouTube binding identifies exactly one canonical watch URL.
    try { scopedVideo(scope.href); }
    catch { throw Error('RELAY_SCOPE_INVALID'); }
  }
  const dispatched = new Set();
  let authorizedMedia = scope.href === directCaptureSource ? scope : undefined;
  let sequence;
  let grant;
  return async function relay({ window, envelope }) {
    const refuse = async reason => {
      await record({ event: 'relay-refused', window: binding.window, reason });
      throw Error(reason);
    };
    if (window !== binding.window || typeof envelope !== 'string' ||
        Buffer.byteLength(envelope) > 64 * 1024) return refuse('RELAY_WINDOW_REFUSED');
    const peer = store.activePeer(binding.window);
    if (!peer) return refuse('RELAY_IDENTITY_INACTIVE');
    const stillActive = () => store.accepts(binding.window, peer);
    let bytes;
    try {
      const [header, json] = envelope.split('\n', 3);
      const frame = JSON.parse(json);
      if (header !== 'SCRIPTURE-ARMOR v4' || frame.sender_sign_pub !== peer.signPublic ||
          frame.sender_mldsa_pub !== peer.pqPublic) throw Error('RELAY_PEER_UNBOUND');
      bytes = open(envelope, identity, { expectSenderSignFp: peer.signing });
    } catch { return refuse('RELAY_PEER_UNBOUND'); }
    let order;
    try { order = JSON.parse(bytes.toString('utf8')); } catch { return refuse('RELAY_ORDER_INVALID'); }
    const media = Boolean(authorizedMedia && order?.url === authorizedMedia.href);
    const requested = typeof order?.url === 'string' && URL.parse(order.url);
    const kind = classifyPlayback(grant, order?.method, requested, order?.range);
    const continuation = order?.method === 'NEXT' && sequence?.url === order.url;
    const target = kind || continuation ? requested : media ? authorizedMedia : scope;
    if (order?.url !== target?.href || order.window !== binding.window ||
        (!kind && !['GET', 'NEXT'].includes(order.method))) return refuse('RELAY_DESTINATION_OUT_OF_SCOPE');
    if (kind && order.responseFormat !== 'resolver-response/1') return refuse('RELAY_PLAYBACK_RESPONSE_REQUIRED');
    let requestBody;
    if (kind === 'sabr') {
      if (typeof order.body !== 'string' || order.body.length > Math.ceil(playbackBodyLimit / 3) * 4) {
        return refuse('RELAY_PLAYBACK_INVALID_BODY');
      }
      requestBody = Buffer.from(order.body, 'base64');
      if (!requestBody.length || requestBody.length > playbackBodyLimit ||
          requestBody.toString('base64') !== order.body) return refuse('RELAY_PLAYBACK_INVALID_BODY');
    } else if (order.body !== undefined) return refuse('RELAY_PLAYBACK_INVALID_BODY');
    const sealBounded = bytes => {
      const sealed = seal(bytes, identity, peer.encryption);
      if (Buffer.byteLength(sealed) > envelopeLimit) throw Error('RELAY_HANDOFF_RESPONSE_LIMIT');
      return sealed;
    };
    if (order.method === 'NEXT') {
      if (!sequence || order.url !== sequence.url || order.sequence !== sequence.id || order.index !== sequence.next ||
          !stillActive()) return refuse('RELAY_RESPONSE_CONTINUATION_REFUSED');
      const index = sequence.next;
      const prefix = Buffer.alloc(36);
      Buffer.from(sequence.id, 'hex').copy(prefix);
      prefix.writeUInt32BE(index, 32);
      const part = sequence.body.subarray(index * chunkSize, (index + 1) * chunkSize);
      const reply = sealBounded(Buffer.concat([prefix, part]));
      sequence.next++;
      if (sequence.next === sequence.manifest.chunks) sequence = undefined;
      return reply;
    }
    if (sequence || (!kind && dispatched.has(target.href))) return refuse('RELAY_ORDER_ALREADY_USED');
    if (!kind) dispatched.add(target.href);

    const requestSha256 = digest(bytes);
    // The admitted adapter waits 20 seconds for the mesh POST. Leave time
    // for the receiver to return a refusal even when egress or scanning stalls.
    const signal = AbortSignal.timeout(16_000);
    let phase = 'REQUEST_SCAN';
    let response;
    try {
      const result = await verdict(bytes, 'source', undefined, { signal });
      if (result?.detector !== 'mesh-sentinel-daemon' ||
          !result.events?.some(e => e.event === 'scanner-verdict' && e.verdict === 'pass' && e.sha256 === requestSha256) ||
          !result.events?.some(e => e.event === 'flow-allowed' && e.sha256 === requestSha256)) {
        return refuse('RELAY_DAEMON_PASS_MISSING');
      }
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      phase = 'EGRESS';
      await record({ event: 'relay-egress', window: binding.window, source: scope.href, media, requestSha256 });
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      const accept = kind === 'sabr' ? 'application/vnd.yt-ump' :
        kind === 'script' ? 'application/javascript, text/javascript' :
        kind === 'media' ? 'video/mp4, audio/mp4, video/webm, audio/webm' :
        media ? 'video/mp4' : 'text/html';
      response = await request(target, accept, { signal, method: order.method,
        range: kind === 'media' ? order.range : undefined, body: requestBody });
      phase = 'RESPONSE_READ';
      const type = response.headers?.['content-type'] ?? '';
      if (kind && !playbackResponseAllowed(kind, type, response.statusCode, order.range)) {
        return refuse('RELAY_PLAYBACK_RESPONSE_TYPE_REFUSED');
      }
      if (!kind && response.statusCode !== 200) throw Error('RELAY_DESTINATION_HTTP_' + response.statusCode);
      let size = 0;
      const chunks = [];
      for await (const chunk of response) {
        size += chunk.length;
        if (size > responseLimit) throw Error('RELAY_RESPONSE_LIMIT');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (!body.length) throw Error('RELAY_EMPTY_RESPONSE');
      const responseSha256 = digest(body);
      if (media && (!/^video\/mp4(?:;|$)/i.test(response.headers?.['content-type'] ?? '') ||
          body.subarray(4, 8).toString('ascii') !== 'ftyp')) return refuse('RELAY_DIRECT_MP4_REQUIRED');
      phase = 'RESPONSE_SCAN';
      // Playback media stays in the bound window. Only the subsequently
      // assembled capture goes to the MP4 artifact scanner.
      if (kind === 'media' || kind === 'sabr') {
        const manifest = { ...describeResponse(body, requestSha256), playback: kind,
          status: response.statusCode, type, range: response.headers?.['content-range'] };
        const frame = Buffer.from(JSON.stringify(manifest));
        sequence = { id: digest(frame), manifest, body, url: target.href, next: 0 };
        await record({ event: 'relay-playback-carried', window: binding.window, host: target.host,
          method: order.method, bytes: body.length, requestBytes: requestBody?.length ?? 0,
          bodySha256: requestBody && digest(requestBody) });
        return sealBounded(frame);
      }
      const responseVerdict = await verdict(body, kind === 'script' ? 'source' : media ? 'media' : 'html', response.headers?.['content-type'], { signal });
      signal.throwIfAborted();
      if (kind === 'script') {
        await record({ event: 'relay-player-resource-sentinel', window: binding.window,
          host: target.host, bytes: body.length, sha256: responseSha256, receipt: responseVerdict });
      }
      if (responseVerdict?.detector !== 'mesh-sentinel-daemon' ||
          !responseVerdict.events?.some(e => e.event === 'scanner-verdict' && e.verdict === 'pass' && e.sha256 === responseSha256) ||
          !responseVerdict.events?.some(e => e.event === 'flow-allowed' && e.sha256 === responseSha256)) {
        return refuse('RELAY_RESPONSE_DAEMON_PASS_MISSING');
      }
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      await record({ event: 'relay-return', window: binding.window, requestSha256,
        responseSha256, status: response.statusCode, bytes: body.length });
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      if (order.responseFormat !== 'resolver-response/1') return sealBounded(body);
      const manifest = describeResponse(body, requestSha256);
      if (kind === 'script') Object.assign(manifest, { playback: kind, status: response.statusCode, type });
      if (!kind && !media && target.hostname === 'www.youtube.com') {
        grant = playbackGrant(scope.href, body.toString('utf8'));
        try {
          const formats = describeWatchFormats({ source: scope.href, html: body.toString('utf8') });
          await record({ event: 'relay-offered-media-format-count', window: binding.window, count: formats.length });
          for (let index = 0; index < formats.length; index += 12) {
            await record({ event: 'relay-offered-media-formats', window: binding.window,
              index, formats: formats.slice(index, index + 12) });
          }
        } catch (error) {
          await record({ event: 'relay-offered-media-formats-unavailable', window: binding.window,
            reason: /^MEDIA_[A-Z0-9_]+$/.test(error.message) ? error.message : 'MEDIA_STREAM_UNAVAILABLE' });
        }
        try {
          authorizedMedia = resolveWatchStream({ source: scope.href, html: body.toString('utf8') });
          manifest.media = authorizedMedia.href;
        } catch (error) {
          manifest.mediaRefusal = /^MEDIA_[A-Z0-9_]+$/.test(error.message) ? error.message : 'MEDIA_STREAM_UNAVAILABLE';
        }
      }
      const frame = Buffer.from(JSON.stringify(manifest));
      const sealed = sealBounded(frame);
      sequence = { id: digest(frame), manifest, body, url: target.href, next: 0 };
      await record({ event: 'relay-response-manifest', requestSha256,
        responseSha256, bytes: manifest.bytes, chunks: manifest.chunks, sequence: sequence.id });
      return sealed;
    } catch (error) {
      if (!signal.aborted) throw error;
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      const reason = 'RELAY_' + phase + '_DEADLINE';
      if (order.responseFormat !== 'resolver-response/1') return refuse(reason);
      await record({ event: 'relay-refused', window: binding.window, requestSha256, reason });
      return sealBounded(Buffer.from(JSON.stringify({ requestSha256, refusal: reason })));
    } finally {
      response?.destroy();
    }
  };
}

// The tsnet host owns the mesh socket. This side reads opaque envelope
// frames from a Launcher-owned local duplex and never binds a host listener.
export async function serveResolverEnvelopeHandoff({ channel, ...context }) {
  const relay = createWindowRelay(context);
  const requestLimit = 64 * 1024;
  const replyLimit = 1024 * 1024;
  let pending = Buffer.alloc(0);
  try {
    for await (const chunk of channel) {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > requestLimit + 4) throw Error('RELAY_HANDOFF_REQUEST_LIMIT');
      if (pending.length < 4) continue;
      const size = pending.readUInt32BE();
      if (size === 0 || size > requestLimit) throw Error('RELAY_HANDOFF_REQUEST_LIMIT');
      if (pending.length < size + 4) continue;
      if (pending.length !== size + 4) throw Error('RELAY_HANDOFF_OUT_OF_SEQUENCE');
      const envelope = pending.subarray(4).toString('utf8');
      pending = Buffer.alloc(0);
      let reply;
      try {
        reply = Buffer.from(await relay({ window: context.binding.window, envelope }));
        if (reply.length > replyLimit) throw Error('RELAY_HANDOFF_RESPONSE_LIMIT');
      } catch {
        // The relay journals scope and identity refusals. A zero frame exposes
        // neither the reason nor its underlying transport to the mesh peer.
        reply = Buffer.alloc(0);
      }
      const frame = Buffer.alloc(4 + reply.length);
      frame.writeUInt32BE(reply.length);
      reply.copy(frame, 4);
      await new Promise((resolve, reject) => channel.write(frame, error => error ? reject(error) : resolve()));
    }
    if (pending.length) throw Error('RELAY_HANDOFF_TRUNCATED');
  } finally {
    channel.destroy();
  }
}
