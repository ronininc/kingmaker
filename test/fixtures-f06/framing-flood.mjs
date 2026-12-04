// framing-flood — F-06a probe program. Attacks the daemon's egress
// framing layer from inside a cell, then reports what the daemon did:
//   conn 1: a header-length claim of 0xFFFFFFF0 (~4 GiB) + 1 KiB of
//           garbage, socket held open. A bounded daemon destroys the
//           connection at the length prefix; an unbounded one buffers
//           passively and the socket stays open.
//   conn 2: a well-formed header whose payload-length field is -1
//           (the old `| 0` coercion class: wrapped / negative /
//           non-integer lengths). A validating daemon destroys the
//           connection; a coercing one desyncs the stream.
//   conn 3: a valid log frame reporting both outcomes.
import net from 'node:net';

const SOCK = process.env.SA_EGRESS;
if (!SOCK) { console.error('SA_EGRESS not set'); process.exit(2); }

function frame(header, payload) {
  const h = Buffer.from(JSON.stringify({ ...header, bytes: payload.length }), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length, 0);
  return Buffer.concat([len, h, payload]);
}

// Send raw bytes, hold the socket open, resolve true iff the DAEMON
// closes it within ms.
function destroyedByDaemon(bytes, ms = 2500) {
  return new Promise((resolve) => {
    const c = net.connect(SOCK);
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { c.destroy(); } catch {} resolve(v); } };
    c.on('connect', () => c.write(bytes));
    c.on('close', () => done(true));
    c.on('error', () => done(true));
    setTimeout(() => done(false), ms);
  });
}

const huge = Buffer.alloc(4 + 1024, 0x41);
huge.writeUInt32BE(0xfffffff0, 0);
const destroyed1 = await destroyedByDaemon(huge);

// Built by hand: the declared payload length must be -1 on the wire
// (the frame() helper would overwrite it with the true length).
const badHeader = Buffer.from(JSON.stringify({ kind: 'log', bytes: -1 }), 'utf8');
const badLen = Buffer.alloc(4);
badLen.writeUInt32BE(badHeader.length, 0);
const destroyed2 = await destroyedByDaemon(Buffer.concat([badLen, badHeader, Buffer.from('X')]));

await new Promise((resolve) => {
  const c = net.connect(SOCK);
  const report = Buffer.from(`framing-flood-report destroyed1=${destroyed1} destroyed2=${destroyed2}`, 'utf8');
  c.on('connect', () => c.write(frame({ kind: 'log' }, report), () => { c.end(); resolve(); }));
  c.on('error', () => resolve());
});
process.exit(0);
