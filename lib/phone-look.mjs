// lib/phone-look.mjs — look and talk: on a call from the phone, the camera can be open, and what the owner says goes to
// Kingmaker together with what the camera was looking at while it was said (docs/LOOK-AND-TALK.md is the contract).
//
// The phone keeps the last few seconds of frames in its own memory. When an utterance ends it picks ONE of them, and that
// frame and the words travel in one request (POST /voice/look, lib/phone-companion.mjs): one turn, or none. On the Mac the
// picture is a field photo like any other (lib/field-photo.mjs decides which tool takes it).
//
// sharpness, chooseFrame and keepFrames are the code the page itself runs: the app page carries their source as it stands
// here, so what the tests check is what the phone does. They use nothing outside themselves for that reason.

/** How the phone keeps frames while the camera is open, and which of them it may send. */
export const LOOK = Object.freeze({
  everyMs: 400,             // about two and a half frames a second
  maxPx: 1280,              // the longest side of a frame
  quality: 0.8,             // JPEG
  keepMs: 35_000,           // the longest utterance is 30 s; nothing older is kept
  keepBytes: 24_000_000,    // and never more than this many bytes of them
  smallPx: 320,             // the small copy that sharpness is measured on
  leadMs: 300,              // a frame from just before the first word still counts
});

/** Pure: how sharp a picture is — the gradient energy of a small grey copy of it (RGBA in, as a canvas gives it). */
export function sharpness(rgba, w, h) {
  const grey = new Float32Array(w * h);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
  let energy = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x, dx = grey[i + 1] - grey[i], dy = grey[i + w] - grey[i];
      energy += dx * dx + dy * dy;
    }
  }
  return w > 1 && h > 1 ? energy / ((w - 1) * (h - 1)) : 0;
}

/**
 * Pure: the one frame that goes with an utterance. Of the frames taken from `leadMs` before the speech began to its end,
 * the sharpest (the later of two equals); when none was taken then, the newest there is; with no frame at all, null.
 * frames: [{ at, sharp }], every time in milliseconds on one clock.
 */
export function chooseFrame(frames, began, ended, leadMs = 300) {
  const during = frames.filter((f) => f.at >= began - leadMs && f.at <= ended);
  let best = null;
  for (const f of during.length ? during : frames) {
    if (!best || (during.length ? f.sharp > best.sharp || (f.sharp === best.sharp && f.at > best.at) : f.at > best.at)) best = f;
  }
  return best;
}

/** Pure: the frames that stay in memory: none older than `ms`, and of the rest the newest that fit in `bytes` (always at
 *  least one). frames: [{ at, bytes }], oldest first, and so is what comes back. */
export function keepFrames(frames, now, ms = 35_000, bytes = 24_000_000) {
  let from = frames.length, size = 0;
  while (from > 0 && now - frames[from - 1].at <= ms) {
    size += frames[from - 1].bytes;
    if (size > bytes && from < frames.length) break;
    from--;
  }
  return frames.slice(from);
}

// ── ON THE MAC ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A body with more than this many bytes after the speech is refused; a picture over the limit but under this is dropped,
 *  and the words it came with are still heard. */
export const LOOK_BODY_MAX = 32_000_000;

/** Pure: ?speech=<how many bytes of the body are speech> → that number, or null when it isn't one. */
export const speechBytes = (v) => (/^\d{1,9}$/.test(String(v ?? '')) ? Number(v) : null);

/**
 * Read one look-and-talk body: the first `speech` bytes are the sound, everything after them is the picture, kept in
 * memory up to `maxPicture`. → { sound, picture, tooBig } (a picture over the limit is not kept: picture is empty and
 * tooBig true). Rejects with `code` 400 when the body ends before the speech does, 413 when it goes past LOOK_BODY_MAX.
 * A request that is cut off settles nothing: half a turn is no turn.
 */
export function readLook(req, { speech, maxPicture, maxBody = LOOK_BODY_MAX }) {
  return new Promise((resolve, reject) => {
    let parts = [], n = 0, tooBig = false, refused = false;
    req.on('data', (d) => {
      if (refused) return;
      n += d.length;
      if (n - speech > maxBody) { refused = true; parts = []; return reject(Object.assign(new Error('too big'), { code: 413 })); }
      if (tooBig) return;
      parts.push(d);
      if (n - speech > maxPicture) { tooBig = true; parts = [Buffer.from(Buffer.concat(parts).subarray(0, speech))]; }
    });
    req.on('end', () => {
      if (refused) return;
      const body = Buffer.concat(parts);
      if (body.length < speech) return reject(Object.assign(new Error('short'), { code: 400 }));
      resolve({ sound: body.subarray(0, speech), picture: body.subarray(speech), tooBig });
    });
  });
}

// The words an answer is made of: a yes or a no in some form, and what people put around one.
const ANSWERS = new Set('y yes yeah yep yup sure ok okay go ahead do run send proceed confirm confirmed approve approved allow accept n no nope cancel stop dont never nevermind deny reject thanks thank'.split(' '));
const AROUND = new Set('hey kingmaker and it that them now once for me mind please you'.split(' '));
// The two words a RED action wants said back: "confirm tiger lamp" (lib/session.mjs).
const TWO_WORDS = /^(?:(?:hey\s+)?kingmaker\W+)?(?:yes\W+)?confirm\s+(?!(?:the|this|that|these|those|it|an?|my|your|his|her|our|their)\b)[a-z]+\s+[a-z]+\W*$/i;
/**
 * Pure: is this nothing but an answer to something Kingmaker asked ("yes", "yes, run it", "no", "confirm tiger lamp")?
 * Then it goes on as the words alone, camera or not: a picture on it would send it to the photo desk, away from the
 * question it answers, and an approval must never be further off than saying it. "Yes, what is this?" is not such an answer.
 */
export function isAnswer(text) {
  const t = String(text ?? '').trim(), words = t.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  return TWO_WORDS.test(t) || (words.some((w) => ANSWERS.has(w)) && words.every((w) => ANSWERS.has(w) || AROUND.has(w)));
}

/** Pure: what the owner is told, on the screen and out loud, when the words came and the picture didn't. */
export function noPictureLine(heard) {
  const t = String(heard ?? '').trim(), said = t.length > 160 ? `${t.slice(0, 157)}…` : t;
  return `I heard “${said}”, but the picture didn't reach me, so I haven't done anything yet. Say it again, or close the camera to go on without one.`;
}
