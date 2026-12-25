// A stand-in for the closed engine: only the loopback routes the console uses. It keeps every turn it hears, and what is
// outward waits there as a proposal until it is confirmed, so a test sees where a sentence ended and that nothing was done
// on the way. It judges nothing itself: the test says what waits (`hold`) and what it asks back about (`ask`), as patterns
// posted to /stand-in; GET /stand-in tells what it heard, what waits and what was done. Used by every-way-in.mjs.
import { createServer } from 'node:http';

const port = Number(process.env.SOLOMON_PORT || process.env.PORT || 3001);
const turns = [], done = [], proposals = new Map(), streams = new Set();
let hold = null, ask = null;
const waiting = () => [...proposals.values()].filter((p) => p.status === 'PENDING');

createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const path = req.url.split('?')[0], data = (d, more = {}) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...more, data: d })); };
    let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* an empty body */ }
    const owner = Object.keys(req.headers).some((h) => /nonce/.test(h)), decided = /^\/api\/control\/proposals\/([\w-]+)\/(confirm|cancel)$/.exec(path);
    if (path === '/stand-in') {
      if (req.method === 'POST') { hold = body.hold ? new RegExp(body.hold, 'i') : null; ask = body.ask ? new RegExp(body.ask, 'i') : null; }
      return data({ turns, done, waiting: waiting() });
    }
    if (path === '/api/health') return data({ status: 'ok' });
    if (path === '/api/agent/status') return data({}, { toolCount: 1, providers: [{ providerId: 'mac', state: 'LIVE', toolCount: 1, detail: 'stand-in' }] });
    if (path === '/api/control/status') return data({ enforced: true, principal: { kind: 'operator_typed' } });
    if (path === '/api/control/proposals') return data({ proposals: waiting() });
    if (decided) {
      const p = proposals.get(decided[1]), yes = decided[2] === 'confirm';
      if (!owner || p?.status !== 'PENDING') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"ok":false,"error":"not the owner, or not waiting"}'); }
      p.status = yes ? 'CONFIRMED' : 'CANCELLED'; if (yes) done.push(p.summary);
      return data({ spoken: yes ? `Done: ${p.summary}` : 'Cancelled. Nothing was changed.' });
    }
    if (/\/events$/.test(path)) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: snapshot\ndata: {"proposals":[]}\n\n'); streams.add(res); res.on('close', () => streams.delete(res)); return; }
    if (path !== '/api/conversation/turn') return data({});
    const text = String(body.userText), conversationId = body.conversationId || 'engine-1';
    turns.push({ text, mode: body.mode, conversationId, owner });
    if (hold?.test(text)) {
      const p = { proposalId: `p-${proposals.size + 1}`, status: 'PENDING', riskTier: 'YELLOW', summary: text, requester: { kind: 'operator_typed' }, expiresAt: new Date(Date.now() + 600_000).toISOString() };
      proposals.set(p.proposalId, p);
      return data({ conversationId, spokenResponse: `Waiting for your yes: ${text}`, confirmationRequired: true, controlSurface: { status: 'AWAITING_CONFIRMATION', proposalId: p.proposalId } });
    }
    data({ conversationId, spokenResponse: ask?.test(text) ? 'Do you want me to look that up on the web?' : `ENGINE: ${text}` });
  });
}).listen(port, '127.0.0.1', () => console.log(`Solomon runtime listening on http://127.0.0.1:${port}`));
process.on('SIGTERM', () => process.exit(0));
const console_ = process.ppid; setInterval(() => { if (process.ppid !== console_) process.exit(0); }, 500).unref();   // never outlives a console that was killed
