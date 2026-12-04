// Pure wake-keyword compiler for the sherpa-onnx keyword spotter (no Electron, no fs).
//
// The detector matches BPE-token keyword lines ("▁SO LO M ON ▁ST O P @solomon_stop").
// A typed phrase is tokenized from a precomputed word→tokens map (the exact
// sentencepiece output; a runtime greedy tokenizer mis-segments even "Solomon"),
// falling back to a greedy longest-match over the model vocabulary.
//
// WHY THE CONTROL LINES USE THE BARE NAME. The runtime file used to carry
// '<wake phrase> stop' — 'HEY SOLOMON STOP' for the default phrase. Its first
// tokens ARE the wake keyword, so the shorter wake line always fired first and the
// spoken stop / go-quiet controls were unreachable (measured with the real KWS:
// "Solomon stop" → no event; "Hey Solomon stop" → only a wake). Controls are now
// '<bare name> stop|go quiet|stand down' where the bare name drops a leading
// hey/ok/hi, and any control line that still has the wake tokens as a TOKEN prefix
// is rejected (it could never fire). A line the vocabulary cannot tokenize is
// omitted with an honest reason rather than written as a keyword the model can
// never match.

export const SEP = '▁'; // sentencepiece word-boundary marker (U+2581)

/** Control keyword ids → the action every consumer (sidecar, coordinator) agrees on. */
export const CONTROL_ACTION_BY_PHRASE = Object.freeze({
  solomon_stop: 'stop',
  solomon_go_quiet: 'go_quiet',
  solomon_stand_down: 'stand_down',
});

const CONTROL_KEYWORDS = Object.freeze([
  Object.freeze({ id: 'solomon_stop', suffix: 'stop' }),
  Object.freeze({ id: 'solomon_go_quiet', suffix: 'go quiet' }),
  Object.freeze({ id: 'solomon_stand_down', suffix: 'stand down' }),
]);

const SUMMON_PREFIXES = new Set(['HEY', 'OK', 'OKAY', 'HI']);

/** Parse the shipped wake-token-map.tsv ("WORD<TAB>▁TO KENS"). */
export function parseTokenMap(text) {
  const map = new Map();
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('\t');
    if (i > 0) map.set(line.slice(0, i), line.slice(i + 1).trim());
  }
  return map;
}

/** Parse the model's tokens.txt ("<token> <id>" per line) into a vocabulary set. */
export function parseVocab(text) {
  const vocab = new Set();
  for (const line of String(text || '').split('\n')) {
    const t = line.split(/\s+/)[0];
    if (t) vocab.add(t);
  }
  return vocab;
}

export function greedyTokenizeWord(word, vocab) {
  const s = SEP + word; const out = []; let i = 0;
  while (i < s.length) {
    let m = null;
    for (let j = s.length; j > i; j -= 1) { const sub = s.slice(i, j); if (vocab.has(sub)) { m = sub; break; } }
    if (!m) return null;
    out.push(m); i += m.length;
  }
  return out;
}

// EXACT TOKENIZATION FOR ANY NAME (operator, 2026-10-01: "it's not recognizing wake words, which means it's not
// gonna recognize custom ones"). The KWS model's bpe.model is a sentencepiece UNIGRAM model: a word's tokens are
// the segmentation with the highest summed piece log-probability, which a greedy longest-match cannot reproduce
// ("SOLOMON" → greedy "▁SO LO MO N", the model's "▁SO LO M ON" — a keyword the detector can never match). The
// packaged app also never shipped wake-token-map.tsv, so every launch rewrote the operator's keyword file from
// the greedy guess. Now the piece scores are read from the model's own bpe.model (a tiny protobuf reader) and
// each word is segmented by Viterbi — the same answer sentencepiece gives, for "Solomon" and for any custom name.

/** Read sentencepiece ModelProto.pieces (field 1: { piece: 1 string, score: 2 float, type: 3 enum }) → Map piece→score. */
export function parseSentencepiecePieces(buffer) {
  const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const pieces = new Map();
  let pos = 0;
  const varint = () => { let r = 0; let shift = 0; for (;;) { const b = buf[pos++]; r += (b & 0x7f) * 2 ** shift; if (b < 0x80) return r; shift += 7; } };
  const skip = (wire) => { if (wire === 0) varint(); else if (wire === 1) pos += 8; else if (wire === 2) { const len = varint(); pos += len; } else if (wire === 5) pos += 4; else throw new Error(`wire ${wire}`); };
  try {
    while (pos < buf.length) {
      const tag = varint(); const field = Math.floor(tag / 8); const wire = tag & 7;
      if (field !== 1 || wire !== 2) { skip(wire); continue; }
      const len = varint(); const end = pos + len;
      let piece = ''; let score = 0; let type = 1;
      while (pos < end) {
        const t = varint(); const f = Math.floor(t / 8); const w = t & 7;
        if (f === 1 && w === 2) { const n = varint(); piece = new TextDecoder().decode(buf.subarray(pos, pos + n)); pos += n; }
        else if (f === 2 && w === 5) { score = view.getFloat32(pos, true); pos += 4; }
        else if (f === 3 && w === 0) type = varint();
        else skip(w);
      }
      pos = end;
      if (piece && type === 1) pieces.set(piece, score); // NORMAL pieces only (not <unk>/control/user-defined)
    }
  } catch (error) { if (process.env.SOLOMON_WAKE_TOKENIZER_DEBUG) console.error('sentencepiece parse', error); }
  // Pieces come first in ModelProto; whatever was read before a malformed tail is still exact.
  return pieces;
}

/** Viterbi segmentation of one word ("▁" + WORD) maximizing summed piece scores, or null when no segmentation exists. */
export function unigramTokenizeWord(word, pieces) {
  if (!pieces || !pieces.size) return null;
  const s = SEP + word; const n = s.length;
  const best = new Array(n + 1).fill(-Infinity); const back = new Array(n + 1).fill(-1);
  best[0] = 0;
  let maxLen = 0; for (const p of pieces.keys()) if (p.length > maxLen) maxLen = p.length;
  for (let i = 0; i < n; i += 1) {
    if (best[i] === -Infinity) continue;
    for (let j = i + 1; j <= Math.min(n, i + maxLen); j += 1) {
      const score = pieces.get(s.slice(i, j));
      if (score === undefined) continue;
      if (best[i] + score > best[j]) { best[j] = best[i] + score; back[j] = i; }
    }
  }
  if (best[n] === -Infinity) return null;
  const out = []; for (let j = n; j > 0; j = back[j]) out.unshift(s.slice(back[j], j));
  return out;
}

// "José" is spoken JOSE: fold accents to their base letter before keeping A–Z, so a name with an accent compiles
// to the word that is said instead of being cut at the accent ("JOS"). A letter with no A–Z base (non-Latin
// script) still drops out, and a phrase left with no word is refused as untokenizable.
function foldAccents(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}+/gu, '');
}

function phraseWords(phrase) {
  return foldAccents(phrase).toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * Tokenize a phrase into one keyword-line token string, or null when any word
 * cannot be represented by this model's vocabulary. Pure: the map and vocab are
 * arguments (main loads them from the packaged runtime).
 */
export function tokenizeWakePhrase(phrase, { map = new Map(), vocab = new Set(), pieces = new Map() } = {}) {
  const words = phraseWords(phrase);
  if (words.length === 0) return null;
  const tokens = [];
  for (const w of words) {
    // The model's own scores first (exact for any word); the shipped map, then greedy, only without them.
    let t = (pieces.size ? unigramTokenizeWord(w, pieces)?.join(' ') : null) || map.get(w);
    if (!t) { const g = greedyTokenizeWord(w, vocab); if (!g) return null; t = g.join(' '); }
    if (vocab.size) { for (const tok of t.split(/\s+/)) if (!vocab.has(tok)) return null; }
    tokens.push(t);
  }
  return tokens.join(' ');
}

export function slugifyPhrase(phrase) {
  return foldAccents(phrase).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'custom_wake';
}

/** 'Hey Solomon' → 'Solomon'; 'OK Jarvis' → 'Jarvis'; a phrase that is ONLY a summon word stays as-is. */
export function bareWakeName(phrase) {
  const raw = String(phrase || '').trim().split(/\s+/).filter(Boolean);
  if (raw.length > 1 && SUMMON_PREFIXES.has(raw[0].toUpperCase().replace(/[^A-Z]/g, ''))) return raw.slice(1).join(' ');
  return raw.join(' ');
}

// THE CUSTOM WAKE WORD IS SOLOMON'S NAME, EVERYWHERE (operator, 2026-10-02: "the wake word is custom. and
// solomon should adopt its custom wake word everywhere"). The name the operator calls him by is the bare wake
// name. Every command matcher in the app and the server knows the address as "Solomon" ("Solomon, cancel",
// "hey Solomon stand down", "Solomon isn't hearing me"), so an utterance that OPENS with the custom name is
// matched as if it opened with "Solomon" — one rewrite at the edge instead of ~90 hand-edited patterns. Only
// the opening address is rewritten (that is where a wake word sits): "send it to Max" keeps its Max.

/** The name the operator calls Solomon by, lower case: "Hey Jarvis" → "jarvis"; nothing set → "solomon". */
export function addressName(phrase) {
  return bareWakeName(phrase).toLowerCase().replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim() || 'solomon';
}

/** An utterance opening with the custom name, as every matcher reads it: "Jarvis, cancel" → "Solomon, cancel". */
export function canonicalAddress(text, phrase) {
  const s = String(text ?? '');
  const name = addressName(phrase);
  if (name === 'solomon') return s;
  const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s,-]+');
  return s.replace(new RegExp(`^(\\s*(?:(?:hey|hi|ok|okay|yo)[\\s,]+)?)${pattern}\\b`, 'i'), '$1Solomon');
}

/** True when `tokens` begins with every token of `prefix` (token-wise, never character-wise). */
export function hasTokenPrefix(tokens, prefix) {
  const a = String(tokens || '').split(/\s+/).filter(Boolean);
  const b = String(prefix || '').split(/\s+/).filter(Boolean);
  if (b.length === 0 || b.length > a.length) return false;
  return b.every((tok, i) => a[i] === tok);
}

/**
 * Compile the keyword file for a wake phrase.
 * Returns { ok, reason?, lines:[{id, phrase, tokens, line}], omitted:[{id, phrase, reason}], text }.
 * ok:false only when the WAKE phrase itself cannot be tokenized.
 */
export function buildWakeKeywordLines(phrase, vocabs = {}) {
  // THE NAME IS THE WAKE WORD (operator, 2026-10-01: "if I say hey Solomon and Solomon is the wake word I still
  // said it"). The detector streams, so a keyword of the bare name fires inside "Hey Solomon", "OK Solomon" and
  // "Solomon, what's next" alike. The line keeps the phrase's id (hey_solomon) every consumer already knows.
  // The '<name> stop|go quiet|stand down' controls start with the same tokens and are omitted as prefix
  // collisions: saying the name while Solomon talks is the barge-in, and the "stop" after it ends the turn
  // (packaged-speech-orchestrator isInterruptOnlyUtterance); "stand down" stays a transcript command.
  const wakeTokens = tokenizeWakePhrase(bareWakeName(phrase), vocabs) || tokenizeWakePhrase(phrase, vocabs);
  if (!wakeTokens) return { ok: false, reason: 'wake_untokenizable', lines: [], omitted: [], text: '' };
  const slug = slugifyPhrase(phrase);
  const lines = [{ id: slug, phrase: String(phrase).trim(), tokens: wakeTokens, line: `${wakeTokens} @${slug}` }];
  const omitted = [];
  const bare = bareWakeName(phrase);
  for (const control of CONTROL_KEYWORDS) {
    const controlPhrase = `${bare} ${control.suffix}`;
    const tokens = tokenizeWakePhrase(controlPhrase, vocabs);
    if (!tokens) { omitted.push({ id: control.id, phrase: controlPhrase, reason: 'untokenizable' }); continue; }
    // The detector reports the FIRST keyword whose tokens complete. A control line
    // that begins with the whole wake line is always pre-empted by the wake.
    if (hasTokenPrefix(tokens, wakeTokens)) { omitted.push({ id: control.id, phrase: controlPhrase, reason: 'prefix_collision' }); continue; }
    lines.push({ id: control.id, phrase: controlPhrase, tokens, line: `${tokens} @${control.id}` });
  }
  return { ok: true, lines, omitted, text: lines.map((l) => l.line).join('\n') + '\n' };
}
