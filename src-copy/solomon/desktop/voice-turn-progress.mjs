// VOICE TURN PROGRESS — what Solomon says while a spoken request is still being worked.
//
// Operator, 2026-10-02: "it's still too silent to know what's happening". A voice turn on the 8 GB box
// takes 20-45 s; the only sound in that window was the cached "Let me check." — then nothing until the
// answer. The server already narrates every turn on its turn feed (routed → engines engaged → still
// working). This watches THAT feed for the one turn being spoken and turns its latest step into a short
// line the orchestrator plays while it waits (PackagedSpeechOrchestrator.awaitGovernedWithProgress).
//
// Lines name Solomon's own engines and steps only — never the operator's words, a source, or a figure —
// so there is nothing in them to fabricate. Events, not polling: one SSE stream per turn, closed with it.
import { parseSseEvents } from './shell-controls.mjs';

const ENGINE_LABEL = {
  research: 'Research', grounding: 'Research', question: 'Research', news: 'Research',
  codegen: 'CodeGen', crm: 'The CRM', decision: 'The decision engine', conductor: null,
  create: 'The creative engine', render: 'Titan', titan: 'Titan', showcase: 'The creative engine',
  fabrication: 'Fabrication', connector: 'The connector', project: 'The project engine',
  world: 'The world engine', evidence: null,
};

const labelOf = (engine) => {
  const key = String(engine || '').trim().toLowerCase();
  return Object.hasOwn(ENGINE_LABEL, key) ? ENGINE_LABEL[key] : null;
};
const lower = (label) => (label.startsWith('The ') ? `the${label.slice(3)}` : label);

/** The spoken line for one turn-feed event, or null when the step is not worth saying. */
export function progressLineFor(event) {
  if (!event || typeof event !== 'object') return null;
  const phase = String(event.phase || '');
  const detail = String(event.detail || '');
  if (phase === 'routed') {
    const clarified = /^Running your earlier request on ([a-z-]+)/i.exec(detail);
    if (clarified) { const l = labelOf(clarified[1]); return l ? `Running it on ${lower(l)} now.` : null; }
    const fitted = /^Auto-fitted engines: ([^()]+)/i.exec(detail);
    if (fitted) {
      const names = [...new Set(fitted[1].split(',').map((s) => labelOf(s)).filter(Boolean).map(lower))];
      if (names.length === 0) return null;
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      return `Bringing in ${list}.`;
    }
    const routed = /^Routed to ([a-z-]+)/i.exec(detail);
    if (routed) { const l = labelOf(routed[1]); return l ? `${l} has it.` : null; }
    return null;
  }
  if (phase === 'executing') {
    if (/Connector reads engaged|Waiting for bounded connector steps/i.test(detail)) return 'Reading your connected apps.';
    if (/OSIRIS/i.test(detail)) return 'Reading live world sources.';
    const l = labelOf(event.engine) || labelOf((/^Running ([a-z-]+)/i.exec(detail) || [])[1]);
    if (!l) return null;
    if (/still working/i.test(detail)) return `${l} is still working on it.`;
    if (/engaged|^Running /i.test(detail)) return `${l} is on it.`;
    return null;
  }
  return null;
}

/**
 * Watch one turn's feed. `latestLine()` is the newest step worth saying; `close()` ends the stream.
 * turnId scopes the replayed snapshot to THIS turn (the conversation feed replays earlier turns).
 */
export function watchTurnProgress({ url, headers = {}, turnId = '', fetchImpl = globalThis.fetch, log } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let latest = null;
  let closed = false;
  const accept = (event) => {
    if (!event || (turnId && event.turnId && event.turnId !== turnId)) return;
    if (turnId && !event.turnId) return;
    const line = progressLineFor(event);
    if (line) latest = { line, seq: Number(event.seq) || 0, phase: event.phase };
  };
  (async () => {
    if (typeof fetchImpl !== 'function' || !url) return;
    try {
      const response = await fetchImpl(url, { headers: { accept: 'text/event-stream', ...headers }, signal: controller?.signal });
      if (!response?.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseEvents(buffer);
        buffer = parsed.rest;
        for (const frame of parsed.events) {
          if (frame.event && frame.event !== 'turn') continue;
          try { accept(JSON.parse(frame.data)); } catch { /* a malformed frame is skipped */ }
        }
      }
    } catch (error) {
      if (!closed) { try { log?.('[voice]', { event: 'progress_feed_unavailable', reason: String(error?.name || error?.message || error).slice(0, 60) }); } catch { /* */ } }
    }
  })();
  return {
    latestLine: () => latest?.line ?? null,
    latestSeq: () => latest?.seq ?? 0,
    /** test seam: feed an event directly */
    accept,
    close() { closed = true; try { controller?.abort(); } catch { /* */ } },
  };
}

/**
 * Pick what to say at the Nth progress beat: the newest step not yet said, else a plain "still working"
 * (said once). null = say nothing this beat.
 */
export function chooseProgressLine(watch, said) {
  const line = watch?.latestLine?.() ?? null;
  if (line && !said.has(line)) return line;
  const fallback = 'Still working on it.';
  return said.has(fallback) ? null : fallback;
}
