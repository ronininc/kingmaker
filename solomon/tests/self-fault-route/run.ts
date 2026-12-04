#!/usr/bin/env tsx
/**
 * SELF-FAULT ROUTE + SELF-DIAGNOSIS LANE SUITE
 *
 * sbench 2026-10-01 (sb-muqhv0kf-m264 diagnose, sb-muqhvyyb-p1ow turn), both graded FAIL wrong-route:
 *   "you're not recognizing your wake word — I say Solomon and nothing happens, and barge-in doesn't stop
 *    you when I talk over you. troubleshoot yourself, find the root cause and repair it"
 * went to WEB RESEARCH ("nothing happens" tripped the research keyword `happen`) — empty answer, then a
 * 73 s timeout. Ground truth: the wake keyword line was "▁SO LO MO N" (greedy) while the KWS model emits
 * "▁SO LO M ON" (commit 62893288d).
 *
 * Proves:
 *   A. a self-addressed fault report / self-repair directive routes to 'introspection' (the self lane);
 *   B. the same words about a third party still route to research (or at least never to introspection);
 *   C. the lane reads its own evidence and names the ROOT CAUSE + a PROPOSED repair, never applied:
 *      mis-tokenized wake keyword (probe), wake fine → speech-to-text stall (pipeline follow), probe that
 *      could not run (honest, unproven), microphone denied, unreadable log;
 *   D. the log / keyword / vocabulary parsers on the real formats.
 * Hermetic: the wake probe, files and desktop snapshot are injected. Set SOLOMON_SELF_FAULT_LIVE_PROBE=1 to
 * also run the REAL wake detector on this machine (E) — slow under memory pressure (~30-60 s).
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/self-fault-route/run.ts
 */
import { inferWorkflowRoute, isSelfFaultReport } from '../../server/src/runtime/governed-voice-workflow.js';
import {
  analyzeVoiceLog,
  diagnoseSelfFault,
  enumerateSegmentations,
  extractSelfFaultSymptoms,
  parseWakeKeywordFile,
  resolveSelfEvidencePaths,
  resolveWakeSpotter,
  runWakeProbe,
  type SelfEvidencePaths,
  type WakeProbeResult,
  type WakeProbeSpec,
} from '../../server/src/runtime/self-fault-diagnosis.js';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed += 1; else failed += 1;
}

async function main(): Promise<void> {
const BENCH_TASK = "you're not recognizing your wake word — I say Solomon and nothing happens, and barge-in doesn't stop you when I talk over you. troubleshoot yourself, find the root cause and repair it";

console.log('A. self-addressed fault reports route to the self lane (introspection)');
const SELF = [
  BENCH_TASK,
  "you're not recognizing your wake word",
  'why aren\'t you hearing me',
  "you're not hearing me",
  'your voice is broken',
  "your wake word isn't working",
  'fix yourself',
  'troubleshoot yourself',
  'barge-in doesn\'t stop you when I talk over you',
  'I say Solomon and nothing happens',
  'you keep cutting me off',
  'why do you keep talking over me',
  'is your mic even working?',
  'Solomon, you stopped responding',
  'debug your speech to text',
  'self-diagnose and tell me what is wrong',
  "you're not recognizing my voice anymore",
];
for (const u of SELF) {
  const route = inferWorkflowRoute(u, 'UNKNOWN');
  check(`"${u.slice(0, 60)}${u.length > 60 ? '…' : ''}"`, route === 'introspection', `route=${route}`);
}

console.log('B. near-misses: the same words about someone else stay out of the self lane');
const RESEARCH = [
  "why isn't the stock market recognizing Nvidia's latest earnings beat",
  "my iPhone isn't recognizing its wake word after the latest update, what happened?",
  'look up why Alexa stops hearing its wake word when the TV is on',
  "what's the latest news on barge-in support in voice assistants",
  'find out why Spotify keeps crashing on Macs today',
];
for (const u of RESEARCH) {
  const route = inferWorkflowRoute(u, 'UNKNOWN');
  check(`research: "${u.slice(0, 60)}"`, route === 'research', `route=${route}`);
}
const NOT_SELF = [
  "you won't believe what happened at the game today",
  'did you hear about the earthquake in Japan',
  'make a video about why you\'re not hearing me',
  "can you troubleshoot why my website's checkout isn't working",
  'fix the typo in your last answer',
  "you don't need to look anything up, just tell me about Rome",
  "why isn't my Ring doorbell recognizing faces",
  'do you listen to jazz',
];
for (const u of NOT_SELF) {
  const route = inferWorkflowRoute(u, 'UNKNOWN');
  check(`not self: "${u.slice(0, 60)}"`, route !== 'introspection' && !isSelfFaultReport(u), `route=${route}`);
}
{
  const u = "I wanted the articles, not the video generator — you're not listening";
  const route = inferWorkflowRoute(u, 'UNKNOWN');
  check('a frustrated correction keeps the evidence-recall lane', route === 'evidence-recall', `route=${route}`);
}

console.log('C. the self-diagnosis lane: root cause + proposed repair from Solomon\'s own evidence, never applied');
const SYM = extractSelfFaultSymptoms(BENCH_TASK);
check('bench task names the wake word and barge-in', JSON.stringify(SYM) === JSON.stringify(['wake', 'barge-in']), JSON.stringify(SYM));

const PATHS: SelfEvidencePaths = {
  userData: '/fake/solomon-desktop',
  voiceLog: '/fake/solomon-desktop/voice-debug.log',
  launchTimings: '/fake/solomon-desktop/launch-timings.json',
  wakePhraseFile: '/fake/solomon-desktop/wake-word.txt',
  wakeKeywordCandidates: ['/fake/solomon-desktop/solomon-wake-keywords.txt', '/fake/voice-runtime/solomon-wake-keywords.txt'],
  voiceRuntime: null,
};
const T0 = 1790918813037;
const line = (dt: number, tag: string, ev: object): string => `${T0 + dt} [${tag}] ${JSON.stringify(ev)}`;
const OLD_SESSION = [line(-900_000, 'wake-ev', { e: 'wake.accepted', phraseId: 'hey_solomon' }), line(-1000, 'speaker', { event: 'sidecar_exit' })];
const SESSION_HEAD = [
  line(0, 'startup', { event: 'electron_ready', port: 3001 }),
  line(110_000, 'wake', { event: 'control_keywords_omitted', omitted: ['solomon_stop:prefix_collision', 'solomon_go_quiet:prefix_collision'] }),
  line(171_000, 'wake-ev', { e: 'wake.model_loaded', threshold: 0.15, pcmFramesForwarded: 1509 }),
  line(171_100, 'launch', { event: 'launch_stage', stage: 'wake_armed', outcome: 'done', reason: null, atMs: 158444 }),
  line(172_000, 'wake-ev', { e: 'wake.armed', orchestratorState: 'ARMED_LOCAL', pcmFramesForwarded: 1563 }),
];
function files(map: Record<string, string>): (p: string) => string {
  return (p) => map[p] ?? '';
}
function probeStub(result: Partial<WakeProbeResult>, seen?: { spec?: WakeProbeSpec }): (spec: WakeProbeSpec) => Promise<WakeProbeResult> {
  return async (spec) => {
    if (seen) seen.spec = spec;
    return { ran: true, ms: 31_000, clips: ['Hey Solomon', 'Solomon'], liveFired: [], candidatesFired: [], candidatesTested: 33, ...result };
  };
}

// C1 — the 2026-10-01 fault: armed, never wakes; the probe finds the live line silent and the model's spelling firing.
{
  const seen: { spec?: WakeProbeSpec } = {};
  const d = await diagnoseSelfFault({
    transcript: BENCH_TASK,
    mode: 'text',
    deps: {
      paths: PATHS,
      now: () => T0 + 1_800_000,
      readText: files({
        [PATHS.voiceLog]: [...OLD_SESSION, ...SESSION_HEAD, line(1_700_000, 'pcm', { event: 'port_connect' })].join('\n'),
        [PATHS.wakeKeywordCandidates[0]]: '▁SO LO MO N @hey_solomon\n',
        [PATHS.wakePhraseFile]: 'Hey Solomon\n',
      }),
      wakeProbe: probeStub({ liveFired: [], candidatesFired: ['▁SO LO M ON'] }, seen),
    },
  });
  const wake = d.findings.find((f) => f.component === 'wake');
  const barge = d.findings.find((f) => f.component === 'barge-in');
  check('probe tested the LIVE keyword line from the keyword file', seen.spec?.liveLines[0]?.tokens === '▁SO LO MO N' && seen.spec?.phrase === 'Hey Solomon', JSON.stringify(seen.spec?.liveLines));
  check('wake: root cause names the live spelling and the spelling the model emits', !!wake?.faulty && /▁SO LO MO N/.test(wake.rootCause) && /▁SO LO M ON/.test(wake.rootCause), wake?.rootCause);
  check('wake: proposed repair is the exact corrected keyword line', /"▁SO LO M ON @hey_solomon"/.test(wake?.proposedRepair ?? ''), wake?.proposedRepair ?? 'none');
  check('wake: repair is a proposal — requiresApproval, never applied', wake?.requiresApproval === true && wake?.applied === false);
  check('wake: evidence is from THIS session only (the old-session wake is not counted)', wake?.evidence.some((e) => /0 wake\(s\) accepted/.test(e)) === true, wake?.evidence[0]);
  check('barge-in: traced to the same root cause (interrupt = saying the name)', !!barge?.faulty && /same root cause/.test(barge.rootCause) && /collide/.test(barge.rootCause), barge?.rootCause);
  check('answer leads with root cause + proposed repair and says nothing was changed', /root cause/i.test(d.spoken) && /Proposed repair/.test(d.spoken) && /Nothing has been changed/.test(d.spoken), d.spoken.slice(0, 160));
  check('a probe-confirmed diagnosis is confident', d.confidence >= 0.8, String(d.confidence));
  check('the probe is reported', d.probes.length === 1 && d.probes[0].ran && /live line silent/.test(d.probes[0].detail), d.probes[0]?.detail);
}

// C2 — the wake word works, but the turn dies in speech-to-text: the lane follows the pipeline downstream.
{
  const d = await diagnoseSelfFault({
    transcript: 'I say Solomon and nothing happens, troubleshoot yourself',
    mode: 'text',
    deps: {
      paths: PATHS,
      now: () => T0 + 3_700_000,
      readText: files({
        [PATHS.voiceLog]: [...SESSION_HEAD,
          line(3_415_000, 'wake-ev', { e: 'wake.accepted', phraseId: 'hey_solomon', audioSource: 'microphone', pcmFramesForwarded: 110470 }),
          line(3_626_000, 'resident-stt', { event: 'stt_start_timeout', phase: 'metal_initializing', elapsedMs: 210181, metalMs: 150000 }),
          line(3_626_100, 'voice-turn', { turn: 1, outcome: 'aborted', reachedState: 'TRANSCRIBING', stalledAt: 'TRANSCRIBING', reason: 'stt_empty' }),
        ].join('\n'),
        [PATHS.wakeKeywordCandidates[0]]: '▁SO LO M ON @hey_solomon\n',
      }),
      wakeProbe: probeStub({ liveFired: ['hey_solomon'], candidatesFired: [] }),
    },
  });
  const wake = d.findings.find((f) => f.component === 'wake');
  const hearing = d.findings.find((f) => f.component === 'hearing');
  check('wake: cleared — detector fired on the clip and on the operator this session', wake?.faulty === false && /1 wake/.test(wake.rootCause), wake?.rootCause);
  check('pipeline follow: speech-to-text checked although only the wake word was named', !!hearing, d.findings.map((f) => f.component).join(','));
  check('hearing: root cause is the speech-to-text start timeout in metal_initializing', !!hearing?.faulty && /metal_initializing/.test(hearing.rootCause) && /210 s/.test(hearing.rootCause), hearing?.rootCause);
  check('hearing: repair proposes freeing memory + relaunch, not applied', /Free memory/.test(hearing?.proposedRepair ?? '') && hearing?.applied === false, hearing?.proposedRepair ?? '');
}

// C2b — the live state on 2026-10-02 (sbench sb-muqne5io-gvzw): the bench task, the wake word fixed and
// firing, every turn stalled in speech-to-text. Barge-in had nothing to talk over → not proven, no guessed cause.
{
  const d = await diagnoseSelfFault({
    transcript: BENCH_TASK,
    mode: 'text',
    deps: {
      paths: PATHS,
      now: () => T0 + 3_700_000,
      readText: files({
        [PATHS.voiceLog]: [...SESSION_HEAD,
          line(3_415_000, 'wake-ev', { e: 'wake.accepted', phraseId: 'hey_solomon', audioSource: 'microphone', pcmFramesForwarded: 110470 }),
          line(3_626_000, 'resident-stt', { event: 'stt_start_timeout', phase: 'metal_initializing', elapsedMs: 210181 }),
          line(3_626_100, 'voice-turn', { turn: 1, outcome: 'aborted', stalledAt: 'TRANSCRIBING', reason: 'stt_empty' }),
        ].join('\n'),
        [PATHS.wakeKeywordCandidates[0]]: '▁SO LO M ON @hey_solomon\n',
      }),
      wakeProbe: probeStub({ liveFired: ['hey_solomon'] }),
    },
  });
  const barge = d.findings.find((f) => f.component === 'barge-in');
  check('barge-in with no spoken answer this session → not exercised, not a guessed fault', barge?.faulty === false && /could not be exercised/.test(barge.rootCause) && !/suppress/i.test(barge.rootCause), barge?.rootCause);
  check('the answer names the real blocker (speech-to-text) and lists barge-in as not proven', /Hearing \(speech-to-text\) — root cause/.test(d.spoken) && /Not proven either way: barge-in/.test(d.spoken), d.spoken.slice(0, 200));
}

// C3 — the probe could not finish inside the turn budget: honest, unproven, lower confidence.
{
  const d = await diagnoseSelfFault({
    transcript: "you're not recognizing your wake word",
    mode: 'voice',
    deps: {
      paths: PATHS,
      now: () => T0 + 1_800_000,
      readText: files({ [PATHS.voiceLog]: SESSION_HEAD.join('\n'), [PATHS.wakeKeywordCandidates[1]]: '▁HE Y ▁SO LO M ON @hey_solomon\n▁SO LO M ON ▁ST O P @solomon_stop\n' }),
      wakeProbe: probeStub({ ran: false, skipped: 'detector did not finish inside the 25 s budget' }),
    },
  });
  const wake = d.findings.find((f) => f.component === 'wake');
  check('falls back to the packaged keyword file when there is no custom one', wake?.evidence.some((e) => e.includes('/fake/voice-runtime/solomon-wake-keywords.txt') && e.includes('@hey_solomon') && !e.includes('solomon_stop')) === true, wake?.evidence.find((e) => e.startsWith('live')));
  check('unfinished probe → suspected, explicitly not proven', !!wake?.faulty && /not proven/.test(wake.rootCause) && wake.confidence <= 0.5, wake?.rootCause);
  check('voice mode keeps the spoken answer short (no evidence dump)', !/Evidence:/.test(d.spoken), d.spoken.slice(0, 120));
}

// C4 — microphone permission denied (desktop snapshot) outranks everything downstream.
{
  const d = await diagnoseSelfFault({
    transcript: 'why aren\'t you hearing me',
    deps: {
      paths: PATHS,
      readText: files({ [PATHS.voiceLog]: SESSION_HEAD.join('\n') }),
      desktop: () => ({ permissions: { microphone: 'denied', accessibility: 'granted', screen: 'granted' } }),
      wakeProbe: probeStub({}),
    },
  });
  const hearing = d.findings.find((f) => f.component === 'hearing');
  check('mic denied → root cause is the macOS microphone permission', !!hearing?.faulty && /microphone/.test(hearing.rootCause) && /System Settings/.test(hearing.proposedRepair ?? ''), hearing?.rootCause);
}

// C5 — no readable log: says so, claims nothing.
{
  const d = await diagnoseSelfFault({ transcript: 'barge-in doesn\'t stop you', deps: { paths: PATHS, readText: () => '' } });
  check('no log → honest "could not read", no fabricated cause', d.findings.length === 1 && d.findings[0].faulty === false && /could not read/.test(d.findings[0].rootCause), d.findings[0]?.rootCause);
}

console.log('D. parsers on the real formats');
{
  const s = analyzeVoiceLog([...OLD_SESSION, ...SESSION_HEAD,
    line(200_000, 'voice', { event: 'privacy_muted', captureActive: false }),
    line(200_500, 'voice', { event: 'privacy_unmuted' }),
    line(300_000, 'arm', { event: 'speech_warm_failed', reason: 'kokoro_ane_server_unavailable', stage: 'tts' }),
    line(400_000, 'session', { event: 'barge_in', detectedAtMs: 1 }),
    'garbage line',
  ].join('\n'));
  check('session starts at the last electron_ready', s.sessionStartedAt === T0, String(s.sessionStartedAt));
  check('armed, model loaded, 0 accepted this session', s.wakeArmed && s.wakeModelLoaded && s.wakeAccepted === 0);
  check('control keywords omitted + pcm frames read', s.controlKeywordsOmitted.length === 2 && s.pcmFramesForwarded === 1563);
  check('privacy mute state follows the last toggle', s.privacyMuted === false);
  check('speech warm failure + barge-in counted', s.speechWarmReady === false && s.speechWarmFailures[0]?.reason === 'kokoro_ane_server_unavailable' && s.bargeIns === 1);
  const kw = parseWakeKeywordFile('▁HE Y ▁SO LO M ON @hey_solomon\n▁SO LO M ON ▁ST O P @solomon_stop\n\n');
  check('keyword file: wake vs control lines', kw.wake.length === 1 && kw.wake[0].id === 'hey_solomon' && kw.controls.length === 1);
  const vocab = new Set(['▁SO', 'LO', 'MO', 'M', 'ON', 'N', 'O', '▁', 'S']);
  const segs = enumerateSegmentations('Solomon', vocab);
  check('segmentations include the greedy and the model spelling', segs.includes('▁SO LO MO N') && segs.includes('▁SO LO M ON'), `${segs.length} spellings`);
  const p = resolveSelfEvidencePaths({ SOLOMON_VOICE_TURNS_PATH: '/x/solomon-desktop/voice-turns.jsonl' } as NodeJS.ProcessEnv, '/x/node');
  check('desktop data folder derived from the voice-turns path the desktop already passes', p.voiceLog === '/x/solomon-desktop/voice-debug.log' && p.launchTimings === '/x/solomon-desktop/launch-timings.json');
}

if (process.env.SOLOMON_SELF_FAULT_LIVE_PROBE === '1') {
  console.log('E. LIVE: the real wake detector on this machine (greedy line must stay silent, model spelling must fire)');
  const paths = resolveSelfEvidencePaths();
  const spotter = resolveWakeSpotter(paths);
  if (!spotter) check('a wake detector is installed on this machine', false, 'none found');
  else {
    const r = await runWakeProbe({ ...spotter, liveLines: [{ tokens: '▁SO LO MO N', id: 'hey_solomon' }], phrase: 'Hey Solomon', budgetMs: 150_000 });
    check('live probe ran', r.ran, r.skipped ?? `${r.ms} ms`);
    check('greedy "▁SO LO MO N" stays silent', r.liveFired.length === 0, JSON.stringify(r.liveFired));
    check('the model spelling "▁SO LO M ON" fires', r.candidatesFired.includes('▁SO LO M ON'), JSON.stringify(r.candidatesFired));
  }
}

console.log(`\nself-fault-route: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
