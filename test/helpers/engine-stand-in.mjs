// A stand-in for the closed engine, for tests of the whole console (whole-console.mjs puts it into an empty Kingmaker.app, where the
// console looks for the real one). It answers the few loopback routes the console needs, and every turn with what it was asked.
import { createServer } from 'node:http';

const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const path = req.url.split('?')[0];
  if (path === '/api/agent/status') return json(res, { ok: true, toolCount: 0, providers: [] });
  if (path === '/api/control/status') return json(res, { ok: true, data: { enforced: true, principal: { kind: 'operator_typed' } } });
  if (path === '/api/control/proposals') return json(res, { ok: true, data: { proposals: [] } });
  if (path.endsWith('events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: snapshot\ndata: {"proposals":[]}\n\n'); return; }
  if (path === '/api/conversation/turn') return json(res, { ok: true, data: { conversationId: 'engine', spokenResponse: `The engine was asked: ${JSON.parse(raw).userText}` } });
  json(res, { ok: true, data: { status: 'ok' } });
}).listen(Number(process.env.SOLOMON_PORT), '127.0.0.1', () => console.log(`Solomon runtime listening on http://127.0.0.1:${process.env.SOLOMON_PORT}`));
process.on('SIGTERM', () => process.exit(0));
// It never outlives the console that started it, not even one that was killed.
const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 500).unref();
