// proof.mjs — the voice build's VM harness proof (POC style; every number is the VM
// FLOOR: headless Chromium, SwiftShader, NO WebGPU adapter, 2 vCPU — the Mac figures are
// the open proof, not estimated here).
//
//   Phase A (synthesis): the wall's own voice module synthesizes the spoken ask with
//     Kokoro and transcribes it back with Whisper (closed loop), then renders the speech
//     to a WAV.
//   Phase B (the real spoken path): a fresh browser whose microphone IS that WAV (Chrome
//     fake audio capture) — press "Speak ask", speak, press "Stop · send": getUserMedia →
//     MediaRecorder → in-tab Whisper → transcript → the wall's ask pipeline (surface
//     'voice') → the browser seat answers → the card shows transcript + answer + VOICE.
//     Then the card's Speak button speaks the answer (AudioContext scheduling observed),
//     and a second typed ask proves the seat survived the trio resident.
//   Phase C (voice unavailable): a server whose voice store is EMPTY — the same mic flow
//     must land as a FAILED card with its true reason, recorded server-side in /asks.
// External requests are watched throughout: the voice must make ZERO.
import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const HP = '/home/hatch/workspace/kingmaker-4.4/work/voice-proof';
const ASK_TEXT = 'Write one sentence about a taco truck in Phoenix.';
const result = { env: 'VM floor — headless Chromium (SwiftShader, no WebGPU adapter), 2 vCPU', steps: {}, externalRequests: [], console: [] };
const log = (m) => { console.log(m); result.console.push(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, state, models) {
  const child = spawn('node', [`${HP}/harness/server-runner.mjs`], {
    env: { ...process.env, VOICE_PROOF_PORT: String(port), VOICE_PROOF_STATE: state, VOICE_PROOF_MODELS: models },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => log(`[server ${port}] ${String(d).trim()}`));
  child.stderr.on('data', (d) => log(`[server ${port} err] ${String(d).trim().slice(0, 300)}`));
  return child;
}
async function waitHttp(url, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) { try { const r = await fetch(url); if (r.ok) return true; } catch { /* not up yet */ } await sleep(1000); }
  throw new Error(`timeout waiting for ${url}`);
}
async function waitFor(fn, what, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) { const v = await fn(); if (v) return v; await sleep(2000); }
  throw new Error(`timeout waiting for: ${what}`);
}
function wavBytes(samples, sampleRate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}
const normWords = (s) => String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
function wer(ref, hyp) {
  const a = normWords(ref), b = normWords(hyp);
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return { wer: a.length ? +(dp[a.length][b.length] / a.length).toFixed(3) : 0, refWords: a.length, hypWords: b.length };
}

const CHROME_ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--mute-audio'];
function watchPage(page, tag) {
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') log(`[${tag} console] ${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => log(`[${tag} pageerror] ${String(e).slice(0, 300)}`));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith('http://127.0.0.1') && !u.startsWith('blob:') && !u.startsWith('data:')) result.externalRequests.push(`${tag}: ${u}`); });
}
const seatLine = (page) => page.evaluate(() => document.querySelector('.seatline')?.textContent?.trim() ?? null);
const voiceLine = (page) => page.evaluate(() => document.querySelector('.voicebar')?.textContent?.trim() ?? null);
const cards = (page) => page.evaluate(() => [...document.querySelectorAll('.card')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
const heap = (page) => page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : null));

let serverA = null, serverC = null;
try {
  // ── the main server: GGUF staged, full voice store ──────────────────────────
  serverA = startServer(8941, `${HP}/state`, `${HP}/voice-models`);
  await waitHttp('http://127.0.0.1:8941/state');
  result.steps.manifest = await (await fetch('http://127.0.0.1:8941/voice/manifest')).json().then((m) => ({
    schema: m.schema, stt: m.stt?.id ?? null, tts: m.tts?.id ?? null, voice: m.tts?.voice ?? null,
    bundleFiles: m.bundle.length, pinnedFiles: m.pinned.length, artifactSha256: m.artifactSha256,
  }));
  log(`manifest: ${JSON.stringify(result.steps.manifest)}`);

  // ── Phase A: synthesis + closed loop in the wall's own page ─────────────────
  const browserA = await puppeteer.launch({ headless: true, args: CHROME_ARGS, userDataDir: `${HP}/profile-a` });
  const pageA = await browserA.newPage();
  watchPage(pageA, 'A');
  await pageA.goto('http://127.0.0.1:8941', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await waitFor(async () => { const s = await seatLine(pageA); return s && /READY|REFUSED|ERROR|UNAVAILABLE/i.test(s) ? s : null; }, 'phase A seat terminal', 420_000);
  result.steps.phaseASeat = await seatLine(pageA);
  log(`A seat: ${result.steps.phaseASeat}`);
  await waitFor(() => pageA.evaluate(() => Boolean(window.__kingmakerVoice)), 'phase A voice module', 60_000);
  result.steps.phaseAVoiceLine = await voiceLine(pageA);
  log(`A voice: ${result.steps.phaseAVoiceLine}`);

  const tSynth = Date.now();
  const synth = await pageA.evaluate(async (text) => {
    const r = await window.__kingmakerVoice.synthesizeSamples(text);
    return { sampleRate: r.sampleRate, n: r.samples.length, capped: r.capped, words: r.words, samples: Array.from(r.samples) };
  }, ASK_TEXT);
  result.steps.synthMs = Date.now() - tSynth;
  result.steps.synthAudioSec = +(synth.n / synth.sampleRate).toFixed(2);
  log(`A synth: ${result.steps.synthMs} ms → ${result.steps.synthAudioSec} s of audio`);
  const samples = new Float32Array(synth.samples);
  // Pad 4.5 s of trailing silence: Chrome's fake capture LOOPS the file, and the
  // padding pushes the loop point past the moment the harness stops recording — the
  // ear hears the sentence once, the way a person says it once.
  const padded = new Float32Array(samples.length + Math.round(synth.sampleRate * 4.5));
  padded.set(samples);
  writeFileSync(`${HP}/results/spoken-ask.wav`, wavBytes(padded, synth.sampleRate));

  const tLoop = Date.now();
  const loopText = await pageA.evaluate(async (arr) => window.__kingmakerVoice.transcribeSamples(new Float32Array(arr), 24000), Array.from(samples));
  result.steps.loopMs = Date.now() - tLoop;
  result.steps.loopTranscript = loopText;
  result.steps.loopWer = wer(ASK_TEXT, loopText);
  log(`A closed loop: "${loopText}" WER ${result.steps.loopWer.wer} in ${result.steps.loopMs} ms`);
  result.steps.phaseAHeap = await heap(pageA);
  await browserA.close();

  // ── Phase B: the real spoken path — the WAV is the microphone ──────────────
  const browserB = await puppeteer.launch({
    headless: true, userDataDir: `${HP}/profile-b`,
    args: [...CHROME_ARGS, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${HP}/results/spoken-ask.wav`],
  });
  const pageB = await browserB.newPage();
  watchPage(pageB, 'B');
  await pageB.goto('http://127.0.0.1:8941', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await waitFor(async () => { const s = await seatLine(pageB); return s && /READY/i.test(s) ? s : null; }, 'phase B seat ready', 420_000);
  result.steps.phaseBSeat = await seatLine(pageB);
  log(`B seat: ${result.steps.phaseBSeat}`);
  await waitFor(() => pageB.evaluate(() => {
    const b = [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask/.test(x.textContent));
    return b && !b.disabled ? true : null;
  }), 'phase B mic button enabled', 120_000);

  const clickMic = () => pageB.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask|Stop · send/.test(x.textContent))?.click(); });
  const tAsk = Date.now();
  await clickMic();
  await waitFor(async () => { const s = await voiceLine(pageB); return s && /EAR LISTENING/.test(s) ? s : null; }, 'ear listening', 240_000);
  log(`B listening after ${Date.now() - tAsk} ms (ear loaded while the ask is spoken)`);
  // The sentence ends at ~3.5 s; the padded file loops at ~8 s. Stop between them.
  await sleep(5000);
  await clickMic(); // Stop · send
  const doneCards = await waitFor(async () => {
    const cs = await cards(pageB);
    return cs.some((c) => /ASK \d+/.test(c) && /VOICE/.test(c) && /DONE/.test(c)) ? cs : null;
  }, 'spoken ask DONE on a VOICE card', 420_000);
  result.steps.spokenAskMs = Date.now() - tAsk;
  result.steps.spokenCard = doneCards.find((c) => /VOICE/.test(c));
  result.steps.spokenCardParts = await pageB.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find((c) => /VOICE/.test(c.textContent));
    if (!card) return null;
    const bodies = [...card.querySelectorAll('.card-body')].map((b) => b.textContent.trim());
    return { head: card.querySelector('.card-head')?.textContent ?? null, q: bodies[0] ?? null, a: bodies[1] ?? null };
  });
  result.steps.spokenTranscript = result.steps.spokenCardParts?.q?.replace(/^Q\s*/, '') ?? null;
  if (result.steps.spokenTranscript) result.steps.spokenWer = wer(ASK_TEXT, result.steps.spokenTranscript);
  log(`B spoken ask done in ${result.steps.spokenAskMs} ms; card: ${(result.steps.spokenCard ?? '').slice(0, 240)}`);

  // ── the trio resident: a second typed ask proves the seat survived ─────────
  // (Floor decode is ~0.3 tok/s: a full second answer can take many minutes. The wait
  // is sized for the floor, not for the product. The typed path also exercises the
  // pane's focus preservation: the wall re-renders on a timer while the owner types.)
  result.steps.heapAfterTrio = await heap(pageB);
  await pageB.type('#ask-text', 'write one short sentence about a lighthouse keeper in Maine');
  await pageB.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((b) => b.textContent === 'Ask')?.click(); });
  const finalCards = await waitFor(async () => {
    const cs = await cards(pageB);
    const done = cs.filter((c) => /ASK \d+/.test(c) && /DONE/.test(c));
    return done.length >= 2 ? cs : null;
  }, 'second typed ask DONE after the trio', 900_000).catch(async (e) => {
    result.steps.trioDebug = {
      cards: await cards(pageB),
      seatStatus: await (await fetch('http://127.0.0.1:8941/seat/status')).json().catch(() => null),
      asks: await (await fetch('http://127.0.0.1:8941/asks')).json().catch(() => null),
    };
    await pageB.screenshot({ path: `${HP}/results/proof-wall-trio-timeout.png`, fullPage: true }).catch(() => {});
    throw e;
  });
  result.steps.trioSecondAsk = finalCards.filter((c) => /ASK \d+/.test(c))[0]?.slice(0, 240);
  result.steps.heapFinal = await heap(pageB);
  log(`B trio: second ask answered; heap ${result.steps.heapAfterTrio} → ${result.steps.heapFinal}`);

  // ── spoken answer playback, scheduled end-to-end ────────────────────────────
  // Speak the first DONE card that actually carries answer text (the VOICE card
  // preferred). A floor-CPU seat sampling an empty answer is a seat event, recorded
  // as such — it must not make the speech proof vacuous.
  const tSpeak = Date.now();
  const speakPick = await pageB.evaluate(() => {
    const done = [...document.querySelectorAll('.card')].filter((c) => /ASK \d+/.test(c.textContent) && /DONE/.test(c.textContent));
    const usable = done.filter((c) => {
      const bodies = [...c.querySelectorAll('.card-body')].map((b) => b.textContent.trim());
      return bodies[1] && !/no spoken line/.test(bodies[1]);
    });
    const pick = usable.find((c) => /VOICE/.test(c.textContent)) ?? usable[0];
    if (!pick) return null;
    pick.querySelector('.minibtn')?.click();
    return { surface: /VOICE/.test(pick.textContent) ? 'voice' : 'window', head: pick.querySelector('.card-head')?.textContent ?? null };
  });
  if (!speakPick) throw new Error('no DONE card with answer text to speak — the speech proof would be vacuous');
  result.steps.speechCardSurface = speakPick.surface;
  const speechDone = await waitFor(async () => pageB.evaluate(() => {
    const v = window.__kingmakerVoice?.state();
    return v?.speech === 'done' && (v?.lastSpeech?.scheduled ?? 0) >= 1 ? { state: v } : null;
  }), 'spoken answer scheduled (speech done, ≥1 sentence scheduled)', 420_000);
  result.steps.speakMs = Date.now() - tSpeak;
  result.steps.speech = speechDone;
  log(`B speech (${speakPick.surface} card): ${JSON.stringify(speechDone).slice(0, 260)}`);
  await pageB.screenshot({ path: `${HP}/results/proof-wall.png`, fullPage: true });
  await browserB.close();

  // ── Phase C: voice unavailable — the failure must land as a FAILED card ────
  serverC = startServer(8942, `${HP}/state2`, `${HP}/empty-store`);
  await waitHttp('http://127.0.0.1:8942/state');
  result.steps.phaseCManifest = await (await fetch('http://127.0.0.1:8942/voice/manifest')).json().then((m) => ({ stt: m.stt, tts: m.tts }));
  const browserC = await puppeteer.launch({
    headless: true, userDataDir: `${HP}/profile-c`,
    args: [...CHROME_ARGS, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${HP}/results/spoken-ask.wav`],
  });
  const pageC = await browserC.newPage();
  watchPage(pageC, 'C');
  await pageC.goto('http://127.0.0.1:8942', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await waitFor(() => pageC.evaluate(() => {
    const b = [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask/.test(x.textContent));
    return b && !b.disabled ? true : null;
  }), 'phase C mic button enabled', 120_000);
  await pageC.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((x) => /Speak ask/.test(x.textContent))?.click(); });
  await waitFor(async () => { const s = await voiceLine(pageC); return s && /EAR LISTENING/.test(s) ? s : null; }, 'phase C listening', 60_000);
  await sleep(3000);
  await pageC.evaluate(() => { [...document.querySelectorAll('.askbox button')].find((x) => /Stop · send/.test(x.textContent))?.click(); });
  const failCards = await waitFor(async () => {
    const cs = await cards(pageC);
    return cs.some((c) => /FAILED/.test(c) && /no transcript was produced/.test(c)) ? cs : null;
  }, 'phase C FAILED card with the true reason', 120_000);
  result.steps.phaseCFailedCard = failCards.find((c) => /FAILED/.test(c))?.slice(0, 400);
  const asksC = await (await fetch('http://127.0.0.1:8942/asks')).json();
  result.steps.phaseCRecorded = asksC.asks.filter((a) => a.state === 'failed').map((a) => ({ surface: a.surface, text: a.text, error: a.error }));
  log(`C failed card: ${(result.steps.phaseCFailedCard ?? '').slice(0, 200)}`);
  log(`C recorded server-side: ${JSON.stringify(result.steps.phaseCRecorded)}`);
  await pageC.screenshot({ path: `${HP}/results/proof-wall-failure.png`, fullPage: true });
  await browserC.close();

  result.ok = true;
} catch (e) {
  result.ok = false;
  result.error = String(e?.stack ?? e).slice(0, 1200);
  log(`PROOF FAILED: ${result.error}`);
} finally {
  if (serverA) serverA.kill();
  if (serverC) serverC.kill();
  writeFileSync(`${HP}/results/proof-result.json`, JSON.stringify(result, null, 2));
  console.log(`external requests: ${result.externalRequests.length}`);
  process.exit(result.ok ? 0 : 1);
}
