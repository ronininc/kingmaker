// The governed HTTP surface Sol Ghost speaks to. Every call is loopback; authority comes only from the
// headers the caller passes (the owner console adds the launch nonce, nothing else does).

export function baseUrl(port) {
  return `http://127.0.0.1:${port}`;
}

async function call(port, path, { method = 'GET', body, headers = {}, timeoutMs = 60_000, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${baseUrl(port)}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

/** One governed turn. Returns the fields a voice/console surface needs; `raw` keeps the rest. */
export async function turn(port, { text, conversationId, mode = 'text', headers, fetchImpl, timeoutMs = 90_000 }) {
  const body = { userText: text, mode, tenantId: 'primary', ...(conversationId ? { conversationId, sessionId: conversationId } : {}) };
  const r = await call(port, '/api/conversation/turn', { method: 'POST', body, headers, fetchImpl, timeoutMs });
  const d = r.json?.data ?? {};
  return {
    ok: r.ok && Boolean(r.json?.data),
    status: r.status,
    conversationId: d.conversationId ?? conversationId ?? null,
    spoken: String(d.spokenResponse || d.solomonResponse || r.json?.message || '').trim(),
    confirmationRequired: d.confirmationRequired === true,
    proposalId: d.controlSurface?.status === 'AWAITING_CONFIRMATION' ? d.controlSurface.proposalId ?? null : null,
    route: d.workflowRoute ?? d.route ?? null,
    executed: d.dispatchExecuted === true,
    raw: r.json,
  };
}

export const agentStatus = (port, opts) => call(port, '/api/agent/status', { timeoutMs: 45_000, ...opts });
export const health = (port, opts) => call(port, '/api/health', { timeoutMs: 5_000, ...opts });
export const controlStatus = (port, opts) => call(port, '/api/control/status', { timeoutMs: 5_000, ...opts });
export const pendingProposals = (port, opts) => call(port, '/api/control/proposals', { timeoutMs: 10_000, ...opts });
export const confirmProposal = (port, id, { typedChallenge, headers, fetchImpl } = {}) =>
  call(port, `/api/control/proposals/${encodeURIComponent(id)}/confirm`, { method: 'POST', body: typedChallenge ? { typedChallenge } : {}, headers, fetchImpl });
export const cancelProposal = (port, id, opts = {}) =>
  call(port, `/api/control/proposals/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {}, ...opts });

/**
 * The control-surface event stream (SSE). Calls onEvent({type, data}) per frame; resolves when the
 * stream ends. Event-driven: the console refreshes pending proposals when the server says so.
 */
export async function streamControlEvents(port, { headers = {}, onEvent, signal, fetchImpl = fetch }) {
  const res = await fetchImpl(`${baseUrl(port)}/api/control/events?tenantId=primary`, { headers: { accept: 'text/event-stream', ...headers }, signal });
  if (!res.ok || !res.body) throw new Error(`control events HTTP ${res.status}`);
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const parsed = parseSseFrame(frame);
      if (parsed) onEvent(parsed);
    }
  }
}

/** Pure: one SSE frame → {type, data} (comments/heartbeats → null). */
export function parseSseFrame(frame) {
  let type = 'message';
  const data = [];
  for (const line of String(frame).split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  const text = data.join('\n');
  try { return { type, data: JSON.parse(text) }; } catch { return { type, data: text }; }
}
