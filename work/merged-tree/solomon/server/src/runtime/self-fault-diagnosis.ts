// SELF-FAULT DIAGNOSIS — the operator says one of Solomon's OWN functions is failing ("you're not
// recognizing your wake word… barge-in doesn't stop you… troubleshoot yourself") and Solomon answers with
// a ROOT CAUSE and a PROPOSED repair, read from its own evidence instead of the web:
//   • the desktop voice log (voice-debug.log, written by the Electron main process on this machine) —
//     the current session's wake / barge-in / speech-to-text / text-to-speech events and turn outcomes;
//   • the desktop's cached health snapshot (microphone permission, voice pipeline flags);
//   • launch timings (launch-timings.json) for "you're slow / startup takes forever";
//   • the server's feature-readiness registry and the grounding diagnosis for engine / search faults;
//   • a LOCAL COMPONENT PROBE where one exists — for the wake word, the real wake detector is run on a
//     synthesized clip of the wake phrase with the operator's live keyword line PLUS every spelling of the
//     wake name the model's vocabulary allows. If the live line stays silent while another spelling fires,
//     that spelling IS the repair (2026-10-01: the live line was "▁SO LO MO N", the model emits "▁SO LO M ON").
//
// READ-ONLY by construction: it reads logs and files, and the probe runs a SEPARATE detector process on
// temp files. It never edits the keyword file, a setting, or code, and never restarts anything. Every
// repair it names is a proposal (requiresApproval:true, applied:false) — the operator confirms, and a code
// fix goes through the usual PR. A probe that cannot run or does not finish inside the turn budget is
// reported as such; the diagnosis then stands on the log evidence alone, at a lower confidence.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DesktopHealthSnapshot } from './self-assessment-engine.js';

export type SelfFaultComponent =
  | 'wake'
  | 'barge-in'
  | 'hearing'
  | 'speaking'
  | 'grounding'
  | 'latency'
  | 'gods-eye'
  | 'codegen'
  | 'titan'
  | 'crm'
  | 'mac-control';

export const COMPONENT_LABELS: Record<SelfFaultComponent, string> = {
  wake: 'wake word',
  'barge-in': 'barge-in',
  hearing: 'hearing (speech-to-text)',
  speaking: 'speaking (text-to-speech)',
  grounding: 'web research',
  latency: 'speed',
  'gods-eye': "Ronin Atlas",
  codegen: 'CodeGen',
  titan: 'Titan',
  crm: 'CRM',
  'mac-control': 'Mac control',
};

// Symptom words → the component they implicate. "voice" alone implicates the whole voice path.
const SYMPTOMS: Array<{ components: SelfFaultComponent[]; pattern: RegExp }> = [
  { components: ['wake'], pattern: /\bwak(?:e|es|ing)\b|\bhot\s*words?\b|\b(?:say|said|call|called)\s+(?:your\s+name|(?:hey\s+)?solomon)\b|\bactivat\w*|\btrigger\w*/i },
  { components: ['barge-in'], pattern: /\bbarge[\s-]*in\b|\binterrupt\w*|\btalk\w*\s+over\b|\bcut\w*\s+(?:me\s+)?off\b|\b(?:doesn'?t|won'?t|don'?t|never|not)\s+stop\w*|\bkeeps?\s+talking\b|\bstop\s+command\b/i },
  { components: ['hearing'], pattern: /\b(?:hear|hearing)\s+me\b|\byou\s+(?:can'?t|don'?t|aren'?t|never|didn'?t)\s+hear\b|\blisten\w*|\bmic(?:rophone)?s?\b|\bpick\w*\s+(?:me\s+)?up\b|\btranscri\w*|\bunderstand\w*\s+(?:me|what|my)\b|\bspeech[\s-]to[\s-]text\b|\bstt\b|\brecogni[sz]\w*\s+(?:me|my\s+voice|what\s+i)\b/i },
  { components: ['speaking'], pattern: /\bi\s+can'?t\s+hear\s+you\b|\bspeak\w*|\btalk\w*(?!\s+over)\b|\bsilent\b|\bno\s+sound\b|\btext[\s-]to[\s-]speech\b|\btts\b|\bspeakers?\b/i },
  { components: ['wake', 'hearing', 'speaking'], pattern: /\bvoice\b(?!\s+(?:memo|mail|message))/i },
  { components: ['grounding'], pattern: /\bsources?\b|\b(?:web\s+)?search\w*|\bresearch\w*|\binternet\b|\bthe\s+web\b|\bonline\b|\blook\s+(?:things\s+)?up\b|\bground\w*/i },
  { components: ['latency'], pattern: /\bslow\w*|\blag\w*|\btaking\s+(?:so\s+|too\s+)?(?:long|forever)\b|\btakes?\s+(?:so\s+|too\s+)?(?:long|forever)\b|\bfreez\w*|\bhang\w*|\bstart\s*up\b|\blaunch\w*|\bboot\w*|\bresponse\s+time\b|\blatency\b/i },
  { components: ['gods-eye'], pattern: /\bgod['’]?s\s*eye\b|\bron+[aeio]n[\s-]*atlas\b|\bglobe\b/i },
  { components: ['codegen'], pattern: /\bcode\s*gen\b/i },
  { components: ['titan'], pattern: /\btitan\b|\bblender\b/i },
  { components: ['crm'], pattern: /\bcrm\b/i },
  { components: ['mac-control'], pattern: /\bmac\s+control\b|\bcontrol\s+(?:my|the)\s+(?:mac|computer|screen)\b/i },
];

/** The components a self-fault report names, in the order they first appear in the utterance. */
export function extractSelfFaultSymptoms(transcript: string): SelfFaultComponent[] {
  const s = String(transcript || '');
  const hits: Array<{ at: number; components: SelfFaultComponent[] }> = [];
  for (const { components, pattern } of SYMPTOMS) {
    const m = pattern.exec(s);
    if (m) hits.push({ at: m.index, components });
  }
  hits.sort((a, b) => a.at - b.at);
  const out: SelfFaultComponent[] = [];
  for (const h of hits) for (const c of h.components) if (!out.includes(c)) out.push(c);
  return out;
}

// ── evidence: where the desktop keeps it ─────────────────────────────────────────────────────────
export interface SelfEvidencePaths {
  userData: string;
  voiceLog: string;
  launchTimings: string;
  wakePhraseFile: string;
  /** keyword files the desktop may be using, most specific first (custom userData file wins, as in main.mjs). */
  wakeKeywordCandidates: string[];
  voiceRuntime: string | null;
}

const MAC_APP_VOICE_RUNTIME = '/Applications/Solomon.app/Contents/Resources/voice-runtime';

export function resolveSelfEvidencePaths(env: NodeJS.ProcessEnv = process.env, execPath: string = process.execPath): SelfEvidencePaths {
  const turns = String(env.SOLOMON_VOICE_TURNS_PATH ?? '').trim();
  const userData = String(env.SOLOMON_DESKTOP_USER_DATA ?? '').trim()
    || (turns ? dirname(turns) : '')
    || (platform() === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'solomon-desktop') : '');
  // The packaged backend runs under the app's own binary (…/Solomon.app/Contents/MacOS/Solomon), so its
  // voice runtime sits beside it in Resources. A dev server falls back to the installed app's runtime.
  const bundle = execPath.match(/^(.*?\.app)\/Contents\/MacOS\//)?.[1];
  const voiceRuntime = String(env.SOLOMON_VOICE_RUNTIME_DIR ?? '').trim()
    || (bundle && existsSync(join(bundle, 'Contents', 'Resources', 'voice-runtime')) ? join(bundle, 'Contents', 'Resources', 'voice-runtime') : '')
    || (platform() === 'darwin' && existsSync(MAC_APP_VOICE_RUNTIME) ? MAC_APP_VOICE_RUNTIME : '')
    || null;
  const kw = [
    userData ? join(userData, 'solomon-wake-keywords.txt') : '',
    String(env.SOLOMON_WAKE_KEYWORDS ?? '').trim(),
    voiceRuntime ? join(voiceRuntime, 'solomon-wake-keywords.txt') : '',
  ].filter(Boolean);
  return {
    userData,
    voiceLog: userData ? join(userData, 'voice-debug.log') : '',
    launchTimings: userData ? join(userData, 'launch-timings.json') : '',
    wakePhraseFile: userData ? join(userData, 'wake-word.txt') : '',
    wakeKeywordCandidates: kw,
    voiceRuntime,
  };
}

/** The last `maxBytes` of a file (a log can be large; the current session is at the end). '' if unreadable. */
export function readFileTail(path: string, maxBytes = 512 * 1024): string {
  if (!path) return '';
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* */ }
  }
}

// ── evidence: the voice log ──────────────────────────────────────────────────────────────────────
export interface VoiceTurnOutcome { at: number; outcome: string; stalledAt: string | null; reason: string | null }
export interface VoiceLogSummary {
  /** epoch ms of the current session's start (last electron_ready), null if the log has none */
  sessionStartedAt: number | null;
  lastEventAt: number | null;
  events: number;
  wakeModelLoaded: boolean;
  wakeArmed: boolean;
  /** epoch ms the detector armed this session */
  wakeArmedAt: number | null;
  wakeAccepted: number;
  wakeInterrupts: number;
  bargeIns: number;
  wakeErrors: string[];
  controlKeywordsOmitted: string[];
  pcmFramesForwarded: number | null;
  /** current privacy-mute state from the last mute/unmute event; null if never toggled this session */
  privacyMuted: boolean | null;
  microphonePermission: string | null;
  sttStartTimeouts: Array<{ phase: string; elapsedMs: number }>;
  residentFallbacks: number;
  /** true when the last speech-warm event this session was a success */
  speechWarmReady: boolean | null;
  /** speech-warm failures after the last success */
  speechWarmFailures: Array<{ reason: string; stage: string | null }>;
  turns: VoiceTurnOutcome[];
  launchStages: Record<string, { atMs: number | null; outcome: string; reason: string | null }>;
}

const LOG_LINE = /^(\d{12,14})\s+\[([\w-]+)\]\s+(\{.*\})\s*$/;

export function analyzeVoiceLog(text: string): VoiceLogSummary {
  const parsed: Array<{ at: number; tag: string; ev: Record<string, unknown> }> = [];
  for (const line of String(text || '').split('\n')) {
    const m = LOG_LINE.exec(line);
    if (!m) continue;
    try { parsed.push({ at: Number(m[1]), tag: m[2], ev: JSON.parse(m[3]) as Record<string, unknown> }); } catch { /* not JSON */ }
  }
  let start = 0;
  for (let i = parsed.length - 1; i >= 0; i -= 1) {
    if (parsed[i].tag === 'startup' && parsed[i].ev.event === 'electron_ready') { start = i; break; }
  }
  const session = parsed.slice(start);
  const out: VoiceLogSummary = {
    sessionStartedAt: start > 0 || (parsed[0]?.tag === 'startup' && parsed[0]?.ev.event === 'electron_ready') ? parsed[start].at : null,
    lastEventAt: session.length ? session[session.length - 1].at : null,
    events: session.length,
    wakeModelLoaded: false,
    wakeArmed: false,
    wakeArmedAt: null,
    wakeAccepted: 0,
    wakeInterrupts: 0,
    bargeIns: 0,
    wakeErrors: [],
    controlKeywordsOmitted: [],
    pcmFramesForwarded: null,
    privacyMuted: null,
    microphonePermission: null,
    sttStartTimeouts: [],
    residentFallbacks: 0,
    speechWarmReady: null,
    speechWarmFailures: [],
    turns: [],
    launchStages: {},
  };
  const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  for (const { at, tag, ev } of session) {
    const event = str(ev.event) ?? str(ev.e) ?? str(ev.t);
    if (typeof ev.pcmFramesForwarded === 'number') out.pcmFramesForwarded = Math.max(out.pcmFramesForwarded ?? 0, ev.pcmFramesForwarded);
    if (event === 'wake.model_loaded') out.wakeModelLoaded = true;
    if (event === 'wake.armed') { out.wakeArmed = true; out.wakeArmedAt ??= at; }
    if (event === 'wake.accepted') out.wakeAccepted += 1;
    if (event === 'wake.interrupt_detected') out.wakeInterrupts += 1;
    if (event === 'barge_in' || event === 'wake.barge_in') out.bargeIns += 1;
    if (event === 'wake.detector_error') out.wakeErrors.push(str(ev.reason) ?? 'detector_error');
    if (event === 'transition' && str(ev.reason)?.startsWith('wake_')) out.wakeErrors.push(String(ev.reason));
    if (event === 'control_keywords_omitted' && Array.isArray(ev.omitted)) out.controlKeywordsOmitted = ev.omitted.map(String);
    if (event === 'privacy_muted') out.privacyMuted = true;
    if (event === 'privacy_unmuted') out.privacyMuted = false;
    if (tag === 'permissions' && str(ev.microphone)) out.microphonePermission = String(ev.microphone);
    if (event === 'stt_start_timeout') out.sttStartTimeouts.push({ phase: str(ev.phase) ?? 'unknown', elapsedMs: Number(ev.elapsedMs) || 0 });
    if (event === 'resident_fallback') out.residentFallbacks += 1;
    if (event === 'speech_warm_ready') { out.speechWarmReady = true; out.speechWarmFailures = []; }
    if (event === 'speech_warm_failed') { out.speechWarmReady = false; out.speechWarmFailures.push({ reason: str(ev.reason) ?? 'unknown', stage: str(ev.stage) }); }
    if (tag === 'voice-turn' && str(ev.outcome)) out.turns.push({ at, outcome: String(ev.outcome), stalledAt: str(ev.stalledAt), reason: str(ev.reason) });
    if (event === 'launch_stage' && str(ev.stage)) {
      out.launchStages[String(ev.stage)] = { atMs: typeof ev.atMs === 'number' ? ev.atMs : null, outcome: str(ev.outcome) ?? 'unknown', reason: str(ev.reason) };
    }
  }
  // The arm stage in the launch record counts as armed even when the detector's own event scrolled away.
  if (!out.wakeArmed && out.launchStages.wake_armed?.outcome === 'done') out.wakeArmed = true;
  return out;
}

// ── evidence: launch timings ─────────────────────────────────────────────────────────────────────
export interface LaunchTimingSummary {
  last: Record<string, number> | null;
  lastAt: string | null;
  /** median offset per stage over the earlier runs */
  typical: Record<string, number>;
  runs: number;
}

export function summarizeLaunchTimings(json: unknown): LaunchTimingSummary {
  const runs = Array.isArray((json as { runs?: unknown })?.runs) ? (json as { runs: Array<{ at?: string; offsets?: Record<string, number> }> }).runs : [];
  if (!runs.length) return { last: null, lastAt: null, typical: {}, runs: 0 };
  const last = runs[runs.length - 1];
  const earlier = runs.slice(0, -1);
  const typical: Record<string, number> = {};
  for (const stage of Object.keys(last.offsets ?? {})) {
    const vals = earlier.map((r) => r.offsets?.[stage]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
    if (vals.length) typical[stage] = vals[Math.floor(vals.length / 2)];
  }
  return { last: last.offsets ?? null, lastAt: last.at ?? null, typical, runs: runs.length };
}

// ── evidence: the wake keyword file ──────────────────────────────────────────────────────────────
export interface WakeKeywordLine { tokens: string; id: string }
const CONTROL_IDS = new Set(['solomon_stop', 'solomon_go_quiet', 'solomon_stand_down']);

export function parseWakeKeywordFile(text: string): { wake: WakeKeywordLine[]; controls: WakeKeywordLine[] } {
  const wake: WakeKeywordLine[] = [];
  const controls: WakeKeywordLine[] = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const at = line.lastIndexOf('@');
    if (!line || at <= 0) continue;
    const entry = { tokens: line.slice(0, at).trim(), id: line.slice(at + 1).trim() };
    (CONTROL_IDS.has(entry.id) ? controls : wake).push(entry);
  }
  return { wake, controls };
}

/** Every way `word` can be spelled from the model's vocabulary, as sentencepiece pieces ("▁SO LO M ON"). */
export function enumerateSegmentations(word: string, vocab: Set<string>, cap = 64): string[] {
  const s = `▁${String(word).toUpperCase()}`;
  const out: string[] = [];
  const walk = (i: number, acc: string[]): void => {
    if (out.length >= cap) return;
    if (i === s.length) { out.push(acc.join(' ')); return; }
    for (let j = s.length; j > i; j -= 1) {
      const piece = s.slice(i, j);
      if (vocab.has(piece)) walk(j, [...acc, piece]);
    }
  };
  walk(0, []);
  return out;
}

const SUMMON_WORDS = new Set(['HEY', 'OK', 'OKAY', 'HI']);
export function bareWakeWords(phrase: string): string[] {
  const words = String(phrase || '').toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length > 1 && SUMMON_WORDS.has(words[0]) ? words.slice(1) : words;
}

// ── the wake probe ───────────────────────────────────────────────────────────────────────────────
export interface WakeProbeResult {
  ran: boolean;
  /** why it did not run / did not finish — honest, never a fabricated pass */
  skipped?: string;
  ms: number;
  clips: string[];
  /** live wake line ids that fired on at least one clip */
  liveFired: string[];
  /** candidate spellings that fired (tokens) */
  candidatesFired: string[];
  candidatesTested: number;
  detectorError?: string;
}

export interface WakeProbeSpec {
  command: string;
  args: string[];
  modelDir: string;
  liveLines: WakeKeywordLine[];
  phrase: string;
  budgetMs: number;
}

export function resolveWakeSpotter(paths: SelfEvidencePaths, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[]; modelDir: string } | null {
  if (paths.voiceRuntime) {
    const exe = join(paths.voiceRuntime, 'solomon-wake-spotter');
    let model = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
    try { model = String(JSON.parse(readFileSync(join(paths.voiceRuntime, 'manifest.json'), 'utf8')).model || model); } catch { /* default */ }
    const modelDir = join(paths.voiceRuntime, 'models', model);
    if (existsSync(exe) && existsSync(join(modelDir, 'tokens.txt'))) return { command: exe, args: [], modelDir };
  }
  const py = String(env.SOLOMON_WAKE_PY ?? '').trim();
  const modelDir = String(env.SOLOMON_WAKE_MODEL_DIR ?? '').trim();
  const script = String(env.SOLOMON_WAKE_SCRIPT ?? '').trim()
    || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'voice-sidecar', 'wake_spotter.py');
  if (py && modelDir && existsSync(py) && existsSync(script) && existsSync(join(modelDir, 'tokens.txt'))) return { command: py, args: [script], modelDir };
  return null;
}

function synthesizeClip(text: string, out: string, timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    const p = spawn('say', ['-o', out, '--file-format=WAVE', '--data-format=LEI16@16000', text], { stdio: 'ignore' });
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* */ } done(false); }, timeoutMs);
    p.on('error', () => { clearTimeout(t); done(false); });
    p.on('close', (code) => { clearTimeout(t); done(code === 0 && existsSync(out)); });
  });
}

/**
 * Run the real wake detector on synthesized clips of the wake phrase with the live keyword line(s) and every
 * vocabulary spelling of the bare name. One detector process (model load is the slow part — ~30-50 s under
 * swap on 8 GB); the whole process group is killed at the budget. Writes only to a temp dir it removes.
 */
export async function runWakeProbe(spec: WakeProbeSpec): Promise<WakeProbeResult> {
  const t0 = Date.now();
  const base: WakeProbeResult = { ran: false, ms: 0, clips: [], liveFired: [], candidatesFired: [], candidatesTested: 0 };
  if (platform() !== 'darwin') return { ...base, skipped: 'no local speech synthesizer to make a test clip on this OS' };
  if (!spec.liveLines.length) return { ...base, skipped: 'no wake keyword line found to test' };
  let vocab: Set<string>;
  try {
    vocab = new Set(readFileSync(join(spec.modelDir, 'tokens.txt'), 'utf8').split('\n').map((l) => l.split(/\s+/)[0]).filter(Boolean));
  } catch {
    return { ...base, skipped: 'the wake model vocabulary (tokens.txt) is unreadable' };
  }
  const dir = mkdtempSync(join(tmpdir(), 'solomon-self-probe-'));
  try {
    const bare = bareWakeWords(spec.phrase);
    const phrases = [...new Set([spec.phrase, bare.join(' ')].map((p) => p.trim()).filter(Boolean))];
    const clips: string[] = [];
    for (const [i, p] of phrases.entries()) {
      const wav = join(dir, `clip-${i}.wav`);
      if (await synthesizeClip(p, wav, Math.min(15_000, spec.budgetMs))) clips.push(wav);
    }
    if (!clips.length) return { ...base, ms: Date.now() - t0, skipped: 'could not synthesize a test clip of the wake phrase' };
    // Candidate spellings of the bare name (one word: every spelling; several words: each word's spellings
    // with the other words at their first spelling — bounded, and enough to find a mis-split word).
    const perWord = bare.map((w) => enumerateSegmentations(w, vocab, 48));
    const candidates = new Set<string>();
    for (const [wi, segs] of perWord.entries()) {
      for (const seg of segs) candidates.add(perWord.map((s, j) => (j === wi ? seg : s[0] ?? '')).join(' ').trim());
    }
    const live = new Set(spec.liveLines.map((l) => l.tokens));
    const candList = [...candidates].filter((c) => c && !live.has(c)).slice(0, 64);
    const lines = [
      ...spec.liveLines.map((l, i) => `${l.tokens} @live_${i}`),
      ...candList.map((c, i) => `${c} @cand_${i}`),
    ];
    const kwFile = join(dir, 'keywords.txt');
    writeFileSync(kwFile, `${lines.join('\n')}\n`);
    const remaining = spec.budgetMs - (Date.now() - t0);
    if (remaining < 3_000) return { ...base, ms: Date.now() - t0, clips: clips.map((c) => c.split('/').pop() ?? c), skipped: 'turn budget spent before the detector could load' };
    const fired = await driveSpotter(spec, kwFile, clips, remaining, dir);
    const liveFired = [...new Set(fired.ids.filter((id) => id.startsWith('live_')).map((id) => spec.liveLines[Number(id.slice(5))]?.id ?? id))];
    const candidatesFired = [...new Set(fired.ids.filter((id) => id.startsWith('cand_')).map((id) => candList[Number(id.slice(5))]).filter(Boolean))];
    return {
      ran: fired.finished,
      skipped: fired.finished ? undefined : (fired.error ? `detector failed: ${fired.error}` : `detector did not finish inside the ${Math.round(remaining / 1000)} s budget`),
      ms: Date.now() - t0,
      clips: phrases,
      liveFired,
      candidatesFired,
      candidatesTested: candList.length,
      detectorError: fired.error,
    };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
  }
}

function driveSpotter(spec: WakeProbeSpec, kwFile: string, clips: string[], budgetMs: number, scratchDir: string): Promise<{ finished: boolean; ids: string[]; error?: string }> {
  return new Promise((done) => {
    const ids: string[] = [];
    let settled = false;
    let resolved = false;
    let outcome = false;
    let error: string | undefined;
    // The packaged spotter is a PyInstaller one-file binary: each launch unpacks ~93 MB into $TMPDIR/_MEI*,
    // and a killed launch never removes it (2026-10-01: leaked copies filled the disk). Unpack into the
    // probe's own scratch dir, which runWakeProbe always deletes, and resolve only once the process is gone.
    const proc = spawn(spec.command, spec.args, {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, TMPDIR: scratchDir, SOLOMON_WAKE_MODEL_DIR: spec.modelDir, SOLOMON_WAKE_KEYWORDS: kwFile, SOLOMON_WAKE_SESSION: 'self-diagnosis-probe' },
    });
    const killGroup = (): void => { try { if (proc.pid) process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ } };
    const resolveOnce = (): void => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      clearTimeout(grace);
      done({ finished: outcome, ids, error });
    };
    let grace: ReturnType<typeof setTimeout> | undefined;
    // A clean finish asks the detector to shut down and gives it a moment to exit on its own; anything
    // else (budget spent, detector error) kills the whole process group at once.
    const finish = (finished: boolean): void => {
      if (settled) return;
      settled = true;
      outcome = finished;
      clearTimeout(timer);
      if (!finished) killGroup();
      grace = setTimeout(() => { killGroup(); setTimeout(resolveOnce, 2_000).unref?.(); }, finished ? 3_000 : 2_000);
    };
    const timer = setTimeout(() => finish(false), budgetMs);
    const send = (cmd: object): void => { try { proc.stdin?.write(`${JSON.stringify(cmd)}\n`); } catch { /* closed */ } };
    let buf = '';
    let candidatesSeen = 0;
    let loaded = false;
    proc.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (ev.event === 'wake.model_loaded') {
          loaded = true;
          send({ op: 'arm_wake' });
          for (const clip of clips) { send({ op: 'push_wav', path: clip, audioSource: 'fixture' }); send({ op: 'reset_refractory' }); }
          send({ op: 'get_wake_readiness' });
        } else if (ev.event === 'wake.detector_error') {
          error = String(ev.reason ?? 'detector_error');
          finish(false);
        } else if (ev.event === 'wake.candidate') {
          candidatesSeen += 1;
        } else if (ev.event === 'wake.accepted' && typeof ev.phraseId === 'string') {
          ids.push(ev.phraseId);
        } else if (ev.event === 'wake.readiness' && candidatesSeen >= clips.length) {
          // The readiness reply is queued after every clip, so all detections are in.
          send({ op: 'shutdown' });
          finish(true);
        }
      }
    });
    proc.on('error', (e) => { error = e.message; finish(false); resolveOnce(); });
    proc.on('close', (code) => {
      if (!settled && candidatesSeen < clips.length) error ??= loaded ? `exited early (code ${code})` : `exited before loading its model (code ${code})`;
      finish(!error && candidatesSeen >= clips.length);
      resolveOnce();
    });
  });
}

// ── diagnosis ────────────────────────────────────────────────────────────────────────────────────
export interface SelfFaultFinding {
  component: SelfFaultComponent;
  /** false when the evidence shows this part working — then rootCause says where the fault is NOT */
  faulty: boolean;
  rootCause: string;
  evidence: string[];
  /** the repair Solomon proposes — never applied by this lane */
  proposedRepair: string | null;
  requiresApproval: boolean;
  applied: false;
  confidence: number;
}

export interface SelfFaultDiagnosis {
  symptoms: SelfFaultComponent[];
  findings: SelfFaultFinding[];
  probes: Array<{ name: string; ran: boolean; ms: number; detail: string }>;
  spoken: string;
  confidence: number;
}

export interface SelfFaultDeps {
  paths?: SelfEvidencePaths;
  readText?: (path: string) => string;
  desktop?: () => DesktopHealthSnapshot | undefined;
  wakeProbe?: (spec: WakeProbeSpec) => Promise<WakeProbeResult>;
  featureReadiness?: () => Promise<Record<string, { state: string; cause?: string; fix?: string; stage?: string; percent?: number; code?: string }>>;
  groundingDiagnosis?: (query: string, budgetMs: number) => Promise<{ cause: string; fix: string; checks: Array<{ check: string; ok: boolean; detail: string }> }>;
  now?: () => number;
}

export interface SelfFaultInput {
  transcript: string;
  symptoms?: SelfFaultComponent[];
  mode?: 'voice' | 'text';
  /** total budget for probes; the log/file reads are instant */
  budgetMs?: number;
  /** progress lines for the turn feed */
  onProgress?: (line: string) => void;
  deps?: SelfFaultDeps;
}

const secs = (ms: number): string => `${Math.round(ms / 1000)} s`;
const ago = (now: number, at: number | null): string => {
  if (at === null) return 'at an unknown time';
  const m = Math.round((now - at) / 60_000);
  return m < 1 ? 'under a minute ago' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

function defaultReadText(path: string): string {
  return readFileTail(path, 512 * 1024);
}

export async function diagnoseSelfFault(input: SelfFaultInput): Promise<SelfFaultDiagnosis> {
  const deps = input.deps ?? {};
  const now = (deps.now ?? Date.now)();
  const paths = deps.paths ?? resolveSelfEvidencePaths();
  const readText = deps.readText ?? defaultReadText;
  const symptoms = input.symptoms?.length ? input.symptoms : extractSelfFaultSymptoms(input.transcript);
  const budgetMs = input.budgetMs ?? (input.mode === 'voice' ? 25_000 : 75_000);
  const deadline = Date.now() + budgetMs;
  const progress = input.onProgress ?? (() => undefined);
  const findings: SelfFaultFinding[] = [];
  const probes: SelfFaultDiagnosis['probes'] = [];
  // The parts to check: what the operator named, plus the next stage when the evidence clears the named
  // one ("I say Solomon and nothing happens" with a working wake word is a speech-to-text fault).
  const components = [...symptoms];

  const voiceParts = components.filter((c) => c === 'wake' || c === 'barge-in' || c === 'hearing' || c === 'speaking');
  let log: VoiceLogSummary | null = null;
  let desktop: DesktopHealthSnapshot | undefined;
  if (voiceParts.length || components.includes('latency')) {
    progress('Reading my voice log and launch timings');
    const text = readText(paths.voiceLog);
    log = text ? analyzeVoiceLog(text) : null;
    try { desktop = deps.desktop?.(); } catch { desktop = undefined; }
  }
  const micPermission = desktop?.permissions?.microphone ?? log?.microphonePermission ?? null;
  const micDenied = micPermission !== null && /denied|restricted/i.test(micPermission);
  const noLog = (component: SelfFaultComponent): SelfFaultFinding => ({
    component, faulty: false, applied: false, requiresApproval: false, confidence: 0.3, proposedRepair: null,
    rootCause: 'I could not read my desktop voice log, so I cannot see what the voice path did',
    evidence: [`voice log not readable at ${paths.voiceLog || '(no desktop data folder found)'}`],
  });
  const sessionNote = log ? `this session started ${ago(now, log.sessionStartedAt)} (${log.events} voice events)` : '';

  // ── wake word ──
  let wakeHealthy: boolean | null = null;
  let wakeCause: string | null = null;
  if (components.includes('wake')) {
    const kwPath = paths.wakeKeywordCandidates.find((p) => readText(p).trim()) ?? null;
    const kw = kwPath ? parseWakeKeywordFile(readText(kwPath)) : { wake: [], controls: [] };
    const phrase = (paths.wakePhraseFile ? readText(paths.wakePhraseFile).trim() : '') || 'Hey Solomon';
    const evidence: string[] = [];
    if (log) {
      evidence.push(`${sessionNote}; detector ${log.wakeArmed ? `armed ${ago(now, log.wakeArmedAt)}` : 'never armed'}, ${log.wakeAccepted} wake(s) accepted since`);
      if (log.pcmFramesForwarded !== null) evidence.push(`${log.pcmFramesForwarded} microphone frames reached the detector`);
      if (log.wakeErrors.length) evidence.push(`detector errors: ${[...new Set(log.wakeErrors)].join(', ')}`);
    }
    if (kw.wake.length) evidence.push(`live wake line${kw.wake.length > 1 ? 's' : ''} (${kwPath}): ${kw.wake.map((l) => `"${l.tokens}" @${l.id}`).join('; ')}`);
    const mapPath = paths.voiceRuntime ? join(paths.voiceRuntime, 'wake-token-map.tsv') : null;
    const mapShipped = mapPath ? existsSync(mapPath) : null;

    let probe: WakeProbeResult | null = null;
    const spotter = deps.wakeProbe ? { command: 'injected', args: [], modelDir: '' } : resolveWakeSpotter(paths);
    if (!spotter) {
      probes.push({ name: 'wake detector probe', ran: false, ms: 0, detail: 'no wake detector binary/model found on this machine' });
    } else if (!kw.wake.length) {
      probes.push({ name: 'wake detector probe', ran: false, ms: 0, detail: 'no live wake keyword line to test' });
    } else {
      progress(`Running my wake detector on a synthesized "${phrase}" clip with my live keyword line and every spelling of the name my model allows`);
      const spec: WakeProbeSpec = { ...spotter, liveLines: kw.wake, phrase, budgetMs: Math.max(0, deadline - Date.now()) };
      try { probe = await (deps.wakeProbe ?? runWakeProbe)(spec); } catch (e) { probe = { ran: false, skipped: (e as Error).message, ms: 0, clips: [], liveFired: [], candidatesFired: [], candidatesTested: 0 }; }
      probes.push({
        name: 'wake detector probe',
        ran: probe.ran,
        ms: probe.ms,
        detail: probe.ran
          ? `clips ${probe.clips.map((c) => `"${c}"`).join(', ')}: live line ${probe.liveFired.length ? 'FIRED' : 'silent'}; ${probe.candidatesFired.length ? `fired instead: ${probe.candidatesFired.map((c) => `"${c}"`).join(', ')}` : 'no other spelling fired'} (${probe.candidatesTested} spellings tested, ${secs(probe.ms)})`
          : `did not complete: ${probe.skipped ?? 'unknown'}`,
      });
    }
    const probeLine = probes[probes.length - 1]?.name === 'wake detector probe' ? probes[probes.length - 1].detail : null;
    if (probeLine && probe) evidence.push(`probe: ${probeLine}`);

    let finding: SelfFaultFinding;
    if (micDenied) {
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.9, evidence: [`microphone permission: ${micPermission}`, ...evidence],
        rootCause: 'macOS is not giving me the microphone, so the wake detector hears nothing',
        proposedRepair: 'Allow Solomon under System Settings → Privacy & Security → Microphone, then relaunch me. I cannot change that setting myself.' };
    } else if (log?.privacyMuted) {
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.85, evidence: ['the last mic event this session was privacy_muted', ...evidence],
        rootCause: 'my microphone is privacy-muted, so nothing reaches the wake detector',
        proposedRepair: 'Unmute me (the mic toggle on the orb). I will not unmute myself.' };
    } else if (probe?.ran && !probe.liveFired.length && probe.candidatesFired.length) {
      const fix = probe.candidatesFired[0];
      const live = kw.wake[0];
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.9, evidence: [
        ...evidence,
        ...(mapShipped === false ? [`wake-token-map.tsv is missing from the voice runtime (${paths.voiceRuntime}) — without it the desktop's keyword compiler falls back to a greedy longest-match split`] : []),
      ],
        rootCause: `my wake keyword is spelled in tokens my model never emits: the live line is "${live.tokens}", but on "${phrase}" the model fires on "${fix}". The detector is fine — it is waiting for a token sequence that cannot occur`,
        proposedRepair: `Rewrite the wake line to "${fix} @${live.id}" and make the desktop compile wake keywords with the model's own segmentation${mapShipped === false ? ' (ship wake-token-map.tsv in the packaged voice runtime, or segment from the model\'s bpe.model)' : ''} so a relaunch does not regenerate the bad spelling. Not applied — it is a code and config change that waits for your confirm.` };
    } else if (probe?.ran && !probe.liveFired.length) {
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.6, evidence,
        rootCause: `the wake detector loaded but fired on no spelling of "${bareWakeWords(phrase).join(' ').toLowerCase()}" in a synthesized clip, so the fault is in the detector or its model rather than the keyword spelling`,
        proposedRepair: 'Re-verify the packaged voice runtime against its checksums and reinstall it if any file differs; if it verifies, re-record the wake test with your own voice to rule out the synthesized voice. Not applied.' };
    } else if (probe?.ran && probe.liveFired.length) {
      wakeHealthy = true;
      const noFrames = log?.pcmFramesForwarded === 0;
      finding = log && log.wakeAccepted > 0
        ? { component: 'wake', faulty: false, applied: false, requiresApproval: false, confidence: 0.85, evidence, proposedRepair: null,
          rootCause: `the wake word works: my detector fired on the synthesized clip and accepted ${log.wakeAccepted} wake(s) from your microphone this session, so the break is after the wake` }
        : noFrames
          ? { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.8, evidence,
            rootCause: 'the detector and keyword are fine (they fired on a test clip), but no microphone audio is reaching the detector',
            proposedRepair: 'Relaunch me so the microphone stream reconnects; if it stays at zero frames, re-grant the microphone. Not applied.' }
          : { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.6, evidence,
            rootCause: 'the detector and keyword fire on a clean test clip but not on your live voice, so the live audio is too quiet or noisy for the current threshold',
            proposedRepair: 'Lower the wake threshold one step (0.15 → 0.10) and test from where you usually sit. Not applied.' };
    } else if (log && log.wakeErrors.length && !log.wakeModelLoaded) {
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.75, evidence,
        rootCause: `my wake detector never loaded this session (${[...new Set(log.wakeErrors)].join(', ')})`,
        proposedRepair: 'Relaunch me; if the detector still fails to load, reinstall the voice runtime. Not applied.' };
    } else if (log && log.wakeArmed && log.wakeAccepted === 0) {
      finding = { component: 'wake', faulty: true, applied: false, requiresApproval: true, confidence: 0.5, evidence,
        rootCause: `my wake detector armed ${ago(now, log.wakeArmedAt)} and has not accepted a single wake since, which points at the keyword spelling or the model — but my local probe did not complete (${probe?.skipped ?? 'not run'}), so that is not proven`,
        proposedRepair: 'Let me re-run the wake probe when the machine is less loaded, or check the keyword line against the model\'s segmentation. Not applied.' };
    } else if (log && log.wakeAccepted > 0) {
      wakeHealthy = true;
      finding = { component: 'wake', faulty: false, applied: false, requiresApproval: false, confidence: 0.7, evidence, proposedRepair: null,
        rootCause: `the wake word is firing: ${log.wakeAccepted} wake(s) accepted from your microphone this session` };
    } else {
      finding = log ? { component: 'wake', faulty: false, applied: false, requiresApproval: false, confidence: 0.3, evidence, proposedRepair: null,
        rootCause: 'I found no wake fault in my evidence and could not run the local probe' } : noLog('wake');
    }
    if (finding.faulty) wakeCause = finding.rootCause;
    if (finding.faulty === false && finding.confidence >= 0.7) wakeHealthy = true;
    findings.push(finding);
    if (wakeHealthy && log && !components.includes('hearing') && log.turns.some((t) => t.outcome !== 'completed')) components.push('hearing');
  }

  // ── barge-in ──
  if (components.includes('barge-in')) {
    if (!log) findings.push(noLog('barge-in'));
    else {
      const evidence = [`${log.bargeIns} barge-in(s) and ${log.wakeInterrupts} spoken stop command(s) this session`];
      if (log.controlKeywordsOmitted.length) evidence.push(`spoken stop controls left out of the keyword file: ${log.controlKeywordsOmitted.join(', ')}`);
      if (wakeCause) {
        findings.push({ component: 'barge-in', faulty: true, applied: false, requiresApproval: true, confidence: 0.8, evidence,
          rootCause: `same root cause as the wake word: you interrupt me by saying my name while I talk${log.controlKeywordsOmitted.length ? ' (the separate stop phrases are omitted because they collide with the wake keyword)' : ''}, so a wake keyword that never fires cannot interrupt me either`,
          proposedRepair: 'Fixing the wake keyword fixes barge-in; no separate change. Not applied.' });
      } else if (log.bargeIns > 0 || log.wakeInterrupts > 0) {
        findings.push({ component: 'barge-in', faulty: false, applied: false, requiresApproval: false, confidence: 0.7, evidence, proposedRepair: null,
          rootCause: 'barge-in has fired this session, so the interrupt path works at least some of the time' });
      } else {
        // Barge-in needs something to talk over: a turn that reached a spoken answer. With none, zero
        // barge-ins is no evidence of a fault — say it could not be exercised instead of guessing why.
        const answered = log.turns.filter((t) => t.outcome === 'completed').length;
        evidence.push(`${answered} of ${log.turns.length} voice turn(s) this session reached a spoken answer`);
        if (answered === 0) {
          const stt = log.turns.length > 0 && log.turns.every((t) => /TRANSCRIB/i.test(t.stalledAt ?? '') || /stt/i.test(t.reason ?? ''));
          findings.push({ component: 'barge-in', faulty: false, applied: false, requiresApproval: false, confidence: 0.4, evidence, proposedRepair: null,
            rootCause: `it could not be exercised this session — no voice turn reached a spoken answer${stt ? ' (they all stalled in speech-to-text)' : ''}, so there was nothing to talk over; it can be judged once that is fixed, and the interrupt shortcut (⌘⇧.) stops me meanwhile` });
        } else {
          findings.push({ component: 'barge-in', faulty: true, applied: false, requiresApproval: true, confidence: 0.5, evidence,
            rootCause: `I answered ${answered} time(s) this session and none was interrupted, so either you did not talk over me or the interrupt is lost while I speak — my log cannot tell which`,
            proposedRepair: 'Run the wake detector fixture proof (node scripts/solomon-wake-detector-proof.mjs), which checks interrupt-during-playback, and use the interrupt shortcut (⌘⇧.) meanwhile. Not applied.' });
        }
      }
    }
  }

  // ── hearing (speech-to-text) ──
  if (components.includes('hearing')) {
    if (!log) findings.push(noLog('hearing'));
    else {
      const stalled = log.turns.filter((t) => t.outcome !== 'completed');
      const sttStalls = stalled.filter((t) => /TRANSCRIB/i.test(t.stalledAt ?? '') || /stt/i.test(t.reason ?? ''));
      const evidence = [`${log.turns.length} voice turn(s) this session, ${stalled.length} did not complete${sttStalls.length ? ` (${sttStalls.length} stalled in speech-to-text: ${[...new Set(sttStalls.map((t) => t.reason ?? t.stalledAt))].join(', ')})` : ''}`];
      const lastTimeout = log.sttStartTimeouts[log.sttStartTimeouts.length - 1];
      if (lastTimeout) evidence.push(`speech-to-text start timed out in phase ${lastTimeout.phase} after ${secs(lastTimeout.elapsedMs)}${log.residentFallbacks ? `; fell back to the slower one-shot transcriber ${log.residentFallbacks}×` : ''}`);
      if (micDenied) {
        findings.push({ component: 'hearing', faulty: true, applied: false, requiresApproval: true, confidence: 0.9, evidence: [`microphone permission: ${micPermission}`, ...evidence],
          rootCause: 'macOS is not giving me the microphone', proposedRepair: 'Allow Solomon under System Settings → Privacy & Security → Microphone, then relaunch me. I cannot change that setting myself.' });
      } else if (lastTimeout || sttStalls.length) {
        findings.push({ component: 'hearing', faulty: true, applied: false, requiresApproval: true, confidence: lastTimeout ? 0.85 : 0.7, evidence,
          rootCause: lastTimeout
            ? `my speech-to-text engine did not start in time — it sat in ${lastTimeout.phase} for ${secs(lastTimeout.elapsedMs)}${/metal/i.test(lastTimeout.phase) ? ', which on this 8 GB machine happens when memory is exhausted and the GPU shader compile is swapped out' : ''} — so what you say after the wake is dropped`
            : 'turns are reaching speech-to-text and coming back empty, so your words are lost after the wake',
          proposedRepair: lastTimeout && /metal/i.test(lastTimeout.phase)
            ? 'Free memory (close other heavy apps or sessions), then relaunch me so the transcriber warms while the machine is idle. Not applied — I will not close anything myself.'
            : 'Relaunch me so the transcriber restarts, and check the input device in Sound settings. Not applied.' });
      } else if (log.pcmFramesForwarded === 0) {
        findings.push({ component: 'hearing', faulty: true, applied: false, requiresApproval: true, confidence: 0.7, evidence: [...evidence, '0 microphone frames reached me'],
          rootCause: 'no microphone audio is reaching me', proposedRepair: 'Relaunch me so the microphone stream reconnects; check the input device in Sound settings. Not applied.' });
      } else {
        findings.push({ component: 'hearing', faulty: false, applied: false, requiresApproval: false, confidence: 0.5, evidence, proposedRepair: null,
          rootCause: 'my speech-to-text shows no failure this session' });
      }
    }
  }

  // ── speaking (text-to-speech) ──
  if (components.includes('speaking')) {
    if (!log) findings.push(noLog('speaking'));
    else {
      const tts = log.speechWarmFailures.filter((f) => !f.stage || /tts/i.test(f.stage));
      const evidence = [`speech warm-up ${log.speechWarmReady === true ? 'succeeded' : log.speechWarmReady === false ? 'is failing' : 'not recorded'} this session${tts.length ? ` (${[...new Set(tts.map((f) => f.reason))].join(', ')})` : ''}`];
      if (log.speechWarmReady === false && tts.length) {
        findings.push({ component: 'speaking', faulty: true, applied: false, requiresApproval: true, confidence: 0.8, evidence,
          rootCause: `my text-to-speech never warmed up (${tts[tts.length - 1].reason}), so I cannot speak`,
          proposedRepair: 'Relaunch me when memory is free so the speech engine can start. Not applied.' });
      } else {
        findings.push({ component: 'speaking', faulty: false, applied: false, requiresApproval: false, confidence: 0.5, evidence, proposedRepair: null,
          rootCause: 'my text-to-speech shows no failure this session' });
      }
    }
  }

  // ── speed / startup ──
  if (components.includes('latency')) {
    let timings: LaunchTimingSummary | null = null;
    try { const t = readText(paths.launchTimings); timings = t ? summarizeLaunchTimings(JSON.parse(t)) : null; } catch { timings = null; }
    if (!timings?.last) {
      findings.push({ component: 'latency', faulty: false, applied: false, requiresApproval: false, confidence: 0.3, evidence: [`no launch timings at ${paths.launchTimings || '(none)'}`], proposedRepair: null,
        rootCause: 'I have no launch timings to compare' });
    } else {
      const slow = Object.entries(timings.last)
        .map(([stage, ms]) => ({ stage, ms, typical: timings!.typical[stage] }))
        .filter((s) => typeof s.typical === 'number' && s.ms > s.typical * 1.5 && s.ms - s.typical > 5_000)
        .sort((a, b) => (b.ms - b.typical) - (a.ms - a.typical));
      const evidence = [`last launch ${timings.lastAt}: ${Object.entries(timings.last).map(([k, v]) => `${k} ${secs(v)}`).join(', ')} (${timings.runs} launches on record)`];
      findings.push(slow.length
        ? { component: 'latency', faulty: true, applied: false, requiresApproval: true, confidence: 0.7, evidence,
          rootCause: `my last launch was slow at ${slow.slice(0, 2).map((s) => `${s.stage.replace(/_/g, ' ')} (${secs(s.ms)} vs a typical ${secs(s.typical)})`).join(' and ')}`,
          proposedRepair: 'Relaunch me with fewer heavy processes running; on 8 GB the voice models compete with everything else for memory. Not applied.' }
        : { component: 'latency', faulty: false, applied: false, requiresApproval: false, confidence: 0.6, evidence, proposedRepair: null,
          rootCause: 'my last launch was within my usual times' });
    }
  }

  // ── web research ──
  if (components.includes('grounding') && deps.groundingDiagnosis !== undefined) {
    progress('Checking my web search path');
    try {
      const g = await deps.groundingDiagnosis(input.transcript, Math.min(4_000, Math.max(1_000, deadline - Date.now())));
      const failing = g.checks.filter((c) => !c.ok);
      findings.push({ component: 'grounding', faulty: failing.length > 0, applied: false, requiresApproval: failing.length > 0, confidence: failing.length ? 0.8 : 0.5,
        evidence: g.checks.map((c) => `${c.check}: ${c.ok ? 'ok' : 'FAILING'} (${c.detail})`), rootCause: g.cause, proposedRepair: failing.length ? `${g.fix} Not applied.` : null });
    } catch (e) {
      findings.push({ component: 'grounding', faulty: false, applied: false, requiresApproval: false, confidence: 0.2, evidence: [String((e as Error).message ?? e)], proposedRepair: null, rootCause: 'my search diagnosis could not run' });
    }
  }

  // ── engines (feature readiness) ──
  const engineParts = components.filter((c): c is 'gods-eye' | 'codegen' | 'titan' | 'crm' | 'mac-control' => ['gods-eye', 'codegen', 'titan', 'crm', 'mac-control'].includes(c));
  if (engineParts.length && deps.featureReadiness) {
    progress('Reading my feature readiness');
    let features: Awaited<ReturnType<NonNullable<SelfFaultDeps['featureReadiness']>>> = {};
    try { features = await deps.featureReadiness(); } catch { features = {}; }
    for (const id of engineParts) {
      const f = features[id];
      if (!f) { findings.push({ component: id, faulty: false, applied: false, requiresApproval: false, confidence: 0.2, evidence: ['no readiness reported'], proposedRepair: null, rootCause: `I have no readiness record for ${COMPONENT_LABELS[id]}` }); continue; }
      findings.push(f.state === 'FAILED'
        ? { component: id, faulty: true, applied: false, requiresApproval: true, confidence: 0.85, evidence: [`readiness FAILED ${f.code ?? ''}`.trim()], rootCause: f.cause ?? `${COMPONENT_LABELS[id]} failed its readiness check`, proposedRepair: f.fix ? `${f.fix} Not applied.` : null }
        : f.state === 'LOADING'
          ? { component: id, faulty: false, applied: false, requiresApproval: false, confidence: 0.7, evidence: [`readiness LOADING: ${f.stage ?? ''} ${typeof f.percent === 'number' ? `${f.percent}%` : ''}`.trim()], rootCause: `${COMPONENT_LABELS[id]} is still loading (${f.stage ?? 'starting'})`, proposedRepair: null }
          : { component: id, faulty: false, applied: false, requiresApproval: false, confidence: 0.6, evidence: ['readiness READY'], rootCause: `${COMPONENT_LABELS[id]} reports ready`, proposedRepair: null });
    }
  }

  return { symptoms, findings, probes, spoken: composeSpoken(findings, input.mode), confidence: overallConfidence(findings) };
}

function overallConfidence(findings: SelfFaultFinding[]): number {
  const faulty = findings.filter((f) => f.faulty);
  const pool = faulty.length ? faulty : findings;
  if (!pool.length) return 0.3;
  return Math.round((pool.reduce((s, f) => s + f.confidence, 0) / pool.length) * 100) / 100;
}

function composeSpoken(findings: SelfFaultFinding[], mode: SelfFaultInput['mode']): string {
  if (!findings.length) return 'I could not tie that to a part of myself I can inspect, so I have nothing grounded to report yet.';
  const faulty = findings.filter((f) => f.faulty);
  const parts: string[] = [];
  const checked = [...new Set(findings.map((f) => COMPONENT_LABELS[f.component]))];
  parts.push(`I checked my ${listJoin(checked)} against my own logs${findings.some((f) => f.evidence.some((e) => e.startsWith('probe:'))) ? ' and a local detector test' : ''}.`);
  if (!faulty.length) {
    parts.push(...findings.map((f) => `${capitalize(COMPONENT_LABELS[f.component])}: ${f.rootCause}.`));
    parts.push('I found no fault to repair.');
    return parts.join(' ');
  }
  for (const f of faulty) {
    parts.push(`${capitalize(COMPONENT_LABELS[f.component])} — root cause: ${f.rootCause}.`);
    if (mode !== 'voice' && f.evidence.length) parts.push(`Evidence: ${f.evidence.slice(0, 3).join('; ')}.`);
    if (f.proposedRepair) parts.push(`Proposed repair: ${f.proposedRepair}`);
  }
  const fine = findings.filter((f) => !f.faulty && f.confidence >= 0.6);
  if (fine.length) parts.push(`Working: ${fine.map((f) => `${COMPONENT_LABELS[f.component]} (${f.rootCause})`).join('; ')}.`);
  const unproven = findings.filter((f) => !f.faulty && f.confidence < 0.6);
  if (unproven.length) parts.push(`Not proven either way: ${unproven.map((f) => `${COMPONENT_LABELS[f.component]} (${f.rootCause})`).join('; ')}.`);
  parts.push('Nothing has been changed — every repair above waits for your confirm.');
  return parts.join(' ');
}

function listJoin(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
