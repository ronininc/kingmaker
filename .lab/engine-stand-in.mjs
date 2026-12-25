// A stand-in for the closed engine: the few loopback answers the console needs to come up, and a plain reply to a turn.
// whole-console.mjs copies it to where an app keeps the engine's launcher; the console starts it like the real one.
import { createServer } from 'node:http';

const port = Number(process.env.SOLOMON_PORT || process.env.PORT), parent = process.ppid;
const DATA = {
  '/api/health': { status: 'ok' },
  '/api/control/status': { enforced: true, principal: { kind: 'operator_typed' } },
  '/api/control/proposals': { proposals: [] },
};
createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const path = req.url.split('?')[0];
    if (/events$/.test(path)) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: snapshot\ndata: {"proposals":[]}\n\n'); return; }
    let asked = {}; try { asked = JSON.parse(body || '{}'); } catch { /* no body */ }
    const data = path === '/api/conversation/turn' ? { conversationId: 'stand-in', spokenResponse: `The engine got: ${asked.userText}` } : DATA[path] ?? {};
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, data }));
  });
}).listen(port, '127.0.0.1', () => console.log(`Solomon runtime listening on http://127.0.0.1:${port}`));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 1_000);   // never outlives the console that started it
