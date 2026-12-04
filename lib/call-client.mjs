// lib/call-client.mjs — K Office: the office-side call client (docs/AUTONOMY-LOOP-SPEC.md §5, gap 5).
// The last leg of the route Robbie named (2026-10-28): bot → K Office → Kingmaker → CALL → Robbie's
// PWA, over the Headscale mesh. The bridge (lib/call-bridge.mjs) assembles the call record; this
// client delivers it to a call-transport endpoint and brings the owner's answers home to the bridge
// for write-back. The named shape for the endpoint is the CRM's Seeker call transport — a POST to
// /api/seeker/call-transport/ presenting the batch, consent recorded in-system, the workflow resumes
// (the CRM modules' internals are NOT ESTABLISHED from the captures; this client speaks to the
// PATTERN, through configuration, and to nothing else by default).
//
// The rules baked in here, none of them optional:
//   • The client speaks only under a call token. It verifies its seat token against the office store
//     for the call:present capability before it will present anything — Kingmaker-minted, scoped,
//     revocable, exactly like every other token in this office. call:present presents and asks; it
//     executes nothing, and no *:execute capability can exist for it to hold (minting one throws).
//   • HTTP is a seam, never a hardcode. The transport is injected: ({ method, url, headers, body })
//     → { status, json }. The default transport is plain fetch to the configured endpoint; tests
//     inject a local fake receiver. The office places NO real call anywhere in this module's tests,
//     and the client has no endpoint until one is configured.
//   • Answers come back two ways, both landing in the same write-back (bridge applyAnswers):
//       – synchronously: the POST's response carries { answers: [...] }, applied at once.
//       – asynchronously: the POST's response carries { receipt }, and the answers arrive later —
//         either the transport polls (client.poll: GET <endpoint>/<receipt>) or the receiving side
//         calls back into client.deliverAnswers(recordId, answers). One seam, two doors, one relay.
//   • A call that reaches nobody is not a lost call. An unanswered response (no answers) or a failed
//     delivery re-queues the record with its 3-hour re-call timestamp (bridge markCallUnanswered) —
//     the items wait in the record, and the floor never stopped for any of it.
//   • A suppressed record (a Phase C buy) is never presented: the client returns the refusal plainly.
//     The call retired; receipts accumulate silently (Addendum 2).
//
// The wire shape the client POSTs (and a receiver must answer):
//   → { schema: 'kingmaker.k-office/call/1', call, kind, script, items: [{ proposal, class, summary, options }] }
//   ← { answers: [{ proposal, verdict, decision?, note? }] }        — answered on the call
//   ← { receipt: '<id>' }                                            — accepted; answers follow async
//   ← { answers: [] }                                                — nobody answered; re-call in 3h

import {
  applyAnswers, getCallRecord, markCallPresented, markCallUnanswered, renderCallScript, saveCallRecord,
} from './call-bridge.mjs';

/** The capability a call token must hold. Kingmaker mints it (the CRM desk — the Seeker floor —
 *  carries it in its scope); it is a presenting scope, never an execute scope. */
export const CALL_PRESENT_CAPABILITY = 'call:present';

export const K_OFFICE_CALL_WIRE_SCHEMA = 'kingmaker.k-office/call/1';

/** The default transport: plain fetch, JSON in and out. Used only when an endpoint is configured
 *  and no transport is injected. */
const fetchTransport = async ({ method, url, headers, body }) => {
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* a bodyless answer is still an answer */ }
  return { status: res.status, json };
};

/**
 * Create the call client. `store` is the office store (token verification + the records' home);
 * `token` is a Kingmaker-minted seat token holding call:present — verified HERE, at construction,
 * and again inside the store's own rules whenever it expires or is revoked the client fails closed
 * on its next present(). `endpoint` is the call-transport URL (the CRM pattern's shape:
 * https://<crm>/api/seeker/call-transport). `transport` is the injected HTTP seam (tests: a fake).
 */
export function createCallClient({ store, token, endpoint, transport = fetchTransport, now = Date.now } = {}) {
  if (!store || typeof store.verify !== 'function') throw new Error('createCallClient needs an office store');
  if (typeof endpoint !== 'string' || !endpoint) throw new Error('the call client needs a call-transport endpoint');
  if (typeof transport !== 'function') throw new Error('the call client\'s transport is an injected function');
  const v = store.verify(token, { capability: CALL_PRESENT_CAPABILITY });
  if (!v.ok) throw new Error(`call client refuses its token: ${v.reason}`);

  const headers = () => ({ 'content-type': 'application/json', authorization: `Bearer ${token}` });

  const requeueAfterFailure = (record, reason) => {
    const requeued = markCallUnanswered(store, record.id, { now });
    store.ledger({ type: 'call-present-failed', call: record.id, kind: record.kind, reason });
    return { ok: false, state: requeued.state, recallAt: requeued.recallAt, reason };
  };

  /**
   * Present one call record: mark it presented, POST the speakable batch, and settle it by what
   * comes back — answers applied through the bridge, a receipt parked for poll/callback, or an
   * unanswered/failed call re-queued for its 3-hour re-call. Returns a result describing the state
   * the record landed in; it never throws for a transport outcome (only for a record that does not
   * exist, is already answered, or is suppressed by phase).
   */
  async function present(id) {
    const record = getCallRecord(store, id);
    if (!record) throw new Error(`unknown call record: ${id}`);
    if (record.suppressed) return { ok: false, state: record.state, reason: record.suppressed };
    if (record.state === 'answered') return { ok: false, state: 'answered', reason: 'call already answered' };
    if (record.state === 'presented' && record.receipt) {
      return { ok: false, state: 'presented', reason: 'call already presented; awaiting answers — poll or await the callback' };
    }
    markCallPresented(store, id, { now });
    const pending = record.items.filter((i) => !i.answer);
    const body = {
      schema: K_OFFICE_CALL_WIRE_SCHEMA,
      call: record.id,
      kind: record.kind,
      script: renderCallScript(record),
      items: pending.map((i) => ({ proposal: i.proposal, class: i.class, summary: i.summary, options: [...i.options] })),
    };
    let res;
    try {
      res = await transport({ method: 'POST', url: endpoint, headers: headers(), body });
    } catch (err) {
      return requeueAfterFailure(record, `transport error: ${err.message}`);
    }
    if (!res || typeof res.status !== 'number' || res.status >= 400) {
      return requeueAfterFailure(record, `call transport answered status ${res?.status ?? 'none'}`);
    }
    const json = res.json ?? {};
    if (Array.isArray(json.answers)) {
      if (!json.answers.length) {
        const requeued = markCallUnanswered(store, id, { now });
        return { ok: true, state: requeued.state, recallAt: requeued.recallAt, reason: 'unanswered' };
      }
      const settled = applyAnswers(store, id, json.answers, { now });
      return { ok: true, state: settled.state, record: settled };
    }
    if (typeof json.receipt === 'string' && json.receipt) {
      const parked = getCallRecord(store, id);
      parked.receipt = json.receipt;
      saveCallRecord(store, parked);
      return { ok: true, state: 'presented', receipt: json.receipt };
    }
    return requeueAfterFailure(record, 'call transport answered with neither answers nor a receipt');
  }

  /**
   * Poll the transport for a presented call's async answers: GET <endpoint>/<receipt>. Answers,
   * when they exist, apply through the same bridge write-back as a synchronous answer. No answers
   * yet is a normal state, reported plainly.
   */
  async function poll(id) {
    const record = getCallRecord(store, id);
    if (!record) throw new Error(`unknown call record: ${id}`);
    if (!record.receipt) return { ok: false, state: record.state, reason: 'call has no receipt to poll' };
    const url = record.receipt.startsWith('http') ? record.receipt : `${endpoint.replace(/\/$/, '')}/${encodeURIComponent(record.receipt)}`;
    let res;
    try {
      res = await transport({ method: 'GET', url, headers: headers() });
    } catch (err) {
      return { ok: false, state: record.state, reason: `transport error: ${err.message}` };
    }
    if (!res || res.status >= 400) return { ok: false, state: record.state, reason: `call transport answered status ${res?.status ?? 'none'}` };
    const answers = res.json?.answers;
    if (Array.isArray(answers) && answers.length) {
      const settled = applyAnswers(store, id, answers, { now });
      return { ok: true, state: settled.state, record: settled };
    }
    return { ok: true, state: 'presented', reason: 'no answers yet' };
  }

  /**
   * The callback door of the async seam: a receiving side that took the owner's answers out of band
   * (the PWA posting them back, the CRM transport's own callback) hands them here. Same write-back,
   * same relays — the door it arrived by changes nothing about where an answer lands.
   */
  function deliverAnswers(id, answers) {
    const record = getCallRecord(store, id);
    if (!record) throw new Error(`unknown call record: ${id}`);
    const settled = applyAnswers(store, id, answers, { now });
    return { ok: true, state: settled.state, record: settled };
  }

  return Object.freeze({ present, poll, deliverAnswers, seat: v.claims.seat, capability: CALL_PRESENT_CAPABILITY });
}
