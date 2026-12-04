// sol-ghost — Solomon with no window. Your Mac's own apps are the screen, your voice drives it,
// Solomon governs every step, ghost-os does the clicking.
//
//   sol-ghost start [--no-voice] [--quiet] [--port N]   run it here; this terminal is the owner console
//   sol-ghost voice [owner|verified|propose]            what your spoken word can do (default: owner)
//   sol-ghost enroll [--forget]                         enroll your voice for the verified mode (typed, here)
//   sol-ghost say "<text>"                              one turn from any shell (can only propose)
//   sol-ghost mcp                                       MCP control surface over stdio (can only propose)
//   sol-ghost status                                    is it up, what is waiting, how much RAM
//   sol-ghost stop                                      stop a running Sol Ghost
//   sol-ghost settings                                  open Solomon's settings in your browser, only when asked
//   sol-ghost chrome                                    set up / refresh the Solomon Chrome connector
//   sol-ghost doctor                                    check every piece it needs on this Mac

import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentStatus, controlStatus, health, pendingProposals, turn } from './client.mjs';
import { syncChromeConnector } from './chrome.mjs';
import { serveStdio } from './mcp.mjs';
import { findGhostBinary, pidAlive, resolvePaths } from './paths.mjs';
import { DESKTOP_NONCE_HEADER, mintLaunchSecrets } from './profile.mjs';
import { clearDaemonState, DEFAULT_PORT, readDaemonState, startBackend, startBlockers, writeDaemonState } from './runtime.mjs';
import { createOwnerSession, classifyLine, resolveVoiceAuthority, VOICE_AUTHORITIES } from './session.mjs';
import { challengeWords, createConsoleIpc, enrollBlockers, runEnrollment } from './enroll.mjs';
import { embedUtterance, learnSelfPrint, openOwnerVoice, ownerVoiceForLoop, ownerVoiceLine } from './owner-voice.mjs';
import { createSegmenter, DEFAULT_WAKE_PHRASES, openMicrophone, readWakePhrases, startVoiceLoop, transcribe } from './voice.mjs';

const USAGE_LINES = 15;
const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;

function flagValue(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function resolvePort(args, paths) {
  const explicit = Number(flagValue(args, '--port') || process.env.SOL_GHOST_PORT);
  if (Number.isInteger(explicit) && explicit >= 1024 && explicit <= 65535) return explicit;
  return readDaemonState(paths)?.port ?? DEFAULT_PORT;
}

async function ollamaUp() {
  try { return (await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2_000) })).ok; } catch { return false; }
}

async function cmdStart(args) {
  const paths = resolvePaths();
  const port = Number(flagValue(args, '--port') || process.env.SOL_GHOST_PORT) || DEFAULT_PORT;
  const blockers = await startBlockers(paths, port);
  if (blockers.length) { for (const b of blockers) console.error(`✗ ${b}`); return 78; }
  if (!(await ollamaUp())) console.error('! Ollama is not running, so local answers will degrade. Start it with: brew services start ollama');
  if (!findGhostBinary()) console.error('! ghost-os is not installed, so Solomon cannot drive apps. Install: brew install ghostwright/ghost-os/ghost-os && ghost setup');

  const secrets = mintLaunchSecrets();
  // The voice log keeps decisions (woke, slept, ignored N chars, barge-in, the command sent) so a lost
  // command can be traced. What is heard while asleep is never written, only its length.
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const voiceLog = createWriteStream(join(paths.logs, 'voice.log'), { flags: 'a', mode: 0o600 });
  const log = (event, detail = {}) => {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...detail });
    if (/^(wake|sleep|heard|ignored|asleep_ignored|barge_in|mic_exit|mic_stderr|evidence_opened|owner_decision|self_print|utterance_failed)$/.test(event)) voiceLog.write(`${line}\n`);
    if (process.env.SOL_GHOST_DEBUG === '1') console.error(`[sol-ghost] ${line}`);
  };
  const backend = await startBackend({ paths, port, secrets, log });
  writeDaemonState(paths, { pid: process.pid, backendPid: backend.child.pid, port, startedAt: new Date().toISOString(), version: VERSION });
  console.log(`Sol Ghost ${VERSION} — starting Solomon (${paths.runtimeSource === 'fork' ? 'its own engines, from solomon/' : paths.runtimeSource === 'bundle' ? `the runtime inside ${paths.app}` : `borrowed from ${paths.app}`}) with no window on 127.0.0.1:${port} (log: ${backend.logPath})`);

  const controller = new AbortController();
  let voice = null;
  let owner = null;
  let shuttingDown = false;
  const shutdown = async (why) => {
    if (shuttingDown) return;
    shuttingDown = true;
    controller.abort();
    voice?.stop?.();
    try { owner?.dispose(); } catch { /* the sidecar dies with us anyway */ }
    console.log(`\nStopping (${why})…`);
    await backend.stop();
    clearDaemonState(paths);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try { await backend.ready; } catch (error) {
    console.error(`✗ ${error.message}`);
    await backend.stop(); clearDaemonState(paths); return 1;
  }
  backend.exited.then(({ code, signal }) => { if (!shuttingDown) { console.error(`✗ Solomon backend exited (code ${code}, signal ${signal}). See ${backend.logPath}`); clearDaemonState(paths); process.exit(1); } });

  // Warm the hands before saying ready: the mac provider starts ghost-os (≈2 s cold) and probes it inside the
  // catalog's 4 s listing budget, which a swapping 8 GB host can miss on the first turn. Bounded: 3 tries.
  const hands = await warmHands(port, { [DESKTOP_NONCE_HEADER]: secrets.nonce });
  console.log(hands);

  // Fail closed: the rules must be the window's rules. If the launch secrets did not reach the server
  // (enforcement off) any local program could approve, so Sol Ghost stops instead of running that way.
  const rules = await controlStatus(port, { headers: { [DESKTOP_NONCE_HEADER]: secrets.nonce } }).catch(() => null);
  const verdict = rulesVerdict(rules?.json?.data);
  if (!verdict.ok) {
    console.error(`✗ ${verdict.line}`);
    await backend.stop(); clearDaemonState(paths); return 78;
  }
  console.log(verdict.line);
  // Keep the Chrome connector current, exactly as the window app does at launch (never sets it up unasked).
  console.log((await syncChromeConnector(paths).catch((e) => ({ line: `Chrome connector: ${e.message}` }))).line);

  const agent = args.includes('--agent');
  // --agent: run under Sol Ghost.app. One "@@ghost {json}" line per state change for the menu bar
  // indicator; no console. Approvals are your word: your enrolled voice, never a menu click.
  let voiceState = 'asleep';
  let waiting = false;
  const emit = (state, extra = {}) => {
    if (state === 'waiting') waiting = true; else if (state === 'clear') waiting = false;
    else if (state !== 'speaking') voiceState = state;
    const shown = state === 'speaking' ? 'speaking' : waiting ? 'waiting' : voiceState;
    if (agent) process.stdout.write(`@@ghost ${JSON.stringify({ state: shown, ...extra })}\n`);
  };

  const quiet = args.includes('--quiet');
  const voiceAuthority = resolveVoiceAuthority(process.env, savedVoiceAuthority(paths));
  const session = createOwnerSession({ port, secrets, runtimeHome: paths.runtimeHome, voiceOut: !quiet, log, onState: emit, voiceAuthority });
  session.watchControlEvents(controller.signal);

  // Can a spoken yes approve this run? 'owner': yes, anything heard while awake. 'verified': only the enrolled
  // owner's attested voice. 'propose': never.
  const listening = !args.includes('--no-voice');
  let voiceApproves = listening && voiceAuthority === 'owner';
  if (listening && voiceAuthority === 'verified') {
    // Verified (opt-in): Solomon's own gate + this launch's attestation key. Every voice turn carries a token
    // for its exact text; only the enrolled owner's live voice verifies as owner_voice on the server.
    owner = await openOwnerVoice({ paths, attestationKeyHex: secrets.voiceKey, log }).catch((error) => { log('owner_voice_unavailable', { message: String(error?.message || error).slice(0, 160) }); return null; });
    const ownerStatus = owner ? owner.ov.status() : null;
    voiceApproves = ownerStatus?.enrolled === true;
    console.log(ownerVoiceLine(ownerStatus));
    if (voiceApproves) {
      // Warm CAM++ and learn Solomon's own voice (the anti-print) off the critical path.
      void owner.ov.supervisor.warm()
        .then(() => learnSelfPrint(owner.ov))
        .then((r) => log('self_print', { ok: r.ok, samples: r.samples ?? 0, reason: r.reason ?? null }))
        .catch((error) => log('self_print', { ok: false, reason: String(error?.message || error).slice(0, 120) }));
    }
  }
  if (listening) {
    voice = startVoiceLoop({
      paths, exists: existsSync, log,
      say: (line) => session.say(line),
      isSpeaking: () => session.isSpeaking(),
      interrupt: () => session.interrupt(),
      onState: emit,
      ownerVoice: owner ? ownerVoiceForLoop(owner.ov, { enrolled: voiceApproves }) : null,
      onCommand: (text, { attestation } = {}) => { console.log(`  🎙 ${text}`); return session.runTurn(text, { owner: false, mode: 'voice', attestation }); },
    });
    const spoken = {
      owner: 'Awake, what you say is your word: commands run, and yes approves (RED needs its two words).',
      verified: voiceApproves ? 'Only your enrolled voice is your word: say "yes, go ahead" to approve, "cancel" to cancel.' : 'Verified voice is on but no voice is enrolled, so spoken commands can ask but not act. Run: sol-ghost enroll',
      propose: 'Spoken commands only propose; approve here.',
    }[voiceAuthority];
    if (voice.ok) console.log(`Asleep and listening. Say "${voice.phrases[0]}" to wake it; "ghost, go to sleep" to stop. ${spoken}`);
    else console.log(`Voice is off: ${voice.reason}.`);
  }
  console.log('Type to Solomon here. y = approve the waiting action, n = cancel it, :pending, :quit.');

  if (agent) {
    if (!voice?.ok) emit('down', { reason: voice?.reason ?? 'voice is off' });
    else emit(voiceState, { voiceApproves });
    // The app holds our stdin: when it quits (or crashes) the pipe closes and Solomon stops with it.
    process.stdin.on('data', (d) => { if (/^quit\b/m.test(String(d))) void shutdown('app quit'); });
    process.stdin.on('end', () => void shutdown('app closed'));
    process.stdin.resume();
    return new Promise(() => {});
  }
  if (!process.stdin.isTTY) {
    console.log(!voiceApproves ? '(No terminal attached and your voice cannot approve in this mode, so nothing can be approved from this run. Start it in a terminal to approve.)'
      : voiceAuthority === 'owner' ? '(No terminal attached: approve by voice; awake, your yes is your word.)' : '(No terminal attached: approve by voice, "yes, go ahead" in your enrolled voice.)');
    return new Promise(() => {});
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you › ' });
  let challengeResolver = null;
  const readChallenge = (words) => new Promise((resolve) => { console.log(`  type these words to approve: ${words}`); challengeResolver = resolve; rl.prompt(); });
  rl.prompt();
  rl.on('line', async (line) => {
    if (challengeResolver) { const r = challengeResolver; challengeResolver = null; r(line.trim()); return; }
    const kind = classifyLine(line);
    try {
      if (kind === 'quit') return void shutdown(':quit');
      if (kind === 'help') console.log('  y approve · n cancel · :pending · :quit · anything else goes to Solomon');
      else if (kind === 'pending') {
        const list = await session.refreshPending();
        console.log(list.length ? list.map((p) => `  ⧗ ${session.describe(p)}`).join('\n') : '  nothing waiting');
      } else if (kind === 'yes' || kind === 'no') await session.decide(kind, readChallenge);
      else if (kind === 'text') await session.runTurn(line.trim(), { owner: true });
    } catch (error) {
      console.error(`  ✗ ${error?.message || error}`);
    }
    rl.prompt();
  });
  rl.on('close', () => void shutdown('console closed'));
  return new Promise(() => {});
}

/** The saved voice authority (`sol-ghost voice`), or '' when none was chosen. */
export function savedVoiceAuthority(paths, read = (p) => readFileSync(p, 'utf8')) {
  try { return read(join(paths.state, 'voice-authority')).trim(); } catch { return ''; }
}

const VOICE_MODE_LINES = Object.freeze({
  owner: 'owner (default): what Sol Ghost hears while awake is your word, the same as typing it. Waking it is the only gate.',
  verified: 'verified: only your enrolled voice (sol-ghost enroll) is your word; anyone else can ask but not act.',
  propose: 'propose: spoken commands only propose; approvals are typed at the console.',
});

/** `sol-ghost voice [owner|verified|propose]`: show or set (typed at a terminal) what your spoken word can do. */
async function cmdVoice(args) {
  const paths = resolvePaths();
  const want = String(args[0] ?? '').trim().toLowerCase();
  const saved = savedVoiceAuthority(paths);
  const now = resolveVoiceAuthority(process.env, saved);
  if (!want) {
    const from = process.env.SOL_GHOST_VOICE_AUTHORITY ? 'SOL_GHOST_VOICE_AUTHORITY' : saved ? 'saved' : 'default';
    console.log(`voice authority: ${VOICE_MODE_LINES[now]} (${from})`);
    return 0;
  }
  if (!VOICE_AUTHORITIES.includes(want)) { console.error(`usage: sol-ghost voice [${VOICE_AUTHORITIES.join('|')}]`); return 2; }
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) { console.error('✗ What your voice can do is set by you at a terminal.'); return 78; }
  mkdirSync(paths.state, { recursive: true, mode: 0o700 });
  writeFileSync(join(paths.state, 'voice-authority'), `${want}\n`, { mode: 0o600 });
  console.log(`voice authority: ${VOICE_MODE_LINES[want]}`);
  if (process.env.SOL_GHOST_VOICE_AUTHORITY && process.env.SOL_GHOST_VOICE_AUTHORITY.trim().toLowerCase() !== want) console.log(`! SOL_GHOST_VOICE_AUTHORITY=${process.env.SOL_GHOST_VOICE_AUTHORITY} in this shell still wins here.`);
  console.log('Takes effect the next time Sol Ghost starts.');
  return 0;
}

/** A line typed at this terminal (resolves '' on Ctrl-D). */
function askLine(rl, question) {
  return new Promise((resolve) => {
    const onClose = () => resolve('');
    rl.once('close', onClose);
    rl.question(question, (answer) => { rl.off('close', onClose); resolve(answer.trim()); });
  });
}

async function cmdEnroll(args) {
  const paths = resolvePaths();
  const running = readDaemonState(paths);
  const blockers = enrollBlockers({
    stdinTTY: process.stdin.isTTY === true,
    stdoutTTY: process.stdout.isTTY === true,
    ghostRunningPid: running && pidAlive(running.pid) ? running.pid : null,
    micTool: args.includes('--forget') || existsSync('/opt/homebrew/bin/sox') || existsSync('/opt/homebrew/bin/ffmpeg'),
    sttReady: args.includes('--forget') || (existsSync(paths.voice.whisper) && existsSync(paths.voice.sttModel)),
    speakerReady: args.includes('--forget') || (existsSync(paths.voice.speaker) && existsSync(paths.voice.speakerModel)),
  });
  if (blockers.length) { for (const b of blockers) console.error(`✗ ${b}`); return 78; }

  const ipc = createConsoleIpc({ onProgress: () => {} });
  let owner;
  try {
    // No attestation key here: enrollment mints nothing. The voice path is not running at all.
    owner = await openOwnerVoice({ paths, attestationKeyHex: undefined, ipcMain: ipc.ipcMain, isAuthoritativeSender: ipc.isAuthoritativeSender });
  } catch (error) {
    console.error(`✗ Solomon's owner-voice modules did not load from ${paths.ownerVoiceModules}: ${error?.message || error}`);
    return 1;
  }
  const IPC = owner.modules.OWNER_VOICE_IPC;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let mic = null;
  const stop = () => { try { mic?.kill('SIGTERM'); } catch { /* gone */ } try { rl.close(); } catch { /* closed */ } owner.dispose(); };
  // Ctrl-C reaches readline (raw TTY), not the process; a closed terminal or a kill arrives as a signal. Each one
  // cancels: the samples are wiped, the speaker model and the mic stop, nothing is saved.
  let quitting = false;
  const quit = (code) => { if (quitting) return; quitting = true; console.log('\nCancelled. Nothing was saved.'); void ipc.invoke(IPC.enrollCancel).finally(() => { stop(); process.exit(code); }); };
  rl.on('SIGINT', () => quit(130));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => quit(130));
  try {
    const status = await ipc.invoke(IPC.status);
    const words = challengeWords();
    if (args.includes('--forget')) {
      if (!status.enrolled && status.state !== 'corrupt' && status.state !== 'reenroll_required') { console.log('No voiceprint is enrolled.'); }
      const typed = await askLine(rl, `Delete your voiceprint and its Keychain key? Type "${words}" to confirm: `);
      if (typed.toLowerCase() !== words) { console.log('Not deleted.'); return 1; }
      const r = await ipc.invoke(IPC.forget);
      const key = owner.safeStorage.destroyKey();
      console.log(`${r.removed ? 'Voiceprint deleted (zero-filled, then removed)' : 'No voiceprint file was there'}; Keychain key ${key.removed ? 'deleted, so any old copy (a backup) can no longer be opened' : 'was not there'}.`);
      return r.ok && key.ok ? 0 : 1;
    }
    if (status.sealing !== 'available') { console.error('✗ The login Keychain is not available (locked?), so a voiceprint cannot be sealed. Nothing was recorded.'); return 1; }
    console.log(status.enrolled
      ? `You already have a voiceprint (${String(status.enrolledAt).slice(0, 10)}, ${status.sampleCount} samples). Enrolling again replaces it.`
      : 'Enroll your voice so that your spoken "yes, go ahead" approves, and nobody else\'s does.');
    console.log(`You'll read ${status.limits.targetSamples} short sentences aloud. Only a voiceprint (numbers, sealed with a key in your Keychain) is kept; no audio is ever stored.`);
    const typed = await askLine(rl, `Type "${words}" to begin: `);
    if (typed.toLowerCase() !== words) { console.log('Not started.'); return 1; }

    console.log('Loading the speaker model…');
    const warm = await owner.ov.supervisor.warm({ timeoutMs: 90_000 });
    if (!warm.ok) { console.error(`✗ The speaker model did not start (${warm.reason}).`); return 1; }
    console.log("Learning Solomon's own voice first, so its echo can never count as you…");
    const self = await learnSelfPrint(owner.ov);
    if (!self.ok) console.log("  ! Could not learn Solomon's voice; its echo is still refused while it is talking.");

    mic = openMicrophone({ exists: existsSync });
    if (!mic) { console.error('✗ No microphone tool (brew install sox).'); return 1; }
    const segmenter = createSegmenter({ endSilenceMs: 900 });
    const pending = [];
    let wake = null;
    const push = (item) => { if (wake) { const w = wake; wake = null; w(item); } else pending.push(item); };
    let listening = false;
    mic.stdout.on('data', (chunk) => {
      if (!listening) return;
      for (const utt of segmenter.push(chunk)) { listening = false; push({ kind: 'utterance', utt }); }
    });
    mic.once('exit', () => push({ kind: 'end' }));
    rl.on('line', (text) => push({ kind: 'line', text }));
    rl.on('close', () => { if (!quitting) push({ kind: 'end' }); });
    const next = () => {
      for (const u of pending.splice(0).filter((p) => p.kind === 'utterance')) u.utt.samples.fill(0); // stale audio: never a sample
      segmenter.reset();
      listening = true;
      return new Promise((resolve) => { wake = resolve; });
    };
    console.log('Speak each sentence when it appears. Type "done" to finish after 3, "cancel" to stop.');
    const result = await runEnrollment({
      ov: owner.ov, ipc, channels: IPC, next,
      transcribe: (samples) => transcribe(samples, { whisper: paths.voice.whisper, model: paths.voice.sttModel, language: process.env.SOL_GHOST_LANG || 'en' }),
      embed: (samples) => embedUtterance(owner.ov, samples, { timeoutMs: 20_000 }),
      out: (line) => console.log(line),
    });
    if (!result.ok) { console.error(`✗ Not enrolled: ${result.reason}${result.meanPairwise !== undefined ? ` (consistency ${result.meanPairwise}/${result.minPairwise})` : ''}. Nothing was saved.`); return 1; }
    console.log(`✓ Enrolled: ${result.sampleCount} samples, consistency ${result.meanPairwise} (lowest ${result.minPairwise}). Sealed in ${paths.state}/owner-voice with a key in your login Keychain.`);
    console.log(resolveVoiceAuthority(process.env, savedVoiceAuthority(paths)) === 'verified'
      ? 'Start Sol Ghost again; a spoken "yes, go ahead" in your voice now approves.'
      : 'To make only your voice count, run: sol-ghost voice verified   (then start Sol Ghost again).');
    return 0;
  } finally {
    stop();
  }
}

/** Pure: one line about the mac provider from the /api/agent/status body. */
export function handsLine(body) {
  const mac = (body?.providers ?? []).find((p) => p.providerId === 'mac');
  if (!mac) return { live: false, line: 'Hands: no Mac provider in this build.' };
  const live = mac.state === 'LIVE' && mac.toolCount > 0;
  return { live, line: live ? `Hands: ghost-os live (${mac.toolCount} Mac tools, ${body.toolCount} tools in all).` : `Hands: not live yet — ${mac.state}: ${mac.detail}.` };
}

/** Pure: is this the window's rule set, with this terminal as the owner? */
export function rulesVerdict(data) {
  if (!data) return { ok: false, line: 'Solomon did not report its rules (/api/control/status). Not starting.' };
  if (data.enforced !== true) return { ok: false, line: 'Solomon started WITHOUT principal enforcement, so any local program could approve. Not starting.' };
  if (data.principal?.kind !== 'operator_typed') return { ok: false, line: `This console is not recognised as the owner (${data.principal?.kind ?? 'unknown'}). Not starting.` };
  return { ok: true, line: 'Rules: enforced, same as the window. This terminal is the owner console.' };
}

async function warmHands(port, headers) {
  let last = { live: false, line: 'Hands: no answer from /api/agent/status.' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const r = await agentStatus(port, { headers }).catch(() => null);
    if (r?.json?.ok) last = handsLine(r.json);
    if (last.live) return last.line;
    await new Promise((res) => setTimeout(res, 3_000));
  }
  return last.line;
}

async function cmdSay(args) {
  const paths = resolvePaths();
  const port = resolvePort(args, paths);
  const text = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--port' && args[i - 1] !== '--conversation').join(' ').trim();
  if (!text) { console.error('usage: sol-ghost say "<text>" [--conversation <id>]'); return 2; }
  const r = await turn(port, { text, conversationId: flagValue(args, '--conversation') });
  console.log(r.spoken || `(HTTP ${r.status})`);
  if (r.confirmationRequired) console.log('↳ proposed. Approve it at the Sol Ghost console (y), or it expires.');
  if (r.conversationId) console.log(`conversation: ${r.conversationId}`);
  return r.ok ? 0 : 1;
}

function rssMb(pid) {
  try {
    const line = execFileSync('/usr/bin/top', ['-l', '1', '-pid', String(pid), '-stats', 'mem'], { encoding: 'utf8' }).trim().split('\n').at(-1).trim();
    const m = /^([\d.]+)([KMG])/.exec(line);
    if (!m) return null;
    return Math.round(Number(m[1]) * (m[2] === 'G' ? 1024 : m[2] === 'K' ? 1 / 1024 : 1));
  } catch { return null; }
}

function childPids(pid) {
  try { return execFileSync('/usr/bin/pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number); } catch { return []; }
}

async function cmdStatus(args) {
  const paths = resolvePaths();
  const state = readDaemonState(paths);
  const port = resolvePort(args, paths);
  const h = await health(port).catch(() => null);
  console.log(`runtime  ${h?.ok ? `up on 127.0.0.1:${port}` : `not answering on 127.0.0.1:${port}`}`);
  if (state && pidAlive(state.pid)) {
    const tree = [state.pid, ...childPids(state.pid)];
    for (const p of [...tree]) tree.push(...childPids(p));
    const total = [...new Set(tree)].reduce((n, p) => n + (rssMb(p) ?? 0), 0);
    console.log(`process  pid ${state.pid}, started ${state.startedAt}, ${total} MB across ${new Set(tree).size} processes (incl. compressed)`);
  } else console.log('process  no Sol Ghost running from this profile');
  if (h?.ok) {
    const c = await controlStatus(port).catch(() => null);
    const p = await pendingProposals(port).catch(() => null);
    const cd = c?.json?.data ?? {};
    console.log(`control  armed=${cd.armed ?? '?'} enforced=${cd.enforced ?? '?'} this shell=${cd.principal?.kind ?? '?'} (approvals only at the sol-ghost start terminal)`);
    const list = p?.json?.data?.proposals ?? [];
    console.log(`waiting  ${Array.isArray(list) ? list.length : 0} proposal(s)`);
  }
  return 0;
}

async function cmdStop() {
  const paths = resolvePaths();
  const state = readDaemonState(paths);
  if (!state?.pid || !pidAlive(state.pid)) { console.log('No Sol Ghost is running.'); clearDaemonState(paths); return 0; }
  // Only signal a process that is really Sol Ghost (a stale state file must never kill a reused pid).
  let command = '';
  try { command = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(state.pid)], { encoding: 'utf8' }); } catch { /* gone */ }
  if (!/sol-ghost[/\\]lib[/\\]cli\.mjs/.test(command)) { console.log(`pid ${state.pid} is not Sol Ghost; clearing the stale state file.`); clearDaemonState(paths); return 0; }
  process.kill(state.pid, 'SIGTERM');
  console.log(`Asked Sol Ghost (pid ${state.pid}) to stop.`);
  return 0;
}

async function cmdDoctor() {
  const paths = resolvePaths();
  const rows = [];
  const check = (ok, label, fix) => rows.push(`${ok ? '✓' : '✗'} ${label}${ok || !fix ? '' : `\n    → ${fix}`}`);
  let build = null;
  try { build = JSON.parse(readFileSync(paths.buildStamp, 'utf8')); } catch { /* missing */ }
  if (paths.runtimeSource === 'fork') {
    let from = null;
    try { from = JSON.parse(readFileSync(join(paths.fork.solomon, 'IMPORTED_FROM.json'), 'utf8')); } catch { /* none */ }
    check(true, `Solomon engines in solomon/ (TSS ${from?.sha?.slice(0, 9) ?? '?'}, UI stripped)`);
    check(paths.forkInstalled, 'server dependencies installed', `npm ci --prefix ${paths.fork.solomon}/server`);
    check(existsSync(join(paths.resources, 'voice-runtime')), `native runtimes (voice, guardrails) from ${paths.resources}`, 'Install Solomon.app once, or set SOL_GHOST_RESOURCES to a built Resources folder.');
  } else {
    const runtimeLabel = paths.runtimeSource === 'bundle' ? `Solomon runtime inside ${paths.app} (no Solomon.app needed)` : `Solomon runtime borrowed from ${paths.app}`;
    check(existsSync(paths.binary), `${runtimeLabel}${build ? ` (build ${build.buildId}, ${build.builtAt})` : ''}`, paths.runtimeSource === 'bundle' ? 'Rebuild Sol Ghost.app (TSS: npm run package:ghost).' : 'Use the built Sol Ghost.app (TSS: npm run package:ghost), or install Solomon.app.');
    check(existsSync(paths.headlessEntry), 'headless launcher inside the runtime', 'Rebuild from TSS main (desktop/headless-server.mjs).');
  }
  rows.push(`· data: ${paths.runtimeHome}${paths.sharesDesktopData ? " (SHARED with the window app: opt-in; never both at once)" : " (Sol Ghost's own; the window app's data is never written)"}`);
  const ghost = findGhostBinary();
  check(Boolean(ghost), `ghost-os${ghost ? ` (${ghost})` : ''}`, 'brew install ghostwright/ghost-os/ghost-os && ghost setup   (grants Accessibility)');
  check(await ollamaUp(), 'Ollama answering on :11434', 'brew services start ollama');
  check(existsSync(paths.voice.whisper) && existsSync(paths.voice.sttModel), 'bundled whisper.cpp + model', 'Rebuild Sol Ghost.app (voice-runtime is part of the bundle).');
  check(existsSync('/opt/homebrew/bin/sox') || existsSync('/opt/homebrew/bin/ffmpeg'), 'microphone capture tool (sox or ffmpeg)', 'brew install sox');
  const custom = String(process.env.SOL_GHOST_WAKE_PHRASES || '').split(',').map((p) => p.trim()).filter(Boolean);
  const solomonWord = readWakePhrases(paths.voice.wakeKeywords);
  rows.push(`✓ wakes on: "${(custom.length ? custom : DEFAULT_WAKE_PHRASES)[0]}"${solomonWord.length ? ` and your Solomon wake word "${solomonWord[0]}"` : ''} (starts asleep)`);
  const voiceMode = resolveVoiceAuthority(process.env, savedVoiceAuthority(paths));
  rows.push(`· voice authority: ${VOICE_MODE_LINES[voiceMode]}`);
  const ownerVoice = await openOwnerVoice({ paths, attestationKeyHex: undefined }).catch(() => null);
  const ownerStatus = ownerVoice ? ownerVoice.ov.status() : null;
  ownerVoice?.dispose();
  if (voiceMode === 'verified') check(ownerStatus?.enrolled === true, ownerVoiceLine(ownerStatus).replace(/^Owner voice: /, 'owner voice: '), ownerStatus?.sealing === 'unavailable' ? 'Unlock your login Keychain, then: sol-ghost enroll' : 'sol-ghost enroll   (typed at a terminal, with Sol Ghost quit)');
  else rows.push(`· voiceprint: ${ownerStatus?.enrolled ? `enrolled (${ownerStatus.sampleCount} samples), used only by: sol-ghost voice verified` : 'not enrolled (only the verified mode uses one)'}`);
  const chrome = await syncChromeConnector(paths).catch((e) => ({ status: { state: 'error' }, line: `Chrome connector: ${e.message}` }));
  check(!['not-set-up', 'missing', 'error'].includes(chrome.status?.state), chrome.line.replace(/^Chrome connector: /, 'Chrome connector: '), 'sol-ghost chrome   (then Load unpacked once in chrome://extensions)');
  const blockers = await startBlockers(paths, DEFAULT_PORT);
  const running = readDaemonState(paths);
  check(blockers.length === 0 || (running && pidAlive(running.pid)), running && pidAlive(running.pid) ? `Sol Ghost running (pid ${running.pid})` : 'free to start', blockers.join('\n    → '));
  try {
    const swap = execFileSync('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }).trim();
    const free = execFileSync('/usr/bin/memory_pressure', [], { encoding: 'utf8' }).trim().split('\n').at(-1);
    rows.push(`· memory: ${free.replace('System-wide memory free percentage:', 'free')} · swap ${swap.replace(/\s+\(encrypted\)/, '')}`);
  } catch { /* informational */ }
  console.log(rows.join('\n'));
  return 0;
}

async function main(argv) {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case 'start': return cmdStart(args);
    case 'enroll': return cmdEnroll(args);
    case 'voice': return cmdVoice(args);
    case 'say': return cmdSay(args);
    case 'mcp': {
      const paths = resolvePaths();
      await serveStdio({ port: resolvePort(args, paths), version: VERSION });
      return 0;
    }
    case 'status': return cmdStatus(args);
    case 'stop': return cmdStop();
    case 'doctor': return cmdDoctor();
    case 'chrome': {
      const r = await syncChromeConnector(resolvePaths(), { setup: true });
      if (r.created) console.log(`Set up. Now in Chrome: chrome://extensions → Developer mode → Load unpacked → ${r.created.folder}\n(extension id ${r.created.extensionId}; it talks to Solomon on 127.0.0.1:3001, so keep Sol Ghost on that port)`);
      console.log(r.line);
      return 0;
    }
    case 'settings': {
      // The windowless server still serves Solomon's own pages. They load only when you open them, in your
      // own browser, and close with the tab. The browser is a local program to Solomon: it can view and
      // propose; anything that needs your authority is still approved at the Sol Ghost console.
      const port = resolvePort(args, resolvePaths());
      execFileSync('/usr/bin/open', [`http://127.0.0.1:${port}/`]);
      console.log(`Opened http://127.0.0.1:${port}/ — approvals stay at the Sol Ghost console.`);
      return 0;
    }
    case '--version': case 'version': console.log(VERSION); return 0;
    default:
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(0, USAGE_LINES).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
      return cmd ? 2 : 0;
  }
}

function invokedDirectly() {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).then((code) => { if (typeof code === 'number') process.exit(code); }, (error) => { console.error(error); process.exit(1); });
}
