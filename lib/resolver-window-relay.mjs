import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { scopedVideo } from './named-source-resolver.mjs';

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
  let dispatched = false;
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
    if (order?.method !== 'GET' || order.url !== scope.href || order.window !== binding.window) {
      return refuse('RELAY_DESTINATION_OUT_OF_SCOPE');
    }
    if (dispatched) return refuse('RELAY_ORDER_ALREADY_USED');
    dispatched = true;

    const requestSha256 = digest(bytes);
    const result = await verdict(bytes, 'source');
    if (result?.detector !== 'mesh-sentinel-daemon' ||
        !result.events?.some(e => e.event === 'scanner-verdict' && e.verdict === 'pass' && e.sha256 === requestSha256) ||
        !result.events?.some(e => e.event === 'flow-allowed' && e.sha256 === requestSha256)) {
      return refuse('RELAY_DAEMON_PASS_MISSING');
    }
    if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
    await record({ event: 'relay-egress', window: binding.window, source: scope.href, requestSha256 });
    if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
    const response = await request(scope);
    try {
      if (response.statusCode !== 200) throw Error('RELAY_DESTINATION_HTTP_' + response.statusCode);
      let size = 0;
      const chunks = [];
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 1024 * 1024) throw Error('RELAY_RESPONSE_LIMIT');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (!body.length) throw Error('RELAY_EMPTY_RESPONSE');
      const responseSha256 = digest(body);
      const responseVerdict = await verdict(body, 'html');
      if (responseVerdict?.detector !== 'mesh-sentinel-daemon' ||
          !responseVerdict.events?.some(e => e.event === 'scanner-verdict' && e.verdict === 'pass' && e.sha256 === responseSha256) ||
          !responseVerdict.events?.some(e => e.event === 'flow-allowed' && e.sha256 === responseSha256)) {
        return refuse('RELAY_RESPONSE_DAEMON_PASS_MISSING');
      }
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      await record({ event: 'relay-return', window: binding.window, requestSha256,
        responseSha256, status: response.statusCode, bytes: body.length });
      if (!stillActive()) return refuse('RELAY_IDENTITY_INACTIVE');
      return seal(body, identity, peer.encryption);
    } finally {
      response.destroy();
    }
  };
}

// Mount the adapter's raw-envelope protocol on the configured mesh address.
// The binding context is supplied by the host, never by a POST field.
export async function startResolverEnvelopeReceiver({ address, port, ...context }) {
  const octets = typeof address === 'string' && isIPv4(address) ? address.split('.').map(Number) : [];
  if (octets[0] !== 100 || octets[1] < 64 || octets[1] > 127 ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error('RELAY_RECEIVER_MESH_ADDRESS_REQUIRED');
  }
  const relay = createWindowRelay(context);
  const limit = 64 * 1024;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/resolver/envelope') {
      response.writeHead(404).end();
      return;
    }
    if (Number(request.headers['content-length']) > limit) {
      response.writeHead(413, { Connection: 'close' }).end();
      return;
    }
    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > limit) {
          response.writeHead(413, { Connection: 'close' }).end();
          return;
        }
        chunks.push(chunk);
      }
      const envelope = Buffer.concat(chunks).toString('utf8');
      const sealed = await relay({ window: context.binding.window, envelope });
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(sealed);
    } catch {
      // The relay journals denials. Keep internal errors and identities off the wire.
      response.writeHead(403).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}
