// Sol Ghost as an MCP control surface (stdio, newline-delimited JSON-RPC 2.0).
//
// Any MCP client — Claude, Codex, an IDE — can drive this Mac THROUGH Solomon: ask, plan, and propose
// app actions, which Solomon governs and ghost-os carries out. The client is a local program to Solomon
// (no launch nonce), so every side effect it asks for waits in the owner console for a human yes. There
// is deliberately no approve tool: an agent can never confirm its own proposal.

import { cancelProposal, controlStatus, health, pendingProposals, turn } from './client.mjs';

export const MCP_PROTOCOL_VERSION = '2025-06-18';

export const TOOLS = Object.freeze([
  {
    name: 'solomon_turn',
    description: 'Say something to Solomon on this Mac (a question, or a command like "open Calculator and press 7"). '
      + 'Answers come back grounded or say they are not. App actions are PROPOSED only: they wait for the owner to approve them at the Sol Ghost console. This tool cannot approve anything.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'What to say, in plain words.' },
        conversationId: { type: 'string', description: 'Continue an earlier conversation (from a previous result).' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'solomon_pending',
    description: 'List actions waiting for the owner\'s approval (redacted: a non-owner sees ids, origin, risk tier and status only).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'solomon_cancel',
    description: 'Cancel a pending proposal by id. Cancelling is always allowed; it is the safe direction.',
    inputSchema: { type: 'object', properties: { proposalId: { type: 'string' } }, required: ['proposalId'], additionalProperties: false },
  },
  {
    name: 'solomon_status',
    description: 'Is the Sol Ghost runtime up, and is the control surface armed and enforcing?',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]);

const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });

/** One tool call → MCP result. `deps` is injectable for tests. No call here ever sends the nonce. */
export async function callTool(name, args, { port, fetchImpl } = {}) {
  const opts = fetchImpl ? { fetchImpl } : {};
  switch (name) {
    case 'solomon_turn': {
      const said = String(args?.text ?? '').trim();
      if (!said) return { ...text('text is required'), isError: true };
      const r = await turn(port, { text: said, conversationId: args?.conversationId, ...opts });
      return text({
        spoken: r.spoken,
        conversationId: r.conversationId,
        awaitingOwnerApproval: r.confirmationRequired,
        proposalId: r.proposalId,
        executed: r.executed,
        note: r.confirmationRequired ? 'Proposed. The owner approves or cancels it at the Sol Ghost console; this client cannot.' : undefined,
      });
    }
    case 'solomon_pending': {
      const r = await pendingProposals(port, opts);
      return text(r.json?.data ?? r.json ?? { status: r.status });
    }
    case 'solomon_cancel': {
      const r = await cancelProposal(port, String(args?.proposalId ?? ''), opts);
      return text(r.json?.data ?? { status: r.status });
    }
    case 'solomon_status': {
      const [h, c] = await Promise.all([health(port, opts).catch((e) => ({ error: String(e.message) })), controlStatus(port, opts).catch((e) => ({ error: String(e.message) }))]);
      return text({ health: h.json?.data ?? h, control: c.json?.data ?? c });
    }
    default:
      return { ...text(`unknown tool: ${name}`), isError: true };
  }
}

/** JSON-RPC message → response (or null for notifications). */
export async function handleMessage(msg, deps) {
  const { id, method, params } = msg ?? {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (id === undefined || id === null) return null; // notifications (initialized, cancelled) need no answer
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'sol-ghost', version: deps.version ?? '0.1.0' },
        instructions: 'Solomon on this Mac, governed. You may ask and propose; only the owner approves, at the Sol Ghost console.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      try { return reply(await callTool(params?.name, params?.arguments ?? {}, deps)); } catch (error) {
        return reply({ ...text(`Solomon is not reachable on port ${deps.port}: ${error?.message || error}. Start it with: sol-ghost start`), isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${method}`);
  }
}

export function serveStdio(deps, { input = process.stdin, output = process.stdout } = {}) {
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', async (chunk) => {
    buffer += chunk;
    let cut;
    while ((cut = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`); continue; }
      const res = await handleMessage(msg, deps);
      if (res) output.write(`${JSON.stringify(res)}\n`);
    }
  });
  return new Promise((resolve) => input.once('end', resolve));
}
