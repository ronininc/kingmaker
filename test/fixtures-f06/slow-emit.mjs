// slow-emit — F-06c probe program: emits one ordinary frame to the
// peer label 'f06peer', then exits immediately. The emission's
// daemon-to-daemon registration is slow (the battery's peer socket
// never answers, so the registration RPC runs to its 5 s timeout),
// which leaves the frame IN FLIGHT when the cell exits and the
// daemon starts its egress drain — with a test-shortened drain cap,
// the drain expires over unfinished work.
import net from 'node:net';
import crypto from 'node:crypto';

const SOCK = process.env.SA_EGRESS;
if (!SOCK) { console.error('SA_EGRESS not set'); process.exit(2); }
const to = 'f06peer';

function frame(header, payload) {
  const h = Buffer.from(JSON.stringify({ ...header, bytes: payload.length }), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length, 0);
  return Buffer.concat([len, h, payload]);
}

const digest = crypto.createHash('sha256').update('slow-emit f06c').digest('hex');
await new Promise((resolve, reject) => {
  const c = net.connect(SOCK);
  c.on('connect', () => c.write(frame({ kind: 'emit', to }, Buffer.from(digest, 'utf8')), () => { c.end(); resolve(); }));
  c.on('error', reject);
});
process.exit(0);
