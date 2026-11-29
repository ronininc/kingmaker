// Open JEV's local seat interface. A live adapter binds its own seat socket.
// No subprocess launch, remote destination, or CRM dependency is involved.
import { createConnection, createServer } from 'node:net';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const NAMES = new Set(['muse', 'claude', 'codex', 'grok']);
const LIMIT = 32_768;

function endpoint(state, seat) {
  if (!NAMES.has(seat)) throw Error('OPEN_JEV_SEAT_UNKNOWN');
  const dir = join(state, 'jev-seats');
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const meta = lstatSync(dir);
  if (!meta.isDirectory() || meta.uid !== process.getuid() || (meta.mode & 0o077)) {
    throw Error('OPEN_JEV_SEAT_DIRECTORY_UNSAFE');
  }
  return join(dir, seat + '.sock');
}

function receive(socket, done) {
  let bytes = Buffer.alloc(0);
  socket.setTimeout(15_000, () => socket.destroy());
  socket.on('data', part => {
    if (bytes.length + part.length > LIMIT) return socket.destroy();
    bytes = Buffer.concat([bytes, part]);
    const newline = bytes.indexOf(10);
    if (newline < 0) return;
    socket.removeAllListeners('data');
    try { done(JSON.parse(bytes.subarray(0, newline).toString('utf8'))); }
    catch { socket.destroy(); }
  });
}

export function openJevSeatInvocation(text) {
  const match = /^(?:\/(muse|claude|codex|grok)(?=\s|$)|(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:use|ask|invoke)\s+(muse|claude|codex|grok)(?=[\s,:?!.]|$))[\s,:]*(.*)$/is.exec(text.trim());
  if (!match) return null;
  return { seat: (match[1] ?? match[2]).toLowerCase(), request: match[1] ? match[3].trim() || text.trim() : text.trim() };
}

export async function registerOpenJevSeat({ state, seat, answer }) {
  const path = endpoint(state, seat);
  const server = createServer(socket => {
    socket.on('error', () => {});
    receive(socket, request => {
      if (request?.seat !== seat || typeof request.id !== 'string'
          || typeof request.request !== 'string' || !request.request.trim()) return socket.destroy();
      Promise.resolve().then(() => answer(request.request)).then(text => {
        if (typeof text !== 'string' || !text.trim()) return socket.destroy();
        const reply = JSON.stringify({ id: request.id, seat, answer: text });
        if (Buffer.byteLength(reply) >= LIMIT) return socket.destroy();
        socket.end(reply + '\n');
      }).catch(() => socket.destroy());
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  try { chmodSync(path, 0o600); }
  catch (error) { server.close(); throw error; }
  return server;
}

export async function dispatchOpenJevSeat({ state, seat, request }) {
  if (typeof request !== 'string' || !request.trim() || Buffer.byteLength(request) > 8000) throw Error('OPEN_JEV_REQUEST_INVALID');
  const path = endpoint(state, seat);
  const unbound = () => ({ state: 'unbound', seat, bindingStep:
    `Open JEV has no ${seat} seat bound. Start its local adapter with registerOpenJevSeat for ${seat}.` });
  let meta;
  try { meta = lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') return unbound(); throw error; }
  if (!meta.isSocket() || meta.uid !== process.getuid() || (meta.mode & 0o077)) {
    throw Error('OPEN_JEV_SEAT_SOCKET_UNSAFE');
  }
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve(unbound());
      else reject(error);
    });
    socket.once('close', () => reject(Error('OPEN_JEV_SEAT_NO_RECEIPT')));
    receive(socket, reply => {
      if (reply?.id !== id || reply.seat !== seat || typeof reply.answer !== 'string' || !reply.answer.trim()) {
        return socket.destroy();
      }
      resolve({ state: 'answered', id, seat, answer: reply.answer });
      socket.destroy();
    });
    socket.once('connect', () => socket.write(JSON.stringify({ id, seat, request }) + '\n'));
  });
}
