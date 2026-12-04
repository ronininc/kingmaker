// light-runtime/ask.mjs — THE ASK PATH of the light runtime (v2, Robbie's ruling 2026-10-28):
// the browser window is a SECONDARY RUNTIME, not a read-only wall. An ask typed in the window is
// routed by the SAME lane router the bar and the CLI use (lib/fast-route.mjs routeLane — rules,
// reflex, generative router, the head+tail routingView and the long-guard that escalates a long
// local-lane verdict to the governed brain), and then runs on a SEAT:
//
//   browser — an in-tab engine seat registered with this router (light-runtime/seat/seat.mjs:
//             a GGUF model executing in the tab via wllama/WebGPU-or-Wasm). Only the 'write'
//             lane may take it: the write lane is the one lane that leaves the governed brain,
//             and a tab can only write text — a misroute can do nothing on this machine.
//   native  — the FALLBACK seat: the running Kingmaker's job inbox (lib/job-inbox.mjs), the
//             exact typed-turn door `kingmaker job` uses — same bar guard, same governed brain,
//             same approval gates. 'act' / 'open' / 'image' / 'lookup' always land here, and so
//             does every 'write' when no browser seat is ready.
//
// Propose-only is inherited, never re-decided here: jobRefusal (lib/job-inbox.mjs) runs before
// routing, so a decision word or a bar/console command is refused exactly as a job is. Anything
// an ask sets in motion still waits for the owner's own word — given at the bar, or in this
// window's Approvals section (light-runtime/proposals.mjs), which speaks the engine's control
// surface as the owner. The job inbox itself still can never approve anything.
//
// Diagnostics are evidence, not decoration: lane + decider from routeLane itself; timings from
// the job's own stamps; token counts and decode rate from the token meter's log
// (lib/token-meter.mjs's file) over the ask's own window — calls the meter did not record read
// as nulls and render UNMEASURED. A browser seat's numbers are its own self-report and are
// labelled with that source, the spec's seat rule (kingmaker-browser-runtime-spec.md).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { routeLane } from '../lib/fast-route.mjs';
import { jobRefusal, findInbox, submitJob, getJob } from '../lib/job-inbox.mjs';
import { callsFile } from '../lib/token-meter.mjs';
import { isGuardrailHeldAnswer } from './proposals.mjs';

export const ASK_SCHEMA = 'kingmaker.light-ask/1';
const KEEP_ASKS = 50;
const SEAT_FRESH_MS = 20_000;   // a seat that has not polled/heartbeat in this long is not ready

/**
 * The ask capability's tool definition — name, purpose, JSON schema — defined ONCE here and
 * registered with the MCP tool-calling layer in lib/mcp.mjs in the same pass (tool-wiring
 * doctrine, the K_OFFICE_TOOL precedent in lib/k-office.mjs). NOT adopted into the governed
 * brain's own manifest (solomon/server/src/runtime/brain-tools.ts) — with a reason, recorded in
 * LIGHT-RUNTIME-V2-REPORT.md: the local brain IS the engine an ask routes to; a tool that lets
 * it submit asks to itself is a recursion door, not a capability. External brains reach this
 * tool through MCP, which is their tool-calling layer.
 */
export const LIGHT_ASK_TOOL = Object.freeze({
  name: 'kingmaker_light_ask',
  description: 'Ask Kingmaker a question through its light runtime (the browser evidence wall) and get the governed answer '
    + 'back WITH its diagnostics: the lane the router chose, which seat answered (an in-tab browser engine seat for a '
    + 'write-lane ask, else the native engine through its job inbox), the model, timings and token counts the token '
    + 'meter recorded. Propose-only, exactly like a typed bar turn: decisions ("yes", "approve", "cancel"…) and '
    + 'bar/console commands are refused, and anything an ask sets in motion waits for the owner at the bar. '
    + 'Unmeasured diagnostics come back null — never invented.',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The question or instruction, in plain words.' },
      waitSeconds: { type: 'number', description: 'How long to wait for the answer before returning the ask id and its state. Default 120, max 600.' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  annotations: { title: 'Ask Kingmaker (light runtime, propose-only)', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
});

/** The meter's records inside one ask's window [fromMs, toMs]: the calls this ask can honestly
 *  claim. Rates come from the records' own durations (evalNs / promptNs), never from wall time. */
export function meterWindow(stateDir, fromMs, toMs, { now = new Date() } = {}) {
  const out = { calls: [], prompt: null, generated: null, decodeTokS: null, prefillTokS: null };
  if (!stateDir || !Number.isFinite(fromMs)) return out;
  const f = callsFile(stateDir, now);
  if (!existsSync(f)) return out;
  let prompt = 0, generated = 0, evalNs = 0, promptNs = 0, seen = false;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || at < fromMs || (Number.isFinite(toMs) && at > toMs)) continue;
    seen = true;
    out.calls.push({ lane: r.lane ?? null, kind: r.kind ?? null, model: r.model ?? null, provider: r.provider ?? null, prompt: r.prompt ?? null, generated: r.generated ?? null, outcome: r.outcome ?? null });
    if (typeof r.prompt === 'number') prompt += r.prompt;
    if (typeof r.generated === 'number') generated += r.generated;
    if (typeof r.evalNs === 'number') evalNs += r.evalNs;
    if (typeof r.promptNs === 'number') promptNs += r.promptNs;
  }
  if (!seen) return out;
  out.prompt = prompt; out.generated = generated;
  out.decodeTokS = evalNs > 0 && generated > 0 ? Math.round((generated / (evalNs / 1e9)) * 10) / 10 : null;
  out.prefillTokS = promptNs > 0 && prompt > 0 ? Math.round((prompt / (promptNs / 1e9)) * 10) / 10 : null;
  return out;
}

const newId = (p) => `${p}_${randomBytes(9).toString('base64url')}`;

/**
 * The ask router: one instance per light server. Every seam is injectable for tests —
 *   route(text)      → routeLane's verdict (default: the real lib/fast-route.mjs routeLane)
 *   native           → { available(), submit(text, conversation), get(jobId) } over the job
 *                      inbox (default: lib/job-inbox.mjs against engineStateDir)
 *   meterWindowFor   → (fromMs, toMs) diagnostics (default: meterWindow over engineStateDir)
 */
export function createAskRouter({ engineStateDir = null, route = null, native = null, meterWindowFor = null, now = () => Date.now() } = {}) {
  const routeImpl = route ?? ((text) => routeLane(text));
  const nativeImpl = native ?? {
    available: () => Boolean(engineStateDir && findInbox(engineStateDir)),
    submit: (text, conversation) => submitJob({ state: engineStateDir, text, conversation }),
    get: (id) => getJob({ state: engineStateDir, id }),
  };
  const meterFor = meterWindowFor ?? ((fromMs, toMs) => meterWindow(engineStateDir, fromMs, toMs));
  const seats = new Map();   // seatId → { token, label, capabilities, lastSeenMs, busyAskId }
  const asks = new Map();    // id → record (insertion order = submission order)

  const seatReady = (s) => s && !s.busyAskId && now() - s.lastSeenMs <= SEAT_FRESH_MS;
  const anySeatReady = () => [...seats.values()].some(seatReady);

  function registerSeat({ label = 'browser seat', capabilities = {} } = {}) {
    const seatId = newId('seat');
    const token = randomBytes(24).toString('base64url');
    seats.set(seatId, { token, label: String(label).slice(0, 80), capabilities, lastSeenMs: now(), busyAskId: null });
    return { seatId, token };
  }
  function seatAuth(seatId, token) {
    const s = seats.get(seatId);
    return s && token && s.token === token ? s : null;
  }
  function seatStatus() {
    return [...seats.entries()].map(([seatId, s]) => ({
      seatId, label: s.label, capabilities: s.capabilities,
      state: s.busyAskId ? 'busy' : (now() - s.lastSeenMs <= SEAT_FRESH_MS ? 'ready' : 'stale'),
      busyAskId: s.busyAskId,
    }));
  }

  /** Hand the seat its next queued browser ask, or null. Marks it running + the seat busy. */
  function seatPoll(seatId, token) {
    const s = seatAuth(seatId, token);
    if (!s) return { ok: false, error: 'SEAT_AUTH' };
    s.lastSeenMs = now();
    if (s.busyAskId) return { ok: true, ask: null };
    for (const a of asks.values()) {
      if (a.seat === 'browser' && a.state === 'queued') {
        a.state = 'running'; a.startedAtMs = now(); s.busyAskId = a.id;
        return { ok: true, ask: { id: a.id, text: a.text } };
      }
    }
    return { ok: true, ask: null };
  }

  /** A seat reports an ask's outcome. Its diagnostics ride as a self-report, labelled as such. */
  function seatResult(seatId, token, askId, { answer = null, diagnostics = null, error = null } = {}) {
    const s = seatAuth(seatId, token);
    if (!s) return { ok: false, error: 'SEAT_AUTH' };
    const a = asks.get(askId);
    if (!a || a.seat !== 'browser') return { ok: false, error: 'NO_SUCH_ASK' };
    s.lastSeenMs = now();
    if (s.busyAskId === askId) s.busyAskId = null;
    a.endedAtMs = now();
    if (error) { a.state = 'failed'; a.error = String(error).slice(0, 300); }
    else {
      a.state = 'done'; a.answer = [String(answer ?? '')];
      a.diagnostics = { ...(a.diagnostics ?? {}), ...(diagnostics ?? {}), source: 'browser seat self-report' };
    }
    return { ok: true, view: view(a) };
  }

  /** Route one ask and place it on a seat. Throws { code } with jobRefusal's codes, unchanged. */
  async function submitAsk(text, { conversation = null } = {}) {
    const why = jobRefusal(typeof text === 'string' ? text : '');
    if (why) { const e = new Error(why); e.code = why; throw e; }
    const t = text.trim();
    const verdict = await routeImpl(t);
    const rec = {
      id: newId('ask'), text: t, conversation: conversation || null,
      lane: verdict?.lane ?? null, by: verdict?.by ?? null, routeMs: verdict?.ms ?? null,
      seat: null, state: 'queued', submittedAtMs: now(), startedAtMs: null, endedAtMs: null,
      nativeJobId: null, answer: null, error: null, diagnostics: null, meterSettled: false,
    };
    asks.set(rec.id, rec);
    while (asks.size > KEEP_ASKS) asks.delete(asks.keys().next().value);
    // THE SEAT RULE: only the write lane may leave the governed brain for a tab, and only
    // when a browser seat is actually ready. Everything else — and every refusal of the
    // seat — takes the native fallback, where the governed brain reads the full text itself.
    if (rec.lane === 'write' && anySeatReady()) {
      rec.seat = 'browser';
      return view(rec);
    }
    rec.seat = 'native';
    if (!nativeImpl.available()) {
      rec.state = 'failed'; rec.endedAtMs = now();
      rec.error = 'ENGINE_NOT_RUNNING';
      rec.errorHint = 'The Kingmaker engine is not running, and no browser seat can take this lane. Start it with: kingmaker start';
      return view(rec);
    }
    try {
      const j = await nativeImpl.submit(t, conversation || undefined);
      rec.nativeJobId = j.id;
      rec.state = 'running';
    } catch (e) {
      rec.state = 'failed'; rec.endedAtMs = now();
      rec.error = e?.code || String(e?.message || e).slice(0, 200);
    }
    return view(rec);
  }

  /** The ask's current view; a native ask is refreshed from the inbox and, once done, its
   *  meter-window diagnostics are attached once (the settle the inbox itself waits for). */
  async function getAsk(id) {
    const a = asks.get(id);
    if (!a) return null;
    if (a.seat === 'native' && a.nativeJobId && (a.state === 'running' || a.state === 'queued')) {
      try {
        const j = await nativeImpl.get(a.nativeJobId);
        if (j?.ok) {
          if (j.startedMs != null) a.startedAtMs = j.startedMs;
          if (j.state === 'done') {
            a.state = 'done'; a.endedAtMs = j.endedMs ?? now();
            a.answer = Array.isArray(j.answer) ? j.answer : [];
          } else if (j.state === 'queued') a.state = 'queued';
          else a.state = 'running';
        }
      } catch { /* a lost poll is not a failed ask; the next poll reads the truth again */ }
    }
    if (a.state === 'done' && a.seat === 'native' && !a.meterSettled) {
      a.meterSettled = true;
      const m = meterFor(a.submittedAtMs - 250, (a.endedAtMs ?? now()) + 250);
      a.diagnostics = {
        ...(a.diagnostics ?? {}),
        models: [...new Set(m.calls.map((c) => c.model).filter(Boolean))],
        meterCalls: m.calls,
        promptTokens: m.prompt, generatedTokens: m.generated,
        decodeTokS: m.decodeTokS, prefillTokS: m.prefillTokS,
        source: m.calls.length ? 'token meter log, this ask\u2019s window' : 'token meter log: no calls recorded in this ask\u2019s window',
      };
    }
    return view(a);
  }

  function view(a) {
    const queueMs = a.startedAtMs != null ? a.startedAtMs - a.submittedAtMs : null;
    const turnMs = a.startedAtMs != null && a.endedAtMs != null ? a.endedAtMs - a.startedAtMs : null;
    // A guardrail HELD turn ends like a done job at the inbox (the held line IS its answer), but it
    // must render AS held — with the engine's reason on the card, never as an answer and never
    // vanished. There is no proposal behind this class of hold; see proposals.mjs's header.
    const held = a.state === 'done' && Array.isArray(a.answer) && a.answer.some(isGuardrailHeldAnswer);
    return {
      schema: ASK_SCHEMA, ok: a.state !== 'failed', id: a.id, text: a.text,
      conversation: a.conversation, state: held ? 'held' : a.state, seat: a.seat,
      ...(held ? { heldKind: 'guardrail', heldReason: 'Held by the engine’s input guardrail (REQUIRE_REVIEW) before reasoning. No proposal exists for this hold — nothing can approve it; the release is a restated ask the rails pass.' } : {}),
      answer: a.answer, error: a.error ?? null, errorHint: a.errorHint ?? null,
      diagnostics: {
        lane: a.lane, by: a.by, routeMs: a.routeMs, queueMs, turnMs,
        ...((a.state === 'done' && a.diagnostics) || {}),
      },
      submittedAt: new Date(a.submittedAtMs).toISOString(),
      endedAt: a.endedAtMs ? new Date(a.endedAtMs).toISOString() : null,
    };
  }

  return {
    submitAsk, getAsk, registerSeat, seatPoll, seatResult, seatStatus,
    listAsks: async () => { const out = []; for (const a of [...asks.values()].reverse()) out.push(await getAsk(a.id)); return out; },
    hasSeat: () => seats.size > 0,
  };
}

/** The tool's payload (lib/mcp.mjs's kingmaker_light_ask; the officeToolResult pattern):
 *  submit, then wait up to waitSeconds for the answer. A timeout is a state, not an error —
 *  the ask id keeps working at the wall. */
export async function lightAskToolResult({ text, waitSeconds = 120 } = {}, { askRouter, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!askRouter) throw new Error('lightAskToolResult: an askRouter is required');
  const waitMs = Math.min(600, Math.max(1, Number(waitSeconds) || 120)) * 1000;
  let v;
  try { v = await askRouter.submitAsk(typeof text === 'string' ? text : ''); }
  catch (e) { return { ok: false, error: e?.code || String(e?.message || e), note: 'Refused before routing — the light ask is propose-only, exactly like a typed bar turn.' }; }
  const until = Date.now() + waitMs;
  while (v.state !== 'done' && v.state !== 'failed' && Date.now() < until) {
    await sleep(1000);
    v = (await askRouter.getAsk(v.id)) ?? v;
  }
  return { ...v, timedOut: v.state !== 'done' && v.state !== 'failed' };
}
