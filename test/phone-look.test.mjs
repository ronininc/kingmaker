// Look and talk (lib/phone-look.mjs, POST /voice/look; docs/LOOK-AND-TALK.md is the contract): the one frame that goes
// with what was said, and the one request that carries both. A real browser runs the page in phone-look-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { chooseFrame, isAnswer, keepFrames, LOOK, noPictureLine, readLook, sharpness, speechBytes } from '../lib/phone-look.mjs';
import { fieldPhotoTurn, photoIntent, pictureType, savePhoto, VISION_MAX_BYTES } from '../lib/field-photo.mjs';
import { MAX_UTTERANCE_BYTES } from '../lib/phone-voice.mjs';
import { homeFolder } from '../lib/kingmaker-home.mjs';
import { createCompanion, PREVIEW_PAGES } from '../lib/phone-companion.mjs';

// ── WHICH FRAME ──────────────────────────────────────────────────────────────────────────────────────────────────────

const frame = (at, sharp = 1) => ({ at, sharp });

test('the frame: the sharpest one taken while the words were said, never a sharper one from before or after', () => {
  const frames = [frame(1000, 900), frame(1400, 10), frame(1800, 40), frame(2200, 25), frame(2600, 999)];
  assert.equal(chooseFrame(frames, 1700, 2400).at, 1800, 'the sharpest of 1400 (0.3 s before the first word), 1800 and 2200');
  assert.equal(chooseFrame([frame(1399, 9), frame(1400, 5), frame(2400, 7), frame(2401, 9)], 1700, 2400).at, 2400, 'both ends count, a millisecond past them does not');
  assert.equal(chooseFrame([frame(1400, 7), frame(1800, 7), frame(2200, 6)], 1700, 2400).at, 1800, 'of two as sharp as each other, the later');
  assert.equal(chooseFrame([frame(1000, 900), frame(1500, 1)], 1700, 2400, 300).at, 1500, 'a blurred frame from the right moment beats a sharp one from the wrong one');
});

test('the frame: none taken during the words → the newest there is; no frame at all → none', () => {
  assert.equal(chooseFrame([frame(100, 50), frame(500, 1)], 5000, 6000).at, 500, 'the newest, however sharp the older one');
  assert.equal(chooseFrame([frame(9000, 1), frame(9400, 1)], 5000, 6000).at, 9400, 'the camera opened after the last word');
  assert.equal(chooseFrame([], 5000, 6000), null);
});

test('sharpness: an edge counts more than the same edge blurred, and a flat picture has none', () => {
  const w = 32, h = 24;
  const picture = (at) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { const v = at(i % w, Math.floor(i / w)); d.set([v, v, v, 255], i * 4); } return d; };
  const edge = sharpness(picture((x) => (x < 16 ? 0 : 255)), w, h), soft = sharpness(picture((x) => Math.min(255, Math.max(0, (x - 8) * 16))), w, h), flat = sharpness(picture(() => 90), w, h);
  assert.ok(edge > soft * 4 && soft > 0, `${edge} > ${soft}`);
  assert.equal(flat, 0);
  assert.ok(sharpness(picture((x, y) => (y < 12 ? 0 : 255)), w, h) > 0, 'up and down counts as much as left and right');
  assert.equal(sharpness(picture(() => 90), 1, 1), 0);
});

test('memory: nothing older than 35 seconds, never more bytes than the limit, and always the newest', () => {
  const at = (...list) => list.map((n) => ({ at: n, bytes: 10 }));
  assert.deepEqual(keepFrames(at(0, 1000, 4999, 5000, 40_000), 40_000).map((f) => f.at), [5000, 40_000]);
  assert.deepEqual(keepFrames(at(1, 2, 3, 4), 5, 1000, 25).map((f) => f.at), [3, 4], 'the oldest go first');
  assert.deepEqual(keepFrames([{ at: 1, bytes: 10 }, { at: 2, bytes: 99 }], 3, 1000, 25).map((f) => f.at), [2], 'one big frame is still a frame');
  assert.deepEqual(keepFrames([], 5), []);
  assert.deepEqual([LOOK.everyMs, LOOK.maxPx, LOOK.quality, LOOK.keepMs, LOOK.leadMs], [400, 1280, 0.8, 35_000, 300]);
  assert.ok(LOOK.keepBytes <= 32_000_000);
});

test('the page runs this very code, and opens the camera only from a tap', () => {
  const html = PREVIEW_PAGES.app();
  for (const [name, fn] of Object.entries({ sharpness, chooseFrame, keepFrames })) assert.ok(html.includes(`const ${name}=${fn};`), `${name} is on the page, as it stands here`);
  assert.ok(html.includes(`const LOOK=${JSON.stringify(LOOK)};`));
  for (const id of ['look', 'lookV', 'lookOn', 'lookB', 'flipB', 'shutB']) assert.ok(html.includes(`id="${id}"`), id);
  const opens = [...html.matchAll(/.{0,60}\blookOn\((?!facing\))/g)].map((m) => m[0]);
  assert.ok(opens.length === 2 && opens.every((s) => /addEventListener\('click'/.test(s)), `only a tap opens it: ${opens.join(' | ')}`);
  assert.equal([...html.matchAll(/facingMode:\{/g)].length, 1, 'one place asks for a camera');
  assert.match(html, /visibilitychange[\s\S]{0,80}lookOff\(/); assert.match(html, /'pagehide',\(\)=>lookOff\(\)/);
  assert.match(html, /function endCall\(\)\{[^}]*?lookOff\(\)/); assert.match(html, /const ring=info=>\{[^}]*?lookOff\(\)/);
});

test('a bare yes or no is an answer and takes no picture; anything about the picture does', () => {
  for (const t of ['yes', 'Yes, run it.', 'Yes, go ahead.', 'approve it', 'No.', 'no thanks', 'Never mind.', 'don’t send it', 'Cancel that', 'Okay', 'Kingmaker, yes please', 'confirm tiger lamp', 'Yes, confirm tiger lamp.']) assert.ok(isAnswer(t), t);
  for (const t of ['', 'what is this', 'Yes, what is this?', 'Okay, read this', 'save it', 'No, look at this one', 'send this to Bob', 'confirm the address', 'stop sign', 'yes 这是什么']) assert.ok(!isAnswer(t), t);
});

test('the words of someone holding up a camera go to the vision lane', () => {
  for (const t of ['What is this?', 'What am I looking at?', 'what am I pointing at', 'Kingmaker, what’s in front of me?', "what's wrong here"]) assert.equal(photoIntent(t), 'look', t);
  assert.equal(photoIntent('read this'), 'read'); assert.equal(photoIntent('save this'), 'save');
  for (const t of ["what's next today", 'what is in front of the shop today', 'call Bob']) assert.equal(photoIntent(t), 'none', t);
});

// ── THE ONE REQUEST ──────────────────────────────────────────────────────────────────────────────────────────────────

const body = (chunks, { cut = false } = {}) => { const s = new PassThrough(); void (async () => { for (const c of chunks) { s.write(c); await new Promise((r) => setImmediate(r)); } if (cut) s.destroy(); else s.end(); })(); return s; };

test('the body: speech first, then the picture, wherever the network cuts the pieces', async () => {
  const sound = Buffer.from('SOUNDSOUND'), picture = Buffer.from('PICTURE'), all = Buffer.concat([sound, picture]);
  for (const size of [1, 3, 10, 11, all.length]) {
    const pieces = []; for (let i = 0; i < all.length; i += size) pieces.push(all.subarray(i, i + size));
    const r = await readLook(body(pieces), { speech: sound.length, maxPicture: 100 });
    assert.deepEqual([String(r.sound), String(r.picture), r.tooBig], ['SOUNDSOUND', 'PICTURE', false], `pieces of ${size}`);
  }
  assert.equal((await readLook(body([sound]), { speech: 10, maxPicture: 100 })).picture.length, 0, 'no picture came');
});

test('the body: a picture over the limit is dropped and the words kept; a body that is too short or far too long is refused', async () => {
  const over = await readLook(body([Buffer.from('SOUND'), Buffer.alloc(60), Buffer.alloc(60)]), { speech: 5, maxPicture: 100 });
  assert.deepEqual([String(over.sound), over.picture.length, over.tooBig], ['SOUND', 0, true]);
  await assert.rejects(readLook(body([Buffer.from('SOU')]), { speech: 5, maxPicture: 100 }), { code: 400 });
  await assert.rejects(readLook(body([Buffer.alloc(500)]), { speech: 5, maxPicture: 100, maxBody: 400 }), { code: 413 });
  const cut = await Promise.race([readLook(body([Buffer.from('SOUND'), Buffer.from('PICT')], { cut: true }), { speech: 5, maxPicture: 100 }), new Promise((r) => setTimeout(r, 150, 'nothing'))]);
  assert.equal(cut, 'nothing', 'a request cut off half way is no turn, not half of one');
  assert.deepEqual(['0', '32000', '', null, '-1', '1.5', '1e9', '99999999999'].map(speechBytes), [0, 32_000, null, null, null, null, null, null]);
});

test('what a picture is, by its first bytes', () => {
  const start = (s) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.alloc(20)]);
  assert.equal(pictureType(start('\xff\xd8\xff\xe0')), 'image/jpeg'); assert.equal(pictureType(start('\x89PNG\r\n\x1a\n')), 'image/png');
  assert.equal(pictureType(start('RIFF\0\0\0\0WEBP')), 'image/webp'); assert.equal(pictureType(start('\0\0\0\x18ftypheic')), 'image/heic');
  for (const s of ['GIF89a', '%PDF-1.7', '<svg xmlns="', '<html>', '\0\0\0\x18ftypqt  ', 'RIFF\0\0\0\0WAVE', '']) assert.equal(pictureType(Buffer.from(s, 'latin1')), '', s);
  assert.equal(pictureType(null), '');
});

// ── THE ROUTE ────────────────────────────────────────────────────────────────────────────────────────────────────────

const SPEECH = Buffer.alloc(16_000, 7);                                                              // half a second
const JPEG = (n = 600, fill = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);

/** One HTTPS call to the companion on this machine (its certificate's own rules are phone-companion.test.mjs's subject). */
function call(port, { method = 'POST', path, cookie = null, body = null, type = 'application/octet-stream' }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, rejectUnauthorized: false, agent: false, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': type } : {}) } }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject); req.end(body ?? undefined);
  });
}
/** A companion on this machine, its engine (`onTurn`) and its ears (`hear`) stood in for, and a way to pair phones. */
async function mac(t, opts = {}) {
  const state = mkdtempSync(join(tmpdir(), 'km-look-')), turns = [], heard = [], logs = [], words = { next: 'what is this' };
  const voice = { hear: async (buf) => { heard.push({ buf, bytes: Buffer.from(buf) }); return buf.length ? words.next : ''; }, speak: async () => null };
  const companion = createCompanion({ state, port: 0, setupPort: 0, host: 'localhost', icon: null, tailscale: () => null, tailscaleEvery: 0, voice, onTurn: async (text, meta) => { turns.push({ text, ...meta }); }, log: (event, data) => logs.push({ event, ...data }), ...opts });
  t.after(async () => { await companion.stop(); rmSync(state, { recursive: true, force: true }); });
  const port = Number(new URL((await companion.start()).app).port);
  const pair = async () => { const code = (await call(port, { path: '/admin/pair-link' })).json.code, r = await call(port, { path: '/pair-code', body: JSON.stringify({ code }), type: 'application/json' }); return /km=[a-f0-9]{48}/.exec(String(r.headers['set-cookie']))[0]; };
  const field = join(homeFolder('field', { env: { ...process.env, SOL_GHOST_HOME: state }, make: false }), 'primary');
  const files = () => (existsSync(field) ? readdirSync(field).sort() : []);
  const look = (cookie, picture = JPEG(), speech = SPEECH) => call(port, { path: `/voice/look?speech=${speech.length}`, cookie, body: Buffer.concat([speech, picture ?? Buffer.alloc(0)]) });
  return { state, port, pair, field, files, look, turns, heard, logs, words, call: (o) => call(port, o) };
}

test('words and picture arrive as one turn: the picture is a field photo like any other, and goes on this turn alone', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair(), picture = JPEG();
  const r = await m.look(phone, picture);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, heard: 'what is this', attached: true, saved: m.files()[0] });
  assert.equal(m.turns.length, 1, 'one turn');
  const [turn] = m.turns;
  assert.equal(turn.text, 'what is this');
  assert.match(turn.conversationId, /^phone-/);
  assert.deepEqual({ ...turn.image, receivedAt: 0 }, { path: join(m.field, m.files()[0]), mimeType: 'image/jpeg', filename: m.files()[0], receivedAt: 0 });
  assert.match(m.files()[0], /^[\d-]+ \S+ look\.jpg$/);
  assert.deepEqual(readFileSync(turn.image.path), picture, 'the very bytes the phone sent, and none of the speech');
  assert.equal(statSync(turn.image.path).mode & 0o777, 0o644);
  assert.deepEqual(m.heard[0].bytes, SPEECH, 'the transcriber got the speech and none of the picture');
  assert.ok(m.heard[0].buf.every((b) => b === 0), 'the sound is wiped once it is words');
  // It is the same `image` a photo sent from the phone's camera button gets on its turn.
  await m.call({ path: '/field/upload?name=image.jpg', cookie: phone, body: picture, type: 'image/jpeg' });
  await m.call({ path: '/voice/turn', cookie: phone, body: SPEECH });
  assert.deepEqual(Object.keys(m.turns[1].image).sort(), Object.keys(turn.image).sort());
  // With no camera an utterance is what it was: the words, and no picture left over from the last one.
  const plain = await m.call({ path: '/voice/turn', cookie: phone, body: SPEECH });
  assert.deepEqual(plain.json, { ok: true, heard: 'what is this' });
  assert.equal(m.turns[2].image, null);
  assert.ok(!m.logs.some((l) => JSON.stringify(l).includes('what is this')), 'what was said is in no log');
});

test('"what is this", "read this", "save this": the photo desk does with it what it does with a photo that was sent', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair(), env = { ...process.env, SOL_GHOST_HOME: m.state }, asked = [], lines = [];
  const deps = { governed: async (words, image) => { asked.push([words, image.path]); }, say: async (line) => { lines.push(line); }, visionReady: async () => true, save: (image, { folder }) => savePhoto(image, { folder, env }) };
  for (const words of ['What is this?', 'Read this.', 'Save this.']) { m.words.next = words; await m.look(phone); await fieldPhotoTurn({ ...m.turns.at(-1), deps }); }
  assert.deepEqual(asked, [['Look at this photo I just sent: What is this?', m.turns[0].image.path], ['Read the text in this photo I just sent: Read this.', m.turns[1].image.path]]);
  assert.equal(lines.length, 1); assert.match(lines[0], /^Saved your photo in Kingmaker's Documents/);
  assert.deepEqual(readFileSync(join(homeFolder('documents', { env, make: false }), m.turns[2].image.filename)), JPEG());
});

test('not paired: refused, and neither the words nor the picture get in', { timeout: 60_000 }, async (t) => {
  const m = await mac(t);
  for (const cookie of [null, `km=${'0'.repeat(48)}`]) assert.equal((await m.look(cookie)).status, 401);
  assert.deepEqual([m.turns.length, m.heard.length, m.files().length], [0, 0, 0]);
});

test('the picture did not come: Kingmaker says it heard the words, and asks the brain nothing', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair();
  const cases = {
    missing: null, 'too big': JPEG(VISION_MAX_BYTES), 'not a picture': Buffer.from('<html><script>alert(1)</script></html>'),
  };
  for (const [error, picture] of Object.entries(cases)) {
    const r = await m.look(phone, picture);
    assert.equal(r.status, 200, error);
    assert.deepEqual(r.json, { ok: true, heard: 'what is this', attached: false, error, say: noPictureLine('what is this') }, error);
  }
  assert.equal((await m.look(phone, Buffer.from('GIF89a……'))).json.error, 'not a picture');
  assert.equal(m.heard.length, 4, 'the words were heard every time');
  assert.deepEqual([m.turns, m.files()], [[], []], 'no turn ran and nothing was kept');
  assert.match(noPictureLine('what is this'), /I heard “what is this”, but the picture didn't reach me/);
  assert.ok(noPictureLine('word '.repeat(200)).length < 340, 'long words are cut short: the line is read aloud');
});

test('the picture cannot be saved: said in words too, never answered as if it had been seen', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair();
  mkdirSync(join(m.field, '..'), { recursive: true }); rmSync(m.field, { recursive: true, force: true }); writeFileSync(m.field, 'in the way');
  const r = await m.look(phone);
  assert.deepEqual([r.status, r.json.attached, r.json.error, m.turns.length], [200, false, 'not saved', 0]);
});

test('requests that are not a turn are refused: no length, a wrong one, too much speech, far too much of anything', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair(), at = (path, body = SPEECH) => m.call({ path, cookie: phone, body });
  for (const q of ['', '?speech=', '?speech=-5', '?speech=abc', '?speech=12.5']) assert.deepEqual([(await at(`/voice/look${q}`)).status, q], [400, q]);
  assert.deepEqual((await at(`/voice/look?speech=${SPEECH.length + 1}`)).json, { ok: false, error: 'short' });
  assert.equal((await at(`/voice/look?speech=${MAX_UTTERANCE_BYTES + 2}`)).status, 413);
  const flood = await at('/voice/look?speech=4', Buffer.alloc(33_000_000)).catch((e) => ({ status: 413, cut: e.code }));   // the Mac hangs up on it
  assert.equal(flood.status, 413);
  assert.equal((await m.call({ method: 'GET', path: '/voice/look?speech=4', cookie: phone })).status, 404);
  assert.deepEqual([m.turns.length, m.heard.length, m.files().length], [0, 0, 0]);
});

test('no words: no turn, and the picture is not kept', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair();
  m.words.next = '';
  assert.deepEqual((await m.look(phone)).json, { ok: true, heard: '' });
  assert.deepEqual((await m.look(phone, JPEG(), Buffer.alloc(0))).json, { ok: true, heard: '' });
  assert.deepEqual([m.turns, m.files()], [[], []]);
});

test('a yes said with the camera open reaches what is waiting for it: the words alone', { timeout: 60_000 }, async (t) => {
  const m = await mac(t), phone = await m.pair();
  await m.call({ path: '/field/upload?name=image.jpg', cookie: phone, body: JPEG(50), type: 'image/jpeg' });
  m.words.next = 'Yes, run it.';
  assert.deepEqual((await m.look(phone)).json, { ok: true, heard: 'Yes, run it.', attached: false });
  assert.deepEqual((await m.look(phone, null)).json, { ok: true, heard: 'Yes, run it.', attached: false }, 'nor does a yes wait for a picture');
  assert.deepEqual(m.turns.map((x) => [x.text, x.image]), [['Yes, run it.', null], ['Yes, run it.', null]]);
  assert.equal(m.files().length, 1, 'only the photo that was sent before');
  await m.call({ path: '/turn', cookie: phone, body: JSON.stringify({ text: 'what is it' }), type: 'application/json' });
  assert.equal(m.turns[2].image.filename, m.files()[0], 'which still goes on the turn it was sent for');
});

test('a picture never lands on another turn or another phone, however they cross', { timeout: 60_000 }, async (t) => {
  // The transcriber answers in the wrong order on purpose: the first to speak is the last to be heard.
  const hear = async (buf) => { const n = buf[0]; await new Promise((r) => setTimeout(r, 40 * (6 - n))); return `what is number ${n}`; };
  const m = await mac(t, { voice: { hear, speak: async () => null } }), phones = [await m.pair(), await m.pair()];
  await m.call({ path: '/field/upload?name=image.jpg', cookie: phones[0], body: JPEG(30, 99), type: 'image/jpeg' });
  const sent = [1, 2, 3, 4, 5].map((n) => m.look(phones[n % 2], JPEG(100, n), Buffer.alloc(8000, n)));
  const saved = (await Promise.all(sent)).map((r) => r.json.saved);
  assert.equal(new Set(saved).size, 5, 'each kept under its own name');
  assert.equal(m.turns.length, 5);
  const ids = new Map();
  for (const turn of m.turns) {
    const n = Number(/\d$/.exec(turn.text)[0]);
    assert.deepEqual(readFileSync(turn.image.path), JPEG(100, n), `turn ${n} has picture ${n}`);
    assert.equal(turn.image.filename, saved[n - 1]);
    ids.set(n % 2, ids.get(n % 2) ?? turn.conversationId); assert.equal(turn.conversationId, ids.get(n % 2), 'and is in its own phone\'s conversation');
  }
  assert.notEqual(ids.get(0), ids.get(1));
  // The photo sent earlier from the first phone is not left to surprise a later turn, and never reached the other phone.
  for (const cookie of phones) await m.call({ path: '/turn', cookie, body: JSON.stringify({ text: 'and now?' }), type: 'application/json' });
  assert.deepEqual(m.turns.slice(5).map((x) => x.image), [null, null]);
});

test('an iPhone\'s own format is made readable the way an upload is; a PNG goes as it is', { timeout: 60_000 }, async (t) => {
  const asked = [], toVision = async (path, mimeType, { size }) => { asked.push([mimeType, size]); return /heic/.test(mimeType) ? { path: `${path}.jpg`, mimeType: 'image/jpeg', converted: true } : { path, mimeType, converted: false }; };
  const m = await mac(t, { toVision }), phone = await m.pair();
  const heic = Buffer.concat([Buffer.from('\0\0\0\x18ftypheic', 'latin1'), Buffer.alloc(40)]), png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40)]);
  await m.look(phone, heic); await m.look(phone, png);
  assert.deepEqual(asked, [['image/heic', heic.length], ['image/png', png.length]]);
  assert.match(m.turns[0].image.path, / look\.heic\.jpg$/); assert.equal(m.turns[0].image.mimeType, 'image/jpeg');
  assert.match(m.turns[1].image.path, / look\.png$/); assert.equal(m.turns[1].image.mimeType, 'image/png');
});

test('when the Mac cannot take it: a failed transcriber and a refusing engine answer as they do for any utterance', { timeout: 60_000 }, async (t) => {
  const deaf = await mac(t, { voice: { hear: async () => { throw new Error('no model'); }, speak: async () => null } });
  assert.equal((await deaf.look(await deaf.pair())).status, 500);
  assert.deepEqual([deaf.turns, deaf.files()], [[], []]);
  const away = await mac(t, { onTurn: async () => { throw new Error('Kingmaker runs without its bar'); } });
  assert.equal((await away.look(await away.pair())).status, 503);
});

test('by hand, without the engine: the bar gets the words with the picture\'s path in them, as for a file dropped on it', { timeout: 60_000 }, async (t) => {
  const urls = [], m = await mac(t, { onTurn: null, openUrl: (url, done) => { urls.push(url); done(null); } }), phone = await m.pair();
  assert.equal((await m.look(phone)).status, 200);
  assert.equal(new URL(urls[0]).searchParams.get('text'), `what is this "${join(m.field, m.files()[0])}"`);
});
