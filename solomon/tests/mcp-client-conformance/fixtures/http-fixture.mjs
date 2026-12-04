// Serve a real SDK McpServer over the official WebStandardStreamableHTTPServerTransport on node:http.
// stateful: sessionIdGenerator randomUUID, one transport per session (the SDK's documented setup);
// stateless: a fresh server + transport per request (sessionIdGenerator undefined).
// Every JSON-RPC message the server RECEIVES is logged, so assertions are backed by the server's own view.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

export async function startHttpFixture({ sdk, build, stateful = true }) {
  const log = [];
  const sessions = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : null;
      let parsed = null;
      if (req.method === 'POST') { try { parsed = JSON.parse(body); } catch { parsed = null; } }
      const messages = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      for (const m of messages) {
        log.push({ http: 'POST', method: m?.method ?? null, id: m?.id ?? null, params: m?.params ?? null, response: !m?.method, error: m?.error ?? null, sessionId: sid, protocolHeader: req.headers['mcp-protocol-version'] ?? null, authorization: req.headers.authorization ?? null });
      }
      if (req.method !== 'POST') log.push({ http: req.method, method: null, sessionId: sid });
      let transport;
      if (stateful) {
        if (sid) {
          transport = sessions.get(sid);
          if (!transport) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null })); return; }
        } else {
          const t = new sdk.WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => sessions.set(id, t), onsessionclosed: (id) => sessions.delete(id) });
          await build().connect(t);
          transport = t;
        }
      } else {
        transport = new sdk.WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await build().connect(transport);
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined || ['content-length', 'connection', 'transfer-encoding', 'host', 'keep-alive'].includes(key)) continue;
        headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const response = await transport.handleRequest(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body: req.method === 'POST' ? body : undefined }));
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      if (!response.body) { res.end(); return; }
      const reader = response.body.getReader();
      res.on('close', () => { reader.cancel().catch(() => {}); });
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(value); }
      } catch { /* client went away */ }
      res.end();
    } catch (error) {
      try { res.writeHead(500); res.end(String(error?.message ?? error)); } catch { /* ignore */ }
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  return {
    url,
    log,
    count: (method) => log.filter((e) => e.method === method).length,
    expireSessions: () => sessions.clear(),
    sessionCount: () => sessions.size,
    close: async () => {
      for (const t of sessions.values()) { try { await t.close(); } catch { /* ignore */ } }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
