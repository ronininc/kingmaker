// STUB ENGINE for the approval-loop serve proof — a labelled test double standing in for the
// TS engine's control surface (the real engine cannot run on this VM). It implements exactly
// the three routes lib/client.mjs speaks, records what it receives (nonce header, challenge),
// and behaves like the real surface: confirm needs the operator nonce (403 without it),
// cancel is open, a confirmed proposal leaves the waiting list and returns its spoken line.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.STUB_ENGINE_PORT || 39931);
const RECEIPTS = process.env.STUB_RECEIPTS || '/tmp/stub-receipts.json';
const proposals = new Map([
  ['prop_demo_1', { proposalId: 'prop_demo_1', status: 'PENDING', summary: 'Send the October invoice to Orosolu', riskTier: 'high', challenge: 'send it', requester: { kind: 'mcp_tool' } }],
  ['prop_demo_2', { proposalId: 'prop_demo_2', status: 'PENDING', summary: 'Open the CRM dock for Mia', riskTier: 'medium', requester: { kind: 'operator_voice' } }],
]);
const receipts = [];
const save = () => writeFileSync(RECEIPTS, JSON.stringify(receipts, null, 2));

createServer((req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const parsed = body ? JSON.parse(body) : {};
    const nonce = req.headers['x-solomon-desktop-nonce'] || null;
    if (req.method === 'GET' && req.url === '/api/control/proposals') {
      receipts.push({ route: 'list', nonce: nonce ? 'present' : 'absent' }); save();
      return json(200, { ok: true, data: { proposals: [...proposals.values()] } });
    }
    const m = /^\/api\/control\/proposals\/([^/]+)\/(confirm|cancel)$/.exec(req.url || '');
    if (req.method === 'POST' && m) {
      const [, id, action] = m;
      receipts.push({ route: action, id, nonce: nonce ? 'present' : 'absent', typedChallenge: parsed.typedChallenge ?? null }); save();
      if (!proposals.has(id)) return json(404, { ok: false, error: 'no_such_proposal' });
      if (action === 'confirm' && !nonce) return json(403, { ok: false, error: 'operator_principal_required' });
      proposals.delete(id);
      return json(200, { ok: true, data: { spoken: action === 'confirm' ? 'Done — the invoice was sent.' : 'Cancelled. Nothing was changed.' } });
    }
    return json(404, { ok: false, error: 'not_found' });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`stub engine on ${PORT}`));
