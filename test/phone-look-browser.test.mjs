// Look and talk in a real browser: the real companion server and its page, a microphone that speaks and a camera whose
// every frame is numbered (Chromium's stand-in devices). Only the transcriber and the engine are stood in for. What a
// picture shows is compared with what the camera showed while the microphone was loud, both read apart from the page's code.
// About forty seconds; skipped where Playwright (or its Chromium) isn't installed: npm install brings neither.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion } from '../lib/phone-companion.mjs';

const chromium = (() => { try { return createRequire(import.meta.url)('playwright').chromium; } catch { return null; } })();
const skip = !chromium ? 'Playwright is not installed here' : !existsSync(chromium.executablePath()) && 'Playwright has no Chromium here';

/** A microphone that is quiet, speaks for `speech` seconds, and is quiet again (16-bit mono WAV; Chromium loops it). */
function voiceWav({ before, speech, after, rate = 48_000 }) {
  const n = Math.round((before + speech + after) * rate), out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  for (let i = Math.round(before * rate); i < (before + speech) * rate; i++) {
    const t = i / rate - before, pitch = 130 + 25 * Math.sin(8 * t), loud = 0.4 + 0.6 * Math.abs(Math.sin(13 * t));
    let v = 0; for (let k = 1; k <= 12; k++) v += Math.sin(2 * Math.PI * pitch * k * t) / k;
    out.writeInt16LE(Math.max(-1, Math.min(1, v * 0.45 * loud)) * 32_000, 44 + i * 2);
  }
  return out;
}
/** A camera: 80 frames, five a second. Each shows its number as eight squares, and under them the same squares reversed;
 *  every third frame is a sharp one (a fine check along its foot), the others are plain there. */
function numberedFilm(w = 640, h = 480) {
  const parts = [Buffer.from(`YUV4MPEG2 W${w} H${h} F5:1 Ip A1:1 C420\n`)], sq = w / 8, band = h / 3;
  for (let n = 0; n < 80; n++) {
    const y = Buffer.alloc(w * h, 128);
    for (let b = 0; b < 8; b++) for (let r = 0; r < band; r++) { const on = (n >> (7 - b)) & 1; y.fill(on ? 235 : 16, r * w + b * sq, r * w + (b + 1) * sq); y.fill(on ? 16 : 235, (r + band) * w + b * sq, (r + band) * w + (b + 1) * sq); }
    if (n % 3 === 0) for (let r = band * 2; r < h; r++) for (let c = 0; c < w; c++) y[r * w + c] = ((r >> 3) + (c >> 3)) & 1 ? 235 : 16;
    parts.push(Buffer.from('FRAME\n'), y, Buffer.alloc(w * h / 2, 128));
  }
  return Buffer.concat(parts);
}
/** Runs in the page beside its own script: every 40 ms it notes how loud the microphone is, which numbered frame the camera
 *  shows, and every camera that was ever opened. */
function observer() {
  localStorage.km_tour = '1';                                                   // no first-open tour over the call screen
  window.notes = []; const cameras = window.opened = new Set();
  // Decode the center of each swatch independently. Scaling the entire JPEG down to 8×3 let the checkerboard
  // and neighboring bits bleed into the number after lossy compression (e.g. frame 9 decoded as 1).
  window.numberOf = (picture) => { const c = document.createElement('canvas'); c.width = 8; c.height = 2; const x = c.getContext('2d');
    const w = picture.videoWidth || picture.width, h = picture.videoHeight || picture.height, bit = w / 8, band = h / 3;
    for (let b = 0; b < 8; b++) for (let row = 0; row < 2; row++) x.drawImage(picture, (b + .25) * bit, (row + .25) * band, bit / 2, band / 2, b, row, 1, 1);
    const d = x.getImageData(0, 0, 8, 2).data; let n = 0; for (let b = 0; b < 8; b++) n = n * 2 + (d[b * 4] > d[(8 + b) * 4] ? 1 : 0); return n; };

  window.observe = () => {
    const ctx = new AudioContext(), ear = ctx.createAnalyser(), d = new Float32Array(ear.fftSize), v = document.getElementById('lookV');
    ctx.createMediaStreamSource(C.stream).connect(ear);
    setInterval(() => { if (v.srcObject) cameras.add(v.srcObject.getVideoTracks()[0]); ear.getFloatTimeDomainData(d); notes.push({ at: performance.now(), loud: Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length) > 0.02, number: v.srcObject && v.videoWidth ? numberOf(v) : null }); }, 40);
  };
  // The last stretch of speech, and the numbers the camera showed from 0.3 s before it to its end, give or take 0.15 s: the
  // page hears in pieces of 85 ms, and a frame of this film is on for 200.
  window.saidWhile = () => {
    let last = notes.length - 1; while (last > 0 && !notes[last].loud) last--;
    let first = last; for (let i = last; i >= 0 && notes[first].at - notes[i].at < 500; i--) if (notes[i].loud) first = i;
    return [...new Set(notes.filter((n) => n.at >= notes[first].at - 450 && n.at <= notes[last].at + 150 && n.number !== null).map((n) => n.number))];
  };
  window.cameraStates = () => [...cameras].map((c) => c.readyState);
  window.askedFor = () => { const c = L.stream?.getVideoTracks()[0].getConstraints() ?? {}, plain = (v) => v?.ideal ?? v; return [plain(c.facingMode), plain(c.width)]; };   // a browser may shorten { ideal: x } to x
  window.read = async (jpeg) => { const p = await createImageBitmap(new Blob([typeof jpeg === 'string' ? Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0)) : jpeg], { type: 'image/jpeg' })); return { number: numberOf(p), w: p.width, h: p.height }; };
  // The numbers of the frames the page itself had to choose from (on a busy machine it takes fewer).
  window.hadToChoose = async () => (await Promise.all(L.frames.filter((f) => f.at >= C.from - LOOK.leadMs && f.at <= C.to).map((f) => read(f.jpeg)))).map((f) => f.number);
}
/** The controls on the call screen that are outside it or lie over one another (the camera's own buttons are on its picture). */
function clashes() {
  const box = (e) => { const r = e.getBoundingClientRect(); return r.width && r.height ? [r.left, r.top, r.right, r.bottom] : null; };
  const seen = [['orb', 'line', 'ptt', 'muteB', 'lookB', 'endB', 'sndB', 'mode', 'cst', 'lookOn', 'flipB', 'shutB'].map((id) => [id, box(document.getElementById(id))]), [...document.querySelectorAll('.ctls .lbl')].map((e) => [e.textContent, box(e)])].flat().filter(([, b]) => b);
  const out = seen.filter(([, b]) => b[0] < 0 || b[1] < 0 || b[2] > innerWidth || b[3] > innerHeight).map(([id]) => `${id} is cut off`);
  seen.forEach(([a, p], i) => seen.slice(i + 1).forEach(([b, q]) => { if (p[0] < q[2] - 1 && q[0] < p[2] - 1 && p[1] < q[3] - 1 && q[1] < p[3] - 1) out.push(`${a} over ${b}`); }));
  return out;
}

test('look and talk, in a real browser', { skip, timeout: 170_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-look-browser-')), state = join(dir, 'state'); mkdirSync(join(state, 'logs'), { recursive: true });
  writeFileSync(join(dir, 'mic.wav'), voiceWav({ before: 1.6, speech: 1.6, after: 1.8 })); writeFileSync(join(dir, 'camera.y4m'), numberedFilm());
  const turns = [], said = [], heard = [], sent = [], broken = []; let words = 'what is this', quiet = false, transcribed = null;
  let sound = voiceWav({ before: 0.05, speech: 0.3, after: 0.05, rate: 16_000 });
  const voice = { hear: async (buf) => { heard.push(buf.length / 32_000); return words; }, speak: async (text) => { said.push(text); return { bytes: await sound, type: 'audio/wav' }; } };
  const companion = createCompanion({ state, port: 0, setupPort: 0, host: 'localhost', icon: null, tailscale: () => null, tailscaleEvery: 0, voice, onTurn: async (text, meta) => { turns.push({ text, ...meta }); if (!quiet) say(`That is picture ${turns.length}.`); } });
  const say = (line) => appendFileSync(join(state, 'logs', 'bar.log'), `${new Date().toISOString()} Kingmaker: ${line}\n`);   // the engine's answer
  await companion.start();
  // The whole browser (channel 'chromium'), not its headless shell: only that one keeps to the permissions given below.
  const browser = await chromium.launch({ channel: 'chromium', args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'mic.wav')}`, `--use-file-for-fake-video-capture=${join(dir, 'camera.y4m')}`] });
  t.after(async () => { await browser.close(); await companion.stop(); rmSync(dir, { recursive: true, force: true }); });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true });
  await phone.grantPermissions(['microphone', 'camera']);   // the owner's yes to the system's own questions
  await phone.addInitScript(observer);
  const page = await phone.newPage();
  page.on('pageerror', (e) => broken.push(e.message));
  page.on('request', (r) => { const path = new URL(r.url()).pathname; if (r.method() === 'POST' && path !== '/voice/say') sent.push(path); });   // all it sends but the wish to hear an answer
  const until = async (what, fn, ms = 20_000) => { for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 40))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(`waited ${ms / 1000} s for: ${what}`); } };
  const turnNo = (n) => until(`turn ${n}`, () => turns[n - 1] && sent.length >= n);
  const listening = () => until('the call is listening again', () => page.evaluate(() => C.state === 'listening' && !C.busy));
  const speaking = (yes) => page.waitForFunction((want) => { const n = notes.slice(-6); return n.length === 6 && n.every((x) => x.loud === want); }, yes, { timeout: 20_000, polling: 40 });
  const look = async (turn) => page.evaluate((b64) => read(b64), readFileSync(turn.image.path).toString('base64'));

  await page.goto(companion.pairLink().appLink);
  await page.tap('#callB');
  await page.waitForFunction(() => C.stream);
  await page.evaluate(() => observe());

  await t.test('the camera never opens by itself; a tap on Camera opens the rear one, with a mark that says so', async () => {
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => [L.on, opened.size, C.stream.getVideoTracks().length]), [false, 0, 0], 'a call is the microphone only');
    assert.equal(await page.isVisible('#lookOn'), false);
    await page.tap('#lookB');
    await page.waitForFunction(() => L.on && L.frames.length);
    assert.deepEqual(await page.evaluate(() => askedFor()), ['environment', 1280]);
    for (const id of ['lookV', 'lookOn', 'flipB', 'shutB', 'orb', 'muteB', 'lookB', 'endB', 'sndB', 'mode']) assert.ok(await page.isVisible(`#${id}`), `${id} is there`);
    assert.equal((await page.textContent('#lookOn')).trim(), 'Camera on');
    assert.deepEqual(await page.evaluate(clashes), []);
    const kept = (w, h) => page.evaluate(([w, h]) => { const camera = document.createElement('canvas'), c = document.createElement('canvas'); camera.width = w; camera.height = h; lookDraw(c, c.getContext('2d'), camera, w, h, LOOK.maxPx); return [c.width, c.height]; }, [w, h]);
    assert.deepEqual([await kept(3000, 4000), await kept(640, 480)], [[960, 1280], [640, 480]], 'a bigger camera\'s frame is made 1280 px on its longest side, a smaller one is left as it is');
  });

  await t.test('what is said goes with the sharpest frame from while it was said: one request, one turn, a real JPEG', async () => {
    await turnNo(1);
    const [turn] = turns, shown = await page.evaluate(() => saidWhile()), got = await look(turn);
    assert.deepEqual([turn.text, turn.image.mimeType, turn.image.path.startsWith(state)], ['what is this', 'image/jpeg', true]);
    assert.deepEqual([got.w, got.h], [640, 480]);
    assert.ok(shown.length >= 5 && shown.length < 20, `the camera showed ${shown.length} different frames meanwhile`);
    assert.ok(shown.includes(got.number), `frame ${got.number} was on during the words (${shown})`);
    const choice = await page.evaluate(() => hadToChoose());
    assert.ok(choice.length > 1 && choice.includes(got.number), `it is one of the ${choice.length} the phone had (${choice})`);
    assert.equal(got.number % 3 === 0, choice.some((n) => n % 3 === 0), `and a sharp one, if it had one: ${got.number} of ${choice}`);
    assert.ok(heard[0] > 1.3 && heard[0] < 4, `the transcriber got ${heard[0]} s of sound`);
    assert.deepEqual(sent, ['/voice/look'], 'nothing else left the phone');
    assert.match(await page.textContent('#talk'), /The picture that went with your words/);
  });

  await t.test('the answer is spoken back as in any call', async () => {
    await until('the answer spoken', () => said.includes('That is picture 1.'));
    await listening();
    assert.equal(await page.evaluate(() => L.on), true, 'and the camera is still open for the next question');
  });

  await t.test('closed right after the words: the camera stops at once, and the words still go with what it saw', async () => {
    await speaking(false); await speaking(true); await new Promise((r) => setTimeout(r, 500));
    await page.tap('#shutB');
    const closed = await page.evaluate(() => ({ cameras: cameraStates(), on: L.on, mark: document.getElementById('look').offsetParent !== null }));
    assert.deepEqual(closed, { cameras: ['ended'], on: false, mark: false });
    await turnNo(2);
    const shown = await page.evaluate(() => saidWhile()), got = await look(turns[1]);
    assert.ok(shown.includes(got.number), `frame ${got.number} was on during the words (${shown})`);
    assert.equal(await page.evaluate(() => L.frames.length), 0, 'and then the phone keeps none');
    await listening();
  });

  await t.test('with the camera closed an utterance is what it always was', async () => {
    await turnNo(3);
    assert.deepEqual([turns[2].text, turns[2].image, sent.at(-1)], ['what is this', null, '/voice/turn']);
    await listening();
  });

  await t.test('hold to talk takes the picture too; flipping asks for the front camera and lets the rear one go', async () => {
    await page.tap('#mode');
    await page.tap('#lookB'); await page.waitForFunction(() => L.on && L.frames.length);
    assert.deepEqual(await page.evaluate(clashes), [], 'the bigger button fits as well');
    const flippedAt = await page.evaluate(() => performance.now());
    await page.tap('#flipB'); await page.waitForFunction(() => askedFor()[0] === 'user' && opened.size === 3);
    assert.ok(await page.evaluate((at) => L.frames.every(f => f.at >= at), flippedAt), 'the previous camera has no frames left to send');
    assert.deepEqual(await page.evaluate(() => cameraStates()), ['ended', 'ended', 'live'], 'never two at once');
    await speaking(false);
    await page.dispatchEvent('#ptt', 'pointerdown'); await speaking(true); await speaking(false); await page.dispatchEvent('#ptt', 'pointerup');
    await turnNo(4);
    const shown = await page.evaluate(() => saidWhile()), got = await look(turns[3]);
    assert.ok(shown.includes(got.number), `frame ${got.number} was on during the words (${shown})`);
    assert.equal(sent.at(-1), '/voice/look');
  });

  await t.test('no picture to send: the owner hears that, and the engine is asked nothing', async () => {
    await until('ready', () => page.evaluate(() => { if (C.state !== 'hold' || L.pending) return false; clearInterval(L.timer); L.frames = []; Object.defineProperty(L.stream.getVideoTracks()[0], 'muted', { value: true }); return true; }));
    await speaking(false);
    await page.dispatchEvent('#ptt', 'pointerdown'); await speaking(true); await speaking(false); await page.dispatchEvent('#ptt', 'pointerup');
    const line = await until('the words of it', () => said.find((s) => /the picture didn't reach me/.test(s)));
    assert.match(line, /^I heard “what is this”/);
    assert.match(await page.textContent('#talk'), /the picture didn't reach me/);
    assert.equal(turns.length, 4);
  });

  await t.test('in the background, and when the call ends, the camera is off', async () => {
    await page.tap('#shutB'); await page.tap('#lookB'); await page.waitForFunction(() => L.on && cameraStates().at(-1) === 'live');
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    assert.deepEqual(await page.evaluate(() => [L.on, cameraStates().includes('live'), L.frames.length]), [false, false, 0]);
    await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await page.evaluate(() => L.on), false, 'and coming back does not open it');
    await page.tap('#lookB'); await page.waitForFunction(() => L.on);
    await page.tap('#endB');
    assert.deepEqual(await page.evaluate(() => [L.on, cameraStates().includes('live'), C.on]), [false, false, false]);
  });

  await t.test('hung up while Kingmaker was still thinking: the next call hears the owner all the same', async () => {
    quiet = true;                                                                // the engine has the turn, and no answer yet
    const before = turns.length;
    await page.tap('#callB'); await turnNo(before + 1);
    await page.tap('#endB'); await page.tap('#callB'); await page.waitForFunction(() => C.stream && C.state === 'listening');
    await page.tap('#lookB'); await page.waitForFunction(() => L.on);
    words = new Promise((done) => { transcribed = done; }); const n = heard.length;   // these words stay with the transcriber
    await until('the next words', () => heard.length > n);
  });

  await t.test('Kingmaker calls just then: the ring closes the camera, and the reply goes back as before', async () => {
    await companion.ringer.ring({ id: 'r1', callerName: 'Kingmaker' });
    await page.waitForFunction(() => C.state === 'incoming');
    assert.deepEqual(await page.evaluate(() => [L.on, cameraStates().includes('live')]), [false, false]);
    const late = page.waitForResponse((r) => r.url().includes('/voice/look')); transcribed(''); words = 'what is this'; await (await late).finished(); await page.waitForTimeout(100);
    assert.deepEqual([await page.evaluate(() => C.state), await page.isVisible('#ansB')], ['incoming', true], 'what comes back late leaves the ring\'s screen alone');
    await page.tap('#ansB'); await until('the ring is answered', () => companion.ringer.connected());
    assert.equal(await page.isVisible('#lookB'), false, 'a ring has no camera button');
    const before = turns.length;
    assert.deepEqual(await companion.ringer.say('Two things today.'), { played: true });
    assert.deepEqual(await companion.ringer.listen({ maxMs: 20_000 }), { text: 'what is this' });
    companion.ringer.end();
    await page.waitForFunction(() => !C.on);
    assert.equal(turns.length, before, 'the reply is the ring\'s, not a turn');
  });

  await t.test('the camera refused: said in words, and the call goes on', async () => {
    await phone.clearPermissions(); await phone.grantPermissions(['microphone']);
    await page.tap('#callB'); await page.waitForFunction(() => C.stream && C.state === 'listening');
    await page.tap('#lookB');
    await page.waitForFunction(() => /camera isn’t allowed/.test(C.line.textContent));
    assert.deepEqual(await page.evaluate(() => [L.on, C.on, C.state]), [false, true, 'listening']);
  });

  // Hung up while the sound of a line is still being made: the call screen stays closed, and nothing is said.
  const hungUpBefore = async (line, tell) => {
    let made; sound = new Promise((done) => { made = done; }); tell(line); await until('its sound is being made', () => said.includes(line));
    await page.tap('#endB'); assert.equal(await page.evaluate(() => C.on), false);
    const late = page.waitForResponse((r) => r.url().endsWith('/voice/say')); made(voiceWav({ before: 0.05, speech: 1, after: 0.05, rate: 16_000 })); await (await late).finished(); await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(() => [C.el.classList.contains('on'), C.audio.paused]), [false, true], line);
  };
  await t.test('hung up is hung up: no late answer brings the call back, and no late microphone stays open', async () => {
    await hungUpBefore('An answer nobody waits for.', say);
    // Call and End in the same instant: the microphone opens when the call is already over, and has to be let go.
    await page.evaluate(() => { const stop = MediaStreamTrack.prototype.stop; window.stopped = 0; MediaStreamTrack.prototype.stop = function () { stopped++; stop.call(this); }; document.getElementById('callB').click(); document.getElementById('endB').click(); });
    await page.waitForFunction(() => stopped === 1, null, { timeout: 5000 }); await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => [C.el.classList.contains('on'), C.stream]), [false, null]);
  });

  await t.test('a ring in the middle of an answer stops it and can be answered, on one microphone that closes after it', async () => {
    sound = voiceWav({ before: 0.05, speech: 10, after: 0.05, rate: 16_000 });
    await page.tap('#callB'); await page.waitForFunction(() => C.stream && C.state === 'listening'); await page.tap('#muteB');   // muted: the owner says nothing here
    const first = await page.evaluateHandle(() => C.stream), mic = (stream) => stream.evaluate((s) => s.getAudioTracks()[0].readyState);
    say('A long answer.'); await page.waitForFunction(() => C.speaking);
    await companion.ringer.ring({ id: 'r2', callerName: 'Kingmaker' }); await page.waitForFunction(() => C.audio.paused && !C.speaking, null, { timeout: 6000 });   // it would go on for ten seconds
    assert.deepEqual([await page.evaluate(() => C.state), await page.isVisible('#ansB')], ['incoming', true]);
    await page.tap('#ansB'); await until('the ring is answered', () => companion.ringer.connected());
    const second = await page.evaluateHandle(() => C.stream);
    assert.deepEqual([await mic(first), await mic(second)], ['ended', 'live']);
    let line; await hungUpBefore('One more thing.', (text) => { line = companion.ringer.say(text); });
    assert.deepEqual(await line, { hangup: true }); assert.equal(await mic(second), 'ended');
  });

  assert.deepEqual(broken, [], 'the page\'s script never failed');
});
