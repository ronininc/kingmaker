// STT DOMAIN VOCABULARY BIAS — the resident whisper path the app actually uses carries an initial prompt.
//
// Live 2026-10-06: the operator said "the status of my bots in my CRM" and whisper wrote "the status of my
// butt to my CRMR"; he said "bot" and it wrote "bought". whisper.cpp's server takes a per-request `prompt`
// (the initial prompt) — decoding is conditioned as if that text had just been said. This suite drives the
// REAL runner (createWhisperRunners → createResidentStt) against a fake loopback whisper-server that records
// each multipart request, and the per-turn whisper-cli fallback through an injected spawn.
//
// FAILING-FIRST on f085ec206: SDV-02 (no prompt field was ever sent), SDV-07 (no --prompt arg), and the
// exports in SDV-01/06 did not exist.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWhisperRunners, buildSttDomainPrompt, wakeNamesFromPhrases, isSttPromptEcho, STT_DOMAIN_TERMS,
} from '../../desktop/packaged-speech-runners.mjs';
import { createResidentStt } from '../../desktop/resident-stt.mjs';

let passed = 0;
const ok = (cond, label, detail = '') => {
  assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`PASS ${label}`);
};

const dir = mkdtempSync(join(tmpdir(), 'stt-vocab-'));
const requestLog = join(dir, 'requests.log');
const replyFile = join(dir, 'reply.txt');
const worker = join(dir, 'worker');
// A fake whisper-server: health on <prefix>/health; every other request is recorded (raw multipart body)
// and answered with the text in reply.txt.
writeFileSync(worker, `#!${process.execPath}
const http = require('node:http');
const fs = require('node:fs');
const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];
http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === arg('--request-path') + '/health') { res.end('{"status":"ok"}'); return; }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    fs.appendFileSync(${JSON.stringify(requestLog)}, Buffer.concat(chunks).toString('latin1') + '\\n<<END>>\\n');
    res.end(JSON.stringify({ text: fs.readFileSync(${JSON.stringify(replyFile)}, 'utf8') }));
  });
}).listen(Number(arg('--port')), '127.0.0.1');
`, { mode: 0o755 });

// A short voiced clip (a 220 Hz tone well above the speech-energy bar), as 30 ms frames.
function voicedFrames() {
  const sr = 16000; const frames = [];
  for (let f = 0; f < 40; f += 1) {
    const frame = new Float32Array(480);
    for (let i = 0; i < 480; i += 1) frame[i] = 0.3 * Math.sin(2 * Math.PI * 220 * ((f * 480 + i) / sr));
    frames.push(frame);
  }
  return frames;
}
// The value of one multipart field in the LAST recorded request, or null when absent.
function lastField(name) {
  if (!existsSync(requestLog)) return null;
  const requests = readFileSync(requestLog, 'latin1').split('\n<<END>>\n').filter(Boolean);
  const last = requests[requests.length - 1] || '';
  const m = new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`).exec(last);
  return m ? Buffer.from(m[1], 'latin1').toString('utf8') : null;
}

try {
  // ── SDV-01: the prompt — the CURRENT name first (custom wake word / leased name), then the domain terms.
  const own = buildSttDomainPrompt(['hey solomon']);
  ok(own.startsWith('Solomon, ') && ['Ronin CRM', 'Orosolu', 'Mia', 'Kingmaker', "God's Eye", 'Titan', 'the bot', 'my bots'].every((t) => own.includes(t)),
    'SDV-01 the prompt carries the assistant name and every domain term (bot/bots, CRM, Ronin, Orosolu, Mia, Kingmaker, God\'s Eye, Titan)', own);
  const leased = buildSttDomainPrompt(['Hey Mia', 'mia']);
  ok(leased.startsWith('Mia, ') && leased.split(/,\s*/).filter((t) => /^mia\.?$/i.test(t)).length === 1, 'SDV-01a a CRM-leased name ("Mia") leads, and is never listed twice', leased);
  const custom = buildSttDomainPrompt(['hey jarvis']);
  ok(custom.startsWith('Jarvis, ') && !/solomon/i.test(custom), 'SDV-01b a custom wake word replaces the name — "Solomon" is never hardcoded', custom);
  ok(JSON.stringify(wakeNamesFromPhrases(['ok computer', 'Hey  Mia!', ''])) === JSON.stringify(['Computer', 'Mia']), 'SDV-01c names come from the wake phrases, address prefixes stripped');
  ok(Object.isFrozen(STT_DOMAIN_TERMS), 'SDV-01d the domain glossary is a fixed list');

  // ── SDV-02: the resident whisper-server request carries the prompt (FAILING-FIRST: never sent).
  writeFileSync(replyFile, ' Tell me the status of my bots in my CRM.');
  let phrases = ['hey solomon'];
  const { stt } = createWhisperRunners({ sttExecutable: join(dir, 'whisper-cli'), sttModel: 'unused', sttServerExecutable: worker, stripPhrases: () => phrases });
  try {
    const r = await stt.transcribe({ captured: voicedFrames(), generation: 1 });
    ok(r.ok === true && r.result.text === 'Tell me the status of my bots in my CRM.', 'SDV-02 the resident path transcribes normally', JSON.stringify(r));
    ok(lastField('prompt') === buildSttDomainPrompt(['hey solomon']), 'SDV-02a FAILING-FIRST: the /inference request carries the domain prompt as whisper\'s `prompt` field', String(lastField('prompt')));
    ok(lastField('temperature') === '0' && lastField('response_format') === 'json', 'SDV-02b the existing decode settings are unchanged');

    // SDV-03: the prompt follows a rename / a CRM lease on the very next utterance.
    phrases = ['Hey Mia'];
    await stt.transcribe({ captured: voicedFrames(), generation: 2 });
    ok(String(lastField('prompt')).startsWith('Mia, '), 'SDV-03 the next utterance after a lease uses the leased name', String(lastField('prompt')));

    // SDV-06: the prompt regurgitated on near-silence is dropped; a real command made of mostly glossary words is kept.
    phrases = ['hey solomon'];
    writeFileSync(replyFile, ' Solomon, Ronin CRM, Orosolu, Mia, Kingmaker.');
    const echo = await stt.transcribe({ captured: voicedFrames(), generation: 3 });
    ok(echo.ok === false && echo.reason === 'stt_prompt_echo', 'SDV-06 a transcript that is only the prompt coming back is not a command', JSON.stringify(echo));
    writeFileSync(replyFile, ' Check my bots in the Ronin CRM.');
    const real = await stt.transcribe({ captured: voicedFrames(), generation: 4 });
    ok(real.ok === true && real.result.text === 'Check my bots in the Ronin CRM.', 'SDV-06a a real command of mostly glossary words is kept', JSON.stringify(real));
  } finally { stt.dispose(); }
  const p = buildSttDomainPrompt(['hey solomon']);
  ok(isSttPromptEcho('Ronin CRM, Orosolu, Mia.', p) === true, 'SDV-06b an in-order run of the prompt ("Ronin CRM, Orosolu, Mia") is an echo');
  ok(isSttPromptEcho('my bots', p) === false && isSttPromptEcho('the bot', p) === false, 'SDV-06c a two-word reply ("my bots") is always kept');
  ok(isSttPromptEcho('check the bot status', p) === false && isSttPromptEcho('what is the weather in Paris', p) === false, 'SDV-06d a command with its own words is never an echo');
  ok(isSttPromptEcho('Ronin CRM, Orosolu', '') === false, 'SDV-06e no prompt, no echo test');
  // A short reply made of glossary words is SPEECH, not an echo — "which CRM?" → "the Orosolu CRM".
  const replies = ['The Orosolu CRM.', 'The Ronin CRM.', 'Mia, the CRM.', 'Solomon, my bots.', "God's Eye, Titan.", 'Titan, the bot.'];
  ok(replies.every((t) => isSttPromptEcho(t, p) === false), 'SDV-06f a short reply that only USES glossary words ("the Orosolu CRM") is kept',
    JSON.stringify(replies.filter((t) => isSttPromptEcho(t, p))));
  ok(isSttPromptEcho('Kingmaker, God\'s Eye, Titan, the bot, my bots.', p) === true && isSttPromptEcho('my bots the bot my bots the bot', p) === true,
    'SDV-06g an in-order run of the prompt, or a long glossary-only loop, is still an echo');

  // ── SDV-04: an explicit Spanish turn is not conditioned on the English glossary.
  writeFileSync(replyFile, ' ¿Cómo están mis bots?');
  const { stt: es } = createWhisperRunners({ sttExecutable: join(dir, 'whisper-cli'), sttModel: 'unused', sttServerExecutable: worker, language: 'es', stripPhrases: () => ['hey solomon'] });
  try {
    const r = await es.transcribe({ captured: voicedFrames(), generation: 5 });
    ok(r.ok === true && lastField('prompt') === null && lastField('language') === 'es', 'SDV-04 Spanish turns carry no prompt', JSON.stringify({ ok: r.ok, prompt: lastField('prompt') }));
  } finally { es.dispose(); }

  // ── SDV-05: the bias can be switched off (SOLOMON_STT_VOCAB_BIAS=0) — the request is exactly as before.
  writeFileSync(replyFile, ' Hello there.');
  const { stt: off } = createWhisperRunners({ sttExecutable: join(dir, 'whisper-cli'), sttModel: 'unused', sttServerExecutable: worker, vocabBias: '0', stripPhrases: () => ['hey solomon'] });
  try {
    const r = await off.transcribe({ captured: voicedFrames(), generation: 6 });
    ok(r.ok === true && lastField('prompt') === null, 'SDV-05 vocabBias 0 sends no prompt', JSON.stringify({ prompt: lastField('prompt') }));
  } finally { off.dispose(); }

  // ── SDV-07: the per-turn whisper-cli fallback (no resident worker) passes the same prompt as --prompt.
  const spawned = [];
  const fakeSpawn = (cmd, args) => {
    spawned.push({ cmd, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => { child.stdout.emit('data', ' open the bot board\n'); child.emit('close', 0); });
    return child;
  };
  const { stt: cli } = createWhisperRunners({ sttExecutable: join(dir, 'whisper-cli'), sttModel: 'unused', sttServerExecutable: join(dir, 'absent-server'), spawn: fakeSpawn, stripPhrases: () => ['hey solomon'] });
  try {
    const r = await cli.transcribe({ captured: voicedFrames(), generation: 7 });
    const call = spawned.find((s) => s.cmd.endsWith('whisper-cli'));
    const at = call ? call.args.indexOf('--prompt') : -1;
    ok(r.ok === true && at > 0 && call.args[at + 1] === buildSttDomainPrompt(['hey solomon']), 'SDV-07 FAILING-FIRST: the whisper-cli fallback is invoked with --prompt <domain prompt>', JSON.stringify(call?.args));
  } finally { cli.dispose(); }

  // ── SDV-08: the resident worker without a prompt sends none (backward compatible).
  const bare = createResidentStt({ executable: worker, model: 'unused', startupMs: 5000, idleReleaseMs: 0 });
  try {
    const wav = join(dir, 'speech.wav');
    writeFileSync(wav, Buffer.alloc(64));
    writeFileSync(replyFile, 'hello');
    await bare.transcribe(wav, 'en');
    ok(lastField('prompt') === null, 'SDV-08 resident.transcribe(wav, lang) with no prompt sends no prompt field');
    await bare.transcribe(wav, 'en', { prompt: '  ' });
    ok(lastField('prompt') === null, 'SDV-08a an empty prompt sends nothing');
  } finally { bare.dispose(); }

  console.log(`stt domain vocabulary PASS (${passed}/${passed})`);
} finally { rmSync(dir, { recursive: true, force: true }); }
