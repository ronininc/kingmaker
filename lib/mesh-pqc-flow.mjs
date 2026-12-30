// Strict application-layer Armor exchange over an enrolled Headscale route.
// Headscale/WireGuard remain transport only. All application bytes use the
// installed Armor v4 wrap, with its hybrid KEM and pinned dual signatures.
// One request per TCP connection; a fresh server challenge precludes replay
// even across a listener restart. No legacy negotiation or plaintext fallback.
import net from 'node:net';
import { randomBytes, createHash } from 'node:crypto';
import { connectArmorPqcWrap } from './armor-connection.mjs';

const SCHEMA = 'kingmaker.mesh-pqc-flow/1';
const MAX_PLAINTEXT = 256 * 1024;
const MAX_FRAME = 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const challengeValid = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const encode = bytes => {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PLAINTEXT) throw Error('MESH_PQC_PAYLOAD_LIMIT');
  return bytes.toString('base64');
};
const decode = value => {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_PLAINTEXT / 3) * 4) throw Error('MESH_PQC_PAYLOAD_LIMIT');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > MAX_PLAINTEXT || bytes.toString('base64') !== value) throw Error('MESH_PQC_PAYLOAD_INVALID');
  return bytes;
};
function channel(socket, timeoutMs) {
  let pending = Buffer.alloc(0), waiter, failure, closed = false;
  const fail = error => {
    failure ??= error;
    if (waiter) { const w = waiter; waiter = null; w.reject(failure); }
    socket.destroy();
  };
  socket.setTimeout(timeoutMs, () => fail(Error('MESH_PQC_TIMEOUT')));
  socket.on('error', fail);
  socket.on('close', () => { closed = true; if (waiter) fail(Error('MESH_PQC_CLOSED')); });
  function deliver() {
    const newline = pending.indexOf(10);
    if (newline < 0 || !waiter) return;
    if (newline === 0 || newline > MAX_FRAME || newline !== pending.length - 1) return fail(Error('MESH_PQC_FRAME_INVALID'));
    const w = waiter; waiter = null;
    try {
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(0, newline)));
      pending = Buffer.alloc(0); w.resolve(data);
    } catch { w.reject(Error('MESH_PQC_FRAME_INVALID')); socket.destroy(); }
  }
  socket.on('data', data => {
    if (failure) return;
    if (pending.length + data.length > MAX_FRAME + 1) return fail(Error('MESH_PQC_FRAME_LIMIT'));
    pending = Buffer.concat([pending, data]); deliver();
  });
  return {
    read() {
      if (failure || closed) return Promise.reject(failure || Error('MESH_PQC_CLOSED'));
      if (waiter) return Promise.reject(Error('MESH_PQC_SEQUENCE'));
      return new Promise((resolve, reject) => { waiter = { resolve, reject }; deliver(); });
    },
    write(data) {
      const frame = Buffer.from(JSON.stringify(data) + '\n');
      if (frame.length > MAX_FRAME + 1) throw Error('MESH_PQC_FRAME_LIMIT');
      return new Promise((resolve, reject) => socket.write(frame, err => err ? reject(err) : resolve()));
    },
  };
}
function codec(me, peer) {
  // This module never implements, forks or negotiates cryptography.
  const api = connectArmorPqcWrap();
  const core = api.createPqcWrapCore({ me, peer });
  return { api, core };
}
const parse = body => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));

export async function exchangeMeshPqc({ me, peer, host, port, payload, timeoutMs = 20_000 }) {
  const { api, core } = codec(me, peer); // before network I/O
  const content = encode(payload);
  const socket = net.createConnection({ host, port });
  const io = channel(socket, timeoutMs);
  const deadline = setTimeout(() => socket.destroy(Error('MESH_PQC_TIMEOUT')), timeoutMs);
  try {
    const hello = await io.read();
    if (hello?.schema !== SCHEMA || !challengeValid(hello.challenge)) throw Error('MESH_PQC_CHALLENGE_INVALID');
    const request = api.sealExchange(core, Buffer.from(JSON.stringify({
      schema: SCHEMA, direction: 'request', challenge: hello.challenge, body: content,
    })));
    await io.write(request.envelope);
    const answer = parse(api.openExchange(core, await io.read(), { expectId: request.id }).body);
    if (answer.schema !== SCHEMA || answer.direction !== 'response' || answer.challenge !== hello.challenge ||
        answer.request_sha256 !== digest(payload)) throw Error('MESH_PQC_RECEIPT_INVALID');
    return { payload: decode(answer.body), receipt: { schema: SCHEMA, requestId: request.id,
      requestSha256: answer.request_sha256, verified: true } };
  } finally { clearTimeout(deadline); socket.destroy(); }
}

/** Owner supplies an existing enrolled peer, explicit bind address and handler.
 * This function does not publish a port or enroll a node on its own. */
export function serveMeshPqc({ me, peer, host = '127.0.0.1', port, onPacket, timeoutMs = 20_000 }) {
  if (typeof onPacket !== 'function') throw Error('MESH_PQC_HANDLER_REQUIRED');
  const { api, core } = codec(me, peer); // before binding
  const sockets = new Set();
  const server = net.createServer(socket => {
    if (sockets.size >= 32) { socket.destroy(); return; }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const io = channel(socket, timeoutMs);
    const deadline = setTimeout(() => socket.destroy(Error('MESH_PQC_TIMEOUT')), timeoutMs);
    void (async () => {
      try {
        const challenge = randomBytes(32).toString('hex');
        await io.write({ schema: SCHEMA, challenge });
        const opened = api.openExchange(core, await io.read());
        const order = parse(opened.body);
        if (order.schema !== SCHEMA || order.direction !== 'request' || order.challenge !== challenge) throw Error('MESH_PQC_CHALLENGE_INVALID');
        const payload = decode(order.body);
        if (socket.destroyed) return;
        const reply = encode(await onPacket(payload));
        const sealed = api.sealExchange(core, Buffer.from(JSON.stringify({ schema: SCHEMA, direction: 'response',
          challenge, request_sha256: digest(payload), body: reply })), { id: opened.id });
        await io.write(sealed.envelope);
        socket.end();
      } catch { socket.destroy(); } // no unsealed error, no handler on failed authentication
      finally { clearTimeout(deadline); }
    })();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({ server, close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((res, rej) => server.close(err => err ? rej(err) : res()));
    } }));
  });
}
