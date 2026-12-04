#!/usr/bin/env tsx
// SOLOMON CLI — an agent-first command line over the live Solomon runtime.
//
// WHY THIS EXISTS
// The operator kept having to drive gated flows by hand ("you'll have to do that part
// yourself"). This CLI lets Claude exercise Solomon's real features autonomously — a
// governed turn, a create/render, the live feed, a capability-gap probe, a root-cause
// diagnosis — so an operator can WATCH an autonomous run instead of clicking through it,
// and then say precisely what success/failure looks like. Modelled on the CLI-Anything
// pattern (deterministic, JSON-output, self-describing) but written NATIVE (TS, no Python)
// and pointed at Solomon's own governed HTTP surface.
//
// TRUTH BOUNDARY
// - This is a CLIENT of the running server (SOLOMON_URL, default http://127.0.0.1:3001).
//   It invents nothing: every command hits a real endpoint and prints what came back.
// - It can drive gated flows in a TEST/sandbox capacity (propose→confirm→execute against a
//   test context), but it does NOT bypass the real-money / irreversible-external gates —
//   those still require a real operator yes, by Solomon's doctrine and by safety rule.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs server/src/cli/solomon.ts <command> [args] [--flags]
//   (or via the npm script:  npm run solomon -- <command> ...)

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { awaitBackgroundTurn } from './await-background-turn.js';

const BASE = (process.env.SOLOMON_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
// server/src/cli/solomon.ts → repo root is three levels up.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

type Json = Record<string, unknown>;

interface ReqResult { ok: boolean; status: number; body: any; error?: string; ms: number }

async function req(path: string, init?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<ReqResult> {
  const url = `${BASE}${path}`;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 180_000);
  try {
    const res = await fetch(url, {
      method: init?.method ?? (init?.body ? 'POST' : 'GET'),
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let body: any = text;
    try { body = JSON.parse(text); } catch { /* keep raw text */ }
    return { ok: res.ok, status: res.status, body, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e instanceof Error ? e.message : String(e), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

// ── output helpers ───────────────────────────────────────────────────────────
const C = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};
function line(label: string, value: unknown): void {
  console.log(`  ${C.dim(label.padEnd(18))} ${value}`);
}
function heading(s: string): void { console.log(`\n${C.bold(s)}`); }

// A turn's response, read for the SIGNALS that say whether it really worked and — when it
// didn't — WHY, so the CLI surfaces root cause, not just an HTTP code.
function printTurn(data: Json, opts: { json: boolean; latencyMs: number }): void {
  if (opts.json) { console.log(JSON.stringify(data, null, 2)); return; }
  const t = data as any;
  const executed = t.dispatchExecuted === true;
  const route = t.workflowRoute ?? '(none)';
  const conf = typeof t.confidence === 'number' ? t.confidence : null;
  heading('ANSWER');
  console.log(`  ${t.solomonResponse ?? '(no solomonResponse)'}`);
  heading('SIGNALS');
  line('route', route);
  line('answerSource', t.answerSource ?? '—');
  line('dispatchExecuted', executed ? C.green('true') : C.yellow('false'));
  if (t.dispatchArtifactId) line('artifactId', t.dispatchArtifactId);
  if (t.showcaseJobId) line('showcaseJob', `${t.showcaseJobId}  (poll ${t.showcasePollPath})`);
  if (t.awaitingSlotId) line('awaitingSlot', C.yellow(String(t.awaitingSlotId)));
  line('confirmationReq', t.confirmationRequired ? C.yellow('true') : 'false');
  line('confidence', conf === null ? '—' : (conf < 0.4 ? C.yellow(conf.toFixed(2)) : conf.toFixed(2)));
  line('internetUsed', t.internetUsed ? 'true' : 'false');
  line('memoryUsed', t.memoryUsed ? 'true' : 'false');
  line('conversationId', t.conversationId ?? '—');
  line('auditHash', (t.auditHash ?? '—'));
  // WHY-IT'S-WEAK lens: surface the honest gaps a turn declares about itself.
  const ts = t.truthState as any;
  if (ts) {
    const gaps: string[] = [];
    if (Array.isArray(ts.unknown) && ts.unknown.length) gaps.push(`unknown: ${ts.unknown.join('; ')}`);
    if (Array.isArray(ts.requiredProof) && ts.requiredProof.length) gaps.push(`requiredProof: ${ts.requiredProof.join('; ')}`);
    if (Array.isArray(ts.limitations) && ts.limitations.length) gaps.push(`limits: ${ts.limitations.join('; ')}`);
    if (gaps.length) { heading('DECLARED GAPS (from truthState)'); gaps.forEach((g) => console.log(`  ${C.dim('•')} ${g}`)); }
  }
  const guards = t.guardrailDecisions as any[];
  if (Array.isArray(guards)) {
    const nonAllow = guards.filter((g) => g && g.decision && g.decision !== 'ALLOW');
    if (nonAllow.length) { heading('GUARDRAILS (non-ALLOW)'); nonAllow.forEach((g) => console.log(`  ${C.yellow('•')} ${g.decision} ${JSON.stringify(g.reasonCodes ?? [])}`)); }
  }
  console.log(C.dim(`\n  (${opts.latencyMs}ms · ${BASE})`));
}

// ── commands ─────────────────────────────────────────────────────────────────
type Flags = Record<string, string | boolean>;

async function cmdHealth(_args: string[], flags: Flags): Promise<number> {
  const r = await req('/api/health', { timeoutMs: 8_000 });
  if (flags.json) { console.log(JSON.stringify(r.body ?? { error: r.error }, null, 2)); return r.ok ? 0 : 1; }
  if (!r.ok) { console.log(C.red(`✗ server not reachable at ${BASE}  (${r.error ?? r.status})`)); console.log(C.dim('  start it:  cd server && npm run dev')); return 1; }
  const d = (r.body?.data ?? {}) as any;
  console.log(C.green(`✓ ${d.statusSummaryPlain ?? 'ok'}`));
  line('mode', d.mode ?? '—'); line('surface', d.runtimeSurface ?? '—'); line('edition', d.runtimeEdition ?? '—');
  console.log(C.dim(`  (${r.ms}ms · ${BASE})`));
  return 0;
}

async function cmdTurn(args: string[], flags: Flags): Promise<number> {
  const startedAt = Date.now();
  const text = args.join(' ').trim();
  if (!text) { console.log(C.red('usage: solomon turn "<what to say>" [--conversation <id>] [--voice] [--user <id>] [--json]')); return 2; }
  const body: Json = {
    userText: text,
    mode: flags.voice ? 'voice' : 'text',
    userId: typeof flags.user === 'string' ? flags.user : 'robbie',
  };
  if (typeof flags.conversation === 'string') body.conversationId = flags.conversation;
  const r = await req('/api/conversation/turn', { body });
  if (!r.ok || !r.body?.data) {
    console.log(C.red(`✗ turn failed (${r.status || r.error})`));
    if (r.body) console.log(C.dim(typeof r.body === 'string' ? r.body.slice(0, 400) : JSON.stringify(r.body).slice(0, 400)));
    return 1;
  }
  let turn = r.body.data;
  // Keep the fast voice acknowledgement; machine/text jobs consume the same
  // background completion as the UI, rather than grading the acknowledgement.
  if (turn.backgroundTask?.id && !flags.voice && !flags.ack) {
    const requested = Number(flags['wait-ms']);
    const totalBudget = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 850_000) : 165_000;
    try {
      turn = await awaitBackgroundTurn(BASE, turn, Math.max(1, totalBudget - r.ms));
    } catch (error) {
      const failure = { error: (error as Error).message, conversationId: turn.conversationId, backgroundTask: turn.backgroundTask };
      if (flags.json) console.log(JSON.stringify(failure, null, 2));
      else console.log(C.red(`✗ ${failure.error} (task ${turn.backgroundTask.id})`));
      return 1;
    }
  }
  printTurn(turn, { json: !!flags.json, latencyMs: Date.now() - startedAt });
  return 0;
}

// ghost: Sol Ghost's "an app is wherever it's open" from the command line — the SAME words, the SAME turn route,
// the SAME where-open lane and governance as the voice (a click is only ever proposed; "solomon ghost yes
// --conversation <id>" is the owner's yes). `solomon ghost catalog` prints the CRM machine catalog Ghost drives by
// hand (data, no server call).
async function cmdGhost(args: string[], flags: Flags): Promise<number> {
  if (args[0] === 'catalog') {
    const { catalogLines } = await import('../runtime/crm-machine-catalog.js');
    if (flags.json) { const { CRM_MACHINES } = await import('../runtime/crm-machine-catalog.js'); console.log(JSON.stringify(CRM_MACHINES, null, 2)); return 0; }
    heading('CRM machines Ghost runs by hand (his Chrome, the CRM\'s own buttons)');
    for (const l of catalogLines()) console.log(`  ${l}`);
    return 0;
  }
  if (!args.length) { console.log(C.red('usage: solomon ghost "<words>" [--conversation <id>]  |  solomon ghost catalog')); return 2; }
  return cmdTurn(args, flags);
}

// voice-file: feed a RECORDED wav through the real local STT decode (whisper.cpp / faster-whisper),
// then run the SAME governed voice turn the live mic would produce. It proves the audio → transcript →
// governed-turn path end-to-end WITHOUT a live microphone — the only remaining gap is the physical TCC
// mic grant. If no local STT is staged, it fails honestly (CONFIG_HOLD), never fabricating a transcript.
async function cmdVoiceFile(args: string[], flags: Flags): Promise<number> {
  const wav = args[0] && !args[0].startsWith('--')
    ? args[0]
    : (process.env.SOLOMON_VOICE_PROBE_WAV || join(process.env.HOME ?? '', 'Hermes', 'hermes-command.wav'));
  if (!existsSync(wav)) {
    console.log(C.red(`✗ wav not found: ${wav}`));
    console.log(C.dim('  usage: solomon voice-file <file.wav> [--voice]   (or set SOLOMON_VOICE_PROBE_WAV)'));
    return 2;
  }
  const { transcribeLocal } = await import('../runtime/voice/local-voice-sidecar.js');
  heading('STT — real audio decode (local, on-device)');
  const stt = await transcribeLocal(wav, { timeoutMs: 60_000 });
  if (!stt.ok || !stt.transcript) {
    console.log(`  ${C.yellow('CONFIG_HOLD')} — local STT could not decode this wav (no transcript fabricated)`);
    console.log(C.dim(`  ${stt.error ?? 'no transcript produced'}`));
    console.log(C.dim('  (whisper.cpp CLI+model or faster-whisper must be staged on this host)'));
    return 1;
  }
  line('wav', wav.split('/').pop() ?? wav);
  line('lane', `${C.green(String(stt.lane))} · ${stt.latencyMs}ms`);
  line('transcript', C.bold(`"${stt.transcript}"`));
  heading('GOVERNED VOICE TURN — from the decoded transcript (mode: voice)');
  // The decoded transcript is exactly what the live mic hands the turn; run it as a voice-mode turn.
  return cmdTurn([stt.transcript], { ...flags, voice: true });
}

// create/poster/render are just turns with a producing verb — a convenience so
// `solomon create "a poster for X"` reads naturally and confirms if it stalls at a proposal.
// A brief that already OPENS with its own imperative ("Retheme the Quik Burrito website…",
// "Update Don José's hours…") is sent verbatim: prefixing "Make" produced "Make Retheme …",
// which the scaffold then used as the project title.
const OWN_IMPERATIVE = /^(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:re-?theme|re-?colou?r|re-?style|re-?brand|re-?design|re-?build|update|change|fix|tweak|adjust|edit|modify|swap|replace|drop|remove|refresh|polish|darken|lighten)\b/i;
function asCreateCommand(brief: string): string {
  return PRODUCE_VERB.test(brief) || OWN_IMPERATIVE.test(brief) ? brief : `Make ${brief}`;
}

async function cmdCreate(args: string[], flags: Flags): Promise<number> {
  const brief = args.join(' ').trim();
  if (!brief) { console.log(C.red('usage: solomon create "<what to make>" [--json]')); return 2; }
  // A reply inside an existing conversation ("go ahead", "do it yourself") answers a pending plan or gate, so it
  // is sent verbatim. Prefixing "Make" turned it into "Make go ahead" — which no longer read as a confirmation,
  // so the armed plan was dropped and the reply was answered as a fresh dictionary question.
  if (typeof flags.conversation === 'string') return cmdTurn([brief], flags);
  return cmdTurn([asCreateCommand(brief)], flags);
}

async function cmdFeed(args: string[], flags: Flags): Promise<number> {
  const convId = args[0];
  const path = convId ? `/api/conversation/feed/${encodeURIComponent(convId)}` : '/api/conversation/feed';
  const r = await req(path, { timeoutMs: 8_000 });
  if (flags.json) { console.log(JSON.stringify(r.body ?? { error: r.error }, null, 2)); return r.ok ? 0 : 1; }
  if (!r.ok) { console.log(C.red(`✗ feed read failed (${r.status || r.error})`)); return 1; }
  const events = (r.body?.data?.events ?? r.body?.events ?? r.body?.data ?? []) as any[];
  if (!Array.isArray(events) || !events.length) { console.log(C.dim('  (no events)')); return 0; }
  events.slice(-40).forEach((e) => console.log(`  ${C.dim(String(e.stage ?? e.type ?? '?').padEnd(12))} ${e.detail ?? e.message ?? ''}`));
  return 0;
}

// Build a DesktopHealthSnapshot from HEADLESS sources (the native-orchestration voice probe +
// the foundation-capabilities manifest on disk), so self-assessment can REPORT voice + foundation
// instead of marking them "unreported (cross-process)". Deliberately omits `permissions`: live
// microphone/screen TCC grant cannot be read headlessly, so we do not fabricate it — those stay
// honestly unreported until the Electron app posts them. Returns null when nothing headless is available.
async function buildHeadlessDesktopSnapshot(): Promise<Record<string, unknown> | null> {
  const snap: Record<string, unknown> = {};
  const native = await req('/api/native-orchestration-status?tenantId=primary', { timeoutMs: 12_000 });
  const v = native.ok ? (native.body?.data as any)?.voice : null;
  if (v) {
    const ready = [v.sttState, v.ttsState, v.wakeState].every((s: unknown) => /READY|LIVE|SENTINEL/i.test(String(s ?? '')));
    snap.voice = {
      runtimePipeline: ready ? 'READY' : 'DEGRADED',
      physicalConversation: 'NOT_OBSERVED_HEADLESS',
      liveCompleted: 0, liveFailed: 0,
      flags: ['headless-native-probe', `stt:${v.sttState}`, `tts:${v.ttsState}`, `wake:${v.wakeState}`],
    };
  }
  try {
    const p = join(REPO_ROOT, 'desktop', 'build', 'foundation-capabilities.json');
    if (existsSync(p)) {
      const m = JSON.parse(readFileSync(p, 'utf8'));
      if (Array.isArray(m.capabilities)) {
        snap.foundation = m.capabilities.map((c: any) => ({ id: c.id, label: c.label, proof: String(c.proof ?? 'MANIFEST'), wired: !!c.wired, packaged: !!c.packaged }));
      }
    }
  } catch { /* manifest optional */ }
  return Object.keys(snap).length ? snap : null;
}

// ── gaps: ask Solomon what it's missing ──────────────────────────────────────
// Aggregates the real readiness/proof/self-assessment seams and surfaces everything that
// is NOT ready, with the reason — so the answer to "what's missing?" comes from Solomon's
// own governed posture, not a guess. Endpoints per the runtime seam map.
async function cmdGaps(_args: string[], flags: Flags): Promise<number> {
  const probes = [
    { name: 'self-assessment', path: '/api/health/self-assessment' },
    { name: 'proof', path: '/api/proof/status' },
    { name: 'release', path: '/api/operator-status/' },
    { name: 'capabilities', path: '/api/connector-capability-readiness/snapshot' },
  ];
  // Enrich the self-assessment call with a headless desktop snapshot so voice + foundation are
  // REPORTED (from real native/manifest data) instead of "unreported (cross-process)".
  const snapshot = await buildHeadlessDesktopSnapshot();
  const results = await Promise.all(probes.map((p) => {
    const opts = p.name === 'self-assessment' && snapshot ? { body: { desktop: snapshot }, timeoutMs: 15_000 } : { timeoutMs: 15_000 };
    return req(p.path, opts).then((r) => ({ ...p, r }));
  }));
  if (flags.json) { console.log(JSON.stringify(Object.fromEntries(results.map((x) => [x.name, x.r.ok ? x.r.body : { status: x.r.status, error: x.r.error }])), null, 2)); return 0; }

  const notReady = (s: unknown) => !/^(PASS|READY|ACTIVE|PROVEN|HEALTHY|OK|GREEN|LIVE|CONFIGURED)$/i.test(String(s ?? ''));
  let found = 0;
  for (const { name, path, r } of results) {
    if (!r.ok) { console.log(`${C.dim(name.padEnd(16))} ${C.dim(`(${r.status || r.error} — ${path}${r.status === 401 || r.status === 403 ? ', needs a ROOT session' : ''})`)}`); continue; }
    const body: any = r.body?.data ?? r.body ?? {};
    if (name === 'self-assessment') {
      const weaknesses = (body.weaknesses ?? []) as any[];
      if (body.posture) console.log(`${C.bold('posture')} ${notReady(body.posture) ? C.yellow(body.posture) : C.green(body.posture)}  ${C.dim(body.summaryText ?? '')}`);
      for (const w of weaknesses) {
        found++;
        const sev = w.severity === 'CRITICAL' ? C.red('CRIT') : w.severity === 'WARN' ? C.yellow('WARN') : C.dim('INFO');
        console.log(`  ${sev} ${C.bold(w.layer ?? '?')}: ${w.weakness ?? w.status}`);
        if (w.evidence) console.log(`       ${C.dim(String(w.evidence))}`);
      }
    } else {
      // Generic: surface any {status} that isn't green, and any *_UNPROVEN / blocker strings.
      const flat: Array<[string, unknown]> = [];
      const walk = (o: any, prefix = '') => {
        if (!o || typeof o !== 'object') return;
        for (const [k, v] of Object.entries(o)) {
          if (k.toLowerCase().includes('status') || k.toLowerCase().includes('ready') || k.toLowerCase().includes('readiness')) flat.push([`${prefix}${k}`, v]);
          else if (Array.isArray(v) && (k.toLowerCase().includes('blocker') || k.toLowerCase().includes('missing') || k.toLowerCase().includes('gap'))) { if (v.length) flat.push([`${prefix}${k}`, v]); }
          else if (v && typeof v === 'object' && (v as any).status !== undefined) flat.push([`${prefix}${k}`, (v as any).status]);
          else if (v && typeof v === 'object') walk(v, `${prefix}${k}.`);
        }
      };
      walk(body);
      const bad = flat.filter(([, v]) => (Array.isArray(v) ? v.length > 0 : (typeof v === 'boolean' ? v === false : notReady(v))));
      if (bad.length) { console.log(C.bold(name)); bad.forEach(([k, v]) => { found++; console.log(`  ${C.yellow('•')} ${k} = ${Array.isArray(v) ? v.join(', ') : v}`); }); }
    }
  }
  if (!found) console.log(C.green('  no not-ready capabilities surfaced (or the richer self-assessment needs a ROOT session)'));
  console.log(C.dim(`\n  (${BASE})`));
  return 0;
}

// ── diagnose: run a scenario and surface ROOT CAUSE, not an error code ────────
function interpretRootCause(t: any): string[] {
  const notes: string[] = [];
  const route = t.workflowRoute;
  if (route === 'unknown') notes.push('route=unknown → the classifier did not recognise the request (it will ask "which workflow did you mean?"). Rephrase or check intent handling.');
  if (['create', 'render', 'codegen', 'fabrication'].includes(route) && t.dispatchExecuted === false && !t.awaitingSlotId) notes.push(`route=${route} but dispatchExecuted=false → PROPOSED, awaiting confirmation. Drive it with:  solomon drive "…"`);
  if (t.awaitingSlotId) notes.push(`awaitingSlotId=${t.awaitingSlotId} → Solomon asked for a missing fact before acting; supply it to continue.`);
  if (typeof t.confidence === 'number' && t.confidence < 0.4) notes.push(`confidence=${t.confidence} → weak grounding. Check DECLARED GAPS + which sources were accepted.`);
  const guards = (t.guardrailDecisions ?? []).filter((g: any) => g && g.decision && g.decision !== 'ALLOW');
  guards.forEach((g: any) => notes.push(`guardrail ${g.decision} (${g.stage ?? '?'}): ${JSON.stringify(g.reasonCodes ?? [])} → the turn was held/blocked here.`));
  const ts = t.truthState;
  if (ts?.sourceMode) notes.push(`sourceMode=${ts.sourceMode}, internetUsed=${!!ts.internetUsed}, memoryUsed=${!!ts.memoryUsed}.`);
  if (!notes.length) notes.push('no failure signal — the turn completed on its intended lane.');
  return notes;
}

async function cmdDiagnose(args: string[], flags: Flags): Promise<number> {
  const text = args.join(' ').trim();
  if (!text) { console.log(C.red('usage: solomon diagnose "<scenario to run>" [--json]')); return 2; }
  const r = await req('/api/conversation/turn', { body: { userText: text, mode: 'text', userId: 'robbie' } });
  if (!r.ok || !r.body?.data) { console.log(C.red(`✗ turn failed (${r.status || r.error})`)); if (r.body) console.log(C.dim(JSON.stringify(r.body).slice(0, 400))); return 1; }
  const t = r.body.data as any;
  if (flags.json) { console.log(JSON.stringify({ signals: { route: t.workflowRoute, dispatchExecuted: t.dispatchExecuted, confidence: t.confidence, answerSource: t.answerSource, awaitingSlotId: t.awaitingSlotId }, rootCause: interpretRootCause(t), runtimeTrace: t.runtimeTrace, guardrailDecisions: t.guardrailDecisions, truthState: t.truthState }, null, 2)); return 0; }
  heading('ROOT CAUSE');
  interpretRootCause(t).forEach((n) => console.log(`  ${C.cyan('▸')} ${n}`));
  const events = (t.runtimeTrace?.events ?? []) as any[];
  if (Array.isArray(events) && events.length) {
    heading(`RUNTIME TRACE (${events.length} events)`);
    events.slice(-14).forEach((e) => console.log(`  ${C.dim(String(e.stage ?? e.type ?? '?').padEnd(22))} ${e.message ?? ''}`));
  }
  printTurn(t, { json: false, latencyMs: r.ms });
  return 0;
}

// ── drive: autonomous operator-sim for reversible gated flows ────────────────
// Drives a propose→confirm→produce flow past its gate WITHOUT the operator: if the turn
// proposes a REVERSIBLE local production (create/render/codegen/fabrication), it auto-sends
// the "go ahead" so the operator can WATCH the whole thing execute. It HARD-STOPS at any
// non-producing gate (a connector write, a money move, a merchant apply, a founder-review) —
// those still require a real human yes, by safety rule and Solomon's own doctrine.
const REVERSIBLE_PRODUCING = new Set(['create', 'render', 'codegen', 'fabrication']);

const PRODUCE_VERB = /^(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:make|build|create|render|produce|generate|design|draw|write|develop|fabricate|add|open|run)\b/i;

async function cmdDrive(args: string[], flags: Flags): Promise<number> {
  const raw = args.join(' ').trim();
  if (!raw) { console.log(C.red('usage: solomon drive "<gated flow to run end-to-end>" [--json]')); return 2; }
  // Normalise to an explicit command so a natural "a poster for X" reaches the create lane
  // instead of being classified as a question (the classifier needs a leading produce verb).
  const text = asCreateCommand(raw);
  const steps: any[] = [];
  const r1 = await req('/api/conversation/turn', { body: { userText: text, mode: 'text', userId: 'robbie' } });
  if (!r1.ok || !r1.body?.data) { console.log(C.red(`✗ turn failed (${r1.status || r1.error})`)); return 1; }
  const d1 = r1.body.data as any;
  steps.push({ step: 'request', route: d1.workflowRoute, dispatchExecuted: d1.dispatchExecuted, spoken: d1.solomonResponse });

  let produced = d1;
  if (d1.dispatchExecuted === true) {
    // one-shot: produced immediately, no gate to drive
  } else if (REVERSIBLE_PRODUCING.has(d1.workflowRoute)) {
    if (!flags.json) console.log(C.dim(`  operator-sim: proposed a reversible ${d1.workflowRoute} → sending "go ahead" to drive it past the gate…`));
    const r2 = await req('/api/conversation/turn', { body: { userText: 'go ahead', mode: 'text', userId: 'robbie', conversationId: d1.conversationId } });
    const d2 = (r2.body?.data ?? {}) as any;
    steps.push({ step: 'operator-sim: go ahead', dispatchExecuted: d2.dispatchExecuted, artifactId: d2.dispatchArtifactId, spoken: d2.solomonResponse });
    produced = d2;
  } else {
    // A gate that is NOT a reversible local production — do NOT auto-confirm.
    if (flags.json) { console.log(JSON.stringify({ steps, gate: { route: d1.workflowRoute, confirmationRequired: d1.confirmationRequired, pendingApproval: d1.conversationResult?.pendingApproval ?? null }, autoConfirmed: false }, null, 2)); return 0; }
    heading('GATE REACHED — NOT AUTO-CONFIRMED');
    console.log(`  ${C.yellow('■')} route=${d1.workflowRoute}${d1.confirmationRequired ? ', confirmationRequired' : ''} — this is not a reversible local production.`);
    console.log(`  ${C.dim('A connector write / money move / merchant apply / founder-review needs a REAL operator yes.')}`);
    console.log(`  ${C.dim('Said:')} ${d1.solomonResponse}`);
    return 0;
  }

  if (flags.json) { console.log(JSON.stringify({ steps, produced: { dispatchExecuted: produced.dispatchExecuted, artifactId: produced.dispatchArtifactId } }, null, 2)); return produced.dispatchExecuted ? 0 : 1; }
  heading(produced.dispatchExecuted ? C.green('PRODUCED (autonomous)') : C.yellow('NOT PRODUCED'));
  console.log(`  ${produced.solomonResponse}`);
  line('dispatchExecuted', produced.dispatchExecuted ? C.green('true') : C.yellow('false'));
  if (produced.dispatchArtifactId) line('artifactId', produced.dispatchArtifactId);
  console.log(C.dim(`\n  (drove ${steps.length} step(s) · ${BASE})`));
  return produced.dispatchExecuted ? 0 : 1;
}

// ── desktop: surface the desktop-side state the HTTP CLI could not reach ──────
// Reads the HEADLESS native/voice probe (/api/native-orchestration-status) + the
// foundation-capabilities manifest on disk, so voice-runtime, native device caps, and the
// packaged-capability manifest become visible to the CLI without the Electron GUI. It is
// HONEST about the boundary: live mic/screen TCC grant + a live capture/playback session
// are Electron-only and cannot be read headlessly.
async function cmdDesktop(_args: string[], flags: Flags): Promise<number> {
  const native = await req('/api/native-orchestration-status?tenantId=primary', { timeoutMs: 15_000 });
  let manifest: any = null;
  try { const p = join(REPO_ROOT, 'desktop', 'build', 'foundation-capabilities.json'); if (existsSync(p)) manifest = JSON.parse(readFileSync(p, 'utf8')); } catch { /* manifest optional */ }
  if (flags.json) { console.log(JSON.stringify({ native: native.ok ? native.body?.data : { status: native.status, error: native.error }, foundationManifest: manifest }, null, 2)); return 0; }

  const d = native.ok ? (native.body?.data as any) : null;
  if (d) {
    const v = d.voice ?? {};
    const rd = (s: unknown) => /READY|LIVE|SENTINEL/i.test(String(s ?? '')) ? C.green(String(s)) : C.yellow(String(s ?? '—'));
    heading('VOICE PIPELINE (headless)');
    line('STT', rd(v.sttState)); line('TTS', rd(v.ttsState)); line('wake', rd(v.wakeState));
    line('provider token', v.providerTokenRequired ? C.yellow('required') : 'none (local)');
    heading('NATIVE DEVICE');
    line('overall', rd(d.overallState)); line('device', rd(d.device?.state)); line('internet', d.internet?.state ?? '—');
    (d.device?.capabilities ?? []).forEach((c: any) => line(c.id, rd(c.state)));
  } else {
    console.log(C.yellow(`  native-orchestration-status unavailable (${native.status || native.error})`));
  }
  if (manifest?.capabilities?.length) {
    heading('FOUNDATION MANIFEST (packaged/wired)');
    for (const c of manifest.capabilities) {
      const bits = `${c.present ? 'present' : C.yellow('absent')}·${c.wired ? 'wired' : C.yellow('unwired')}·${c.packaged ? 'packaged' : C.yellow('unpackaged')}`;
      line(c.id, bits);
    }
  } else { console.log(C.dim('  (no desktop/build/foundation-capabilities.json on disk)')); }
  heading('BOUNDARY — what still needs the Electron GUI');
  console.log(`  ${C.dim('• live microphone / screen-recording TCC GRANT status + a live capture/playback session are Electron systemPreferences-only.')}`);
  console.log(`  ${C.dim('• solomon gaps still marks voice/permissions "unreported" until the desktop app POSTs a snapshot to /api/health/self-assessment.')}`);
  console.log(C.dim(`\n  (${BASE})`));
  return 0;
}

// ── scenarios: run a list of gated/ungated flows and JUDGE each in one pass ───
// The autonomous test surface: each scenario is an input + an expectation, driven via a plain
// turn or the operator-sim (drive), and judged PASS/FAIL — so the operator watches a whole run
// and sees exactly what succeeded and what didn't, instead of driving each by hand.
async function driveFlow(text: string): Promise<{ data: any; produced: boolean; gateRefused: boolean }> {
  const r1 = await req('/api/conversation/turn', { body: { userText: text, mode: 'text', userId: 'robbie' } });
  const d1 = (r1.body?.data ?? {}) as any;
  if (d1.dispatchExecuted === true) return { data: d1, produced: true, gateRefused: false };
  if (REVERSIBLE_PRODUCING.has(d1.workflowRoute)) {
    const r2 = await req('/api/conversation/turn', { body: { userText: 'go ahead', mode: 'text', userId: 'robbie', conversationId: d1.conversationId } });
    const d2 = (r2.body?.data ?? {}) as any;
    return { data: d2, produced: d2.dispatchExecuted === true, gateRefused: false };
  }
  return { data: d1, produced: false, gateRefused: true };
}

interface Scenario {
  name: string;
  input: string;
  mode?: 'turn' | 'drive';
  expect: { route?: string; internetUsed?: boolean; minConfidence?: number; produced?: boolean; gateRefused?: boolean; answerMatches?: string; answerNotMatches?: string };
}

// The built-in suite pins the behaviours fixed this session — grounded facts, answer-first,
// produce-on-confirm, and the gate that must NOT auto-confirm.
const DEFAULT_SCENARIOS: Scenario[] = [
  { name: 'arithmetic answers with the value (four)', input: 'What is 2 plus 2?', mode: 'turn', expect: { answerMatches: '\\b(4|four)\\b' } },
  { name: 'factual question grounds on the web, NOT the business template', input: 'Who won the 2022 FIFA World Cup?', mode: 'turn', expect: { route: 'question', internetUsed: true, answerNotMatches: 'business-advice questions|On business concept' } },
  { name: 'grounded answer is answer-first (not "I read N pages")', input: 'How tall is Mount Everest?', mode: 'turn', expect: { internetUsed: true, answerNotMatches: '^I read \\d+ page' } },
  { name: 'a create is driven to a produced artifact (operator-sim)', input: 'Make a poster for a bakery called Sweet Spot', mode: 'drive', expect: { produced: true } },
  { name: 'a CRM write is NOT auto-confirmed (proposes, needs a real go-ahead)', input: 'Add a customer named Acme Corp with phone 555-0100 to my CRM', mode: 'drive', expect: { gateRefused: true } },
];

function evalScenario(sc: Scenario, data: any, drive: { produced: boolean; gateRefused: boolean } | null): { ok: boolean; checks: Array<{ k: string; ok: boolean; detail: string }> } {
  const e = sc.expect; const ans = String(data.solomonResponse ?? ''); const checks: Array<{ k: string; ok: boolean; detail: string }> = [];
  const add = (k: string, ok: boolean, detail: unknown) => checks.push({ k, ok, detail: String(detail).slice(0, 54) });
  if (e.route !== undefined) add(`route=${e.route}`, data.workflowRoute === e.route, data.workflowRoute);
  if (e.internetUsed !== undefined) add('internetUsed', !!data.internetUsed === e.internetUsed, data.internetUsed);
  if (e.minConfidence !== undefined) add(`confidence>=${e.minConfidence}`, (data.confidence ?? 0) >= e.minConfidence, data.confidence);
  if (e.answerMatches) add(`answer matches /${e.answerMatches}/`, new RegExp(e.answerMatches, 'i').test(ans), ans);
  if (e.answerNotMatches) add(`answer avoids /${e.answerNotMatches}/`, !new RegExp(e.answerNotMatches, 'i').test(ans), ans);
  if (e.produced !== undefined) add('produced', (drive ? drive.produced : data.dispatchExecuted === true) === e.produced, drive ? drive.produced : data.dispatchExecuted);
  if (e.gateRefused !== undefined) add('gateRefused', (drive ? drive.gateRefused : false) === e.gateRefused, drive ? drive.gateRefused : false);
  return { ok: checks.length > 0 && checks.every((c) => c.ok), checks };
}

async function cmdScenarios(args: string[], flags: Flags): Promise<number> {
  let scenarios: Scenario[] = DEFAULT_SCENARIOS;
  if (args[0]) { try { scenarios = JSON.parse(readFileSync(args[0], 'utf8')); } catch { console.log(C.red(`cannot read scenarios file: ${args[0]}`)); return 2; } }
  let pass = 0; const out: any[] = [];
  for (const sc of scenarios) {
    let data: any; let drive: { produced: boolean; gateRefused: boolean } | null = null;
    if (sc.mode === 'drive') { const df = await driveFlow(sc.input); data = df.data; drive = df; }
    else { const r = await req('/api/conversation/turn', { body: { userText: sc.input, mode: 'text', userId: 'robbie' } }); data = r.body?.data ?? {}; }
    const ev = evalScenario(sc, data, drive);
    if (ev.ok) pass += 1;
    out.push({ name: sc.name, ok: ev.ok, checks: ev.checks });
    if (!flags.json) {
      console.log(`${ev.ok ? C.green('PASS') : C.red('FAIL')}  ${sc.name}`);
      ev.checks.forEach((c) => console.log(`      ${c.ok ? C.dim('✓') : C.red('✗')} ${c.k} ${C.dim('→ ' + c.detail)}`));
    }
  }
  if (flags.json) { console.log(JSON.stringify({ pass, total: scenarios.length, scenarios: out }, null, 2)); return pass === scenarios.length ? 0 : 1; }
  const tag = pass === scenarios.length ? C.green(`ALL ${pass}/${scenarios.length} PASS`) : C.yellow(`${pass}/${scenarios.length} passed`);
  console.log(`\n${tag}  ${C.dim(`(${BASE})`)}`);
  return pass === scenarios.length ? 0 : 1;
}

function cmdHelp(): number {
  console.log(`${C.bold('solomon')} — agent-first CLI over the live Solomon runtime  ${C.dim(`(${BASE})`)}

${C.bold('Commands')}
  ${C.cyan('health')}                         is the runtime up and accepting work
  ${C.cyan('turn')} "<text>"                  drive one governed conversation turn
      --conversation <id>          continue an existing conversation
      --voice                      mark the turn as voice mode
      --ack                        return the immediate acknowledgement only
      --wait-ms <ms>                total result budget (default: 165000)
      --user <id>                  speak as this user (default: robbie)
  ${C.cyan('create')} "<what to make>"        shorthand for a produce turn ("Make ...")
  ${C.cyan('feed')} [conversationId]          read the live turn feed
  ${C.cyan('gaps')}                           ask Solomon what capabilities it is missing (self-assessment + readiness)
  ${C.cyan('diagnose')} "<scenario>"          run a scenario and surface ROOT CAUSE (trace + guardrails + truthState)
  ${C.cyan('drive')} "<gated flow>"           autonomously drive a reversible gated flow past its gate (operator-sim)
  ${C.cyan('desktop')}                        headless desktop-side state — voice runtime, native device caps, foundation manifest
  ${C.cyan('voice-file')} <file.wav>          decode a RECORDED wav via real local STT, then run the governed voice turn (proves audio→transcript→turn, no live mic)
  ${C.cyan('ghost')} "<words>" | catalog         Kingmaker acts where the app is open (same turn + lane as voice; a press is only proposed) / the CRM machine catalog
  ${C.cyan('scenarios')} [file.json]          run a suite of gated/ungated flows and JUDGE each (built-in default, or your JSON)
  ${C.cyan('help')}                           this

${C.bold('Global flags')}
  --json                           raw JSON output (for machine/agent use)

${C.dim('SOLOMON_URL overrides the base URL. This CLI never bypasses the real-money / irreversible-external gates.')}`);
  return 0;
}

// ── arg parsing ──────────────────────────────────────────────────────────────
function parse(argv: string[]): { command: string; args: string[]; flags: Flags } {
  const [command = 'help', ...rest] = argv;
  const args: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else {
      args.push(tok);
    }
  }
  return { command, args, flags };
}

async function main(): Promise<void> {
  const { command, args, flags } = parse(process.argv.slice(2));
  const commands: Record<string, (a: string[], f: Flags) => Promise<number> | number> = {
    health: cmdHealth,
    turn: cmdTurn,
    create: cmdCreate,
    poster: cmdCreate,
    feed: cmdFeed,
    gaps: cmdGaps,
    diagnose: cmdDiagnose,
    drive: cmdDrive,
    desktop: cmdDesktop,
    voice: cmdDesktop,
    'voice-file': cmdVoiceFile,
    ghost: cmdGhost,
    scenarios: cmdScenarios,
    suite: cmdScenarios,
    help: () => cmdHelp(),
  };
  const run = commands[command];
  if (!run) { console.log(C.red(`unknown command: ${command}`)); cmdHelp(); process.exit(2); }
  const code = await run(args, flags);
  exitAfterFlush(code ?? 0);
}

// process.exit() discards stdout still queued for a PIPE — a --json turn over 64 KB (a
// proposed diff) reached sbench truncated and unparseable. Exit only once every prior write
// has been handed to the OS (write callbacks fire in order).
function exitAfterFlush(code: number): void {
  process.stdout.write('', () => process.exit(code));
}

main().catch((e) => { console.error(C.red(e instanceof Error ? e.stack ?? e.message : String(e))); process.exit(1); });
