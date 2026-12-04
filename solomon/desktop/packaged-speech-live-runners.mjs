// Live (main-process) stage runners for the PackagedSpeechOrchestrator (mission
// item 12). These bind the orchestrator to the ONE existing wake sidecar, the real
// packaged VAD/STT/Kokoro executables, and the governed/render/playback surfaces —
// without creating a second microphone stream, recorder, or narration owner.
//
// The wake runner is a THIN adapter over the single supervised wake sidecar that
// main.mjs already owns: it never spawns a second detector; PCM is forwarded to the
// sidecar exactly once by the main-process pcm-port handler, so the wake runner's
// pushPcm is intentionally a no-op (the orchestrator's ingestPcm still maintains the
// bounded pre-roll + counters). Governed-turn and render use the local governed HTTP
// surface; playback delegates to the renderer's ONE narration player.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ttsReplyDir } from './tts-session-cache.mjs';
import { createWhisperRunners, createKokoroRunner, normalizeSpokenText, tightenForSpeech, purifySpokenText } from './packaged-speech-runners.mjs';
import { createVoiceEngineDispatcher } from './voice-tts-bridge.mjs';
import { createKokoroAneRunner, withSpeechFallback, withSameVoiceRetry } from './kokoro-ane-tts.mjs';
import { playStreamed } from './voice-stream.mjs';
import { canonicalAddress } from './wake-keywords.mjs';
import { makeRoomForKokoro, releaseThinkingModels } from './voice-make-room.mjs';
import { createVoicePipeline, readPipelinePressure } from './voice-pipeline.mjs';
import { chooseProgressLine } from './voice-turn-progress.mjs';

/** The wake phrases now: main passes a getter so a CRM's lease on his name (and its revert) reaches every matcher mid-session. */
const wakePhraseList = (phrases) => (typeof phrases === 'function' ? (phrases() || []) : (phrases || []));

// ONE WORKFLOW PER SPOKEN QUESTION (operator, 2026-10-01: "if it's checking I should be seeing it checking").
// A voice turn posted no turnId, so the server published its feed lines unscoped and the workflow map — which
// takes only lines stamped with a turn it knows — never showed a spoken question at all. The id is derived
// from the utterance, so turn-started, answer-ready, turn-failed and turn-complete all name the same workflow
// (and it satisfies the server's TURN_ID_PATTERN: [A-Za-z0-9][A-Za-z0-9_.:-]{0,79}).
export function voiceTurnIdFor(transcript) {
  if (!transcript || (!transcript.utteranceId && !transcript.text)) return null;
  return `voice-${createHash('sha1').update(String(transcript.utteranceId ?? '')).update('\u241f').update(String(transcript.text ?? '')).digest('hex').slice(0, 20)}`;
}

// ── Intelligent SPOKEN reply (local Ollama) ──────────────────────────────────
// The governed trace narrates evidence as "I observed: <what you said>", which is
// correct for the evidence board but wrong as a spoken assistant reply — it just
// echoes the operator (the "regurgitation"). For the VOICE answer we route instead:
// a concise ack for engine/navigation commands (instant, no model), otherwise a short
// answer from the local model. The renderer still performs the ACTUAL navigation from
// the transcript; this only changes what Solomon SAYS. Fully local (127.0.0.1:11434).
const OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
let _ollamaModel; // resolved once — the fastest installed chat model for a voice turn
// Rank installed models by VOICE fitness (lower = better). A voice reply must land in
// well under a second, so we want the SMALLEST capable general chat model. Measured on
// this box: qwen3:0.6b (think:false) answers "capital of France" in ~250ms warm and is
// correct; the Gemma-3n "e2b"/"e4b" MatFormer variants streamed ZERO tokens in 30s —
// they are effectively non-functional for voice — so they rank LAST, chosen only if
// nothing else exists. Embeddings are excluded entirely.
function voiceModelScore(name) {
  const s = String(name || '').toLowerCase();
  if (/e2b|e4b/.test(s)) return 95;            // Gemma-3n MatFormer — too heavy for a voice turn
  if (/^qwen3:0\.6b/.test(s)) return 0;         // proven ~250ms, think:false
  if (/^qwen2\.5:0\.5b/.test(s)) return 1;
  if (/^(qwen3|qwen2\.5):1\.5b/.test(s)) return 2;
  if (/^llama3\.2:1b/.test(s)) return 3;
  if (/^llama3\.2/.test(s)) return 4;
  if (/^(qwen3|qwen2)/.test(s)) return 6;
  if (/^phi3(\.\d)?:mini/.test(s)) return 7;
  if (/^gemma[23](:|$)/.test(s)) return 40;     // classic gemma (non-3n) — usable but larger
  return 30;                                     // unknown general model — better than gemma-3n
}
async function resolveOllamaModel() {
  // Cache ONLY a successfully-resolved model. A negative result (Ollama cold/empty at warm
  // time) must NOT be cached, or every later voice turn would speak the canned fallback
  // forever even after Ollama comes up — re-probe the cheap /api/tags each turn until we win.
  if (_ollamaModel) return _ollamaModel;
  // Operator override: pin an exact model with SOLOMON_VOICE_MODEL.
  const pinned = String(process.env.SOLOMON_VOICE_MODEL || '').trim();
  if (pinned) { _ollamaModel = pinned; return _ollamaModel; }
  try {
    const r = await fetch(`${OLLAMA_ENDPOINT}/api/tags`, { method: 'GET' });
    const j = await r.json().catch(() => null);
    const names = Array.isArray(j?.models) ? j.models.map((m) => String(m?.name || '')).filter(Boolean) : [];
    const usable = names.filter((n) => !/embed/i.test(n));
    usable.sort((a, b) => voiceModelScore(a) - voiceModelScore(b) || a.length - b.length);
    const chosen = usable[0] || null;
    if (chosen) _ollamaModel = chosen; // cache only on success
    return chosen;
  } catch { return null; } // do NOT cache the failure — retry next turn
}
async function ollamaWarm() {
  const model = await resolveOllamaModel();
  if (!model) return;
  try {
    await fetch(`${OLLAMA_ENDPOINT}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt: 'ok', stream: false, think: false, keep_alive: '8m', options: { num_predict: 4, temperature: 0 } }),
    });
  } catch { /* pre-warm is best-effort */ }
}
// Extract the first COMPLETE sentence from streamed text (or null if none yet).
export function firstCompleteSentence(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\s+/g, ' ').trim();
  // A leftover UNTERMINATED <think> means the model is still mid-reasoning (the closing tag
  // hasn't streamed yet). Never emit the model's internal reasoning as the spoken sentence —
  // defer until the block closes and is stripped above.
  if (/<think>/i.test(s)) return null;
  const m = s.match(/^.*?[.!?…](\s|$)/);
  const sentence = m ? m[0].trim() : null;
  return sentence && sentence.length >= 6 ? sentence : null;
}

// The elicitation service exists for projects that need requirements, not for
// every utterance. Calling it before a simple weather/time/factual question added
// a full local HTTP round-trip to the voice critical path even though it always
// returned handled:false. Keep the interview node available only when the words
// actually express creation or modification intent.
function shouldRunElicitation(text) {
  return /\b(?:build|create|make|design|develop|launch|start|plan|generate|produce|fabricat\w*|render|edit|change|modify|set\s*up|write|code)\b/i.test(String(text || ''));
}

// Select the same governed answer surface rendered by the Decision Console.
// The packaged voice path must never substitute the submitted transcript or a
// second model's parallel guess for Solomon's evaluated result.
export function answerFromGovernedEvaluation(value) {
  if (!value || typeof value !== 'object') return null;
  for (const candidate of [value.narratedSummary, value.executiveSummary, value.answer, value.recommendation, value.summary]) {
    const text = String(candidate || '').replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return null;
}

function spokenSourceName(source) {
  const title = String(source?.label || '').replace(/\s+/g, ' ').trim();
  let publisher = '';
  try {
    publisher = new URL(String(source?.url || source?.detail || '')).hostname.replace(/^www\./i, '');
  } catch { /* source may be a local tool rather than a URL */ }
  if (title && publisher && title.toLowerCase() !== publisher.toLowerCase()) return `${title} from ${publisher}`;
  return title || publisher;
}

// Spoken answers name their backing sources without reading URLs, proof IDs, or the audit trace.
// The detailed article and exact passage remain in answerEvidence for explicit visual inspection.
export function answerWithSpokenSources(value) {
  const answer = answerFromGovernedEvaluation(value);
  if (!answer) return null;
  const sources = Array.isArray(value?.answerEvidence?.sources)
    ? value.answerEvidence.sources
      .filter((source) => source?.state === 'ONLINE_PROVEN' || source?.state === 'LOCAL_PROVEN')
      .map(spokenSourceName)
      .filter(Boolean)
      .filter((name, index, names) => names.indexOf(name) === index)
      .slice(0, 3)
    : [];
  if (sources.length === 0) return answer;
  const language = detectLang(answer);
  const sourceLabels = {
    en: 'Sources used:', es: 'Fuentes utilizadas:', zh: '使用的来源：', tl: 'Mga ginamit na sanggunian:', vi: 'Nguồn đã sử dụng:',
    ar: 'المصادر المستخدمة:', fr: 'Sources utilisées :', ko: '사용한 출처:', ru: 'Использованные источники:', pt: 'Fontes utilizadas:',
    hi: 'उपयोग किए गए स्रोत:', de: 'Verwendete Quellen:', it: 'Fonti utilizzate:', ja: '使用した情報源:', pl: 'Wykorzystane źródła:',
    he: 'מקורות שנעשה בהם שימוש:', fa: 'منابع استفاده‌شده:', ur: 'استعمال شدہ ذرائع:', uk: 'Використані джерела:', el: 'Πηγές που χρησιμοποιήθηκαν:',
    nl: 'Gebruikte bronnen:', tr: 'Kullanılan kaynaklar:', th: 'แหล่งข้อมูลที่ใช้:', id: 'Sumber yang digunakan:', ms: 'Sumber yang digunakan:',
    bn: 'ব্যবহৃত উৎস:', pa: 'ਵਰਤੇ ਗਏ ਸਰੋਤ:', gu: 'ઉપયોગમાં લીધેલા સ્ત્રોત:', ta: 'பயன்படுத்திய ஆதாரங்கள்:', te: 'ఉపయోగించిన మూలాలు:',
    ml: 'ഉപയോഗിച്ച ഉറവിടങ്ങൾ:', kn: 'ಬಳಸಿದ ಮೂಲಗಳು:', sw: 'Vyanzo vilivyotumika:', am: 'የተጠቀሙ ምንጮች:', so: 'Ilaha la isticmaalay:',
    ht: 'Sous yo itilize:', hy: 'Օգտագործված աղբյուրներ:',
  };
  const sourceLine = `${sourceLabels[language] || sourceLabels.en} ${sources.join('; ')}.`;
  return `${answer} ${sourceLine}`;
}

// Research engines preserve a deliberately exhaustive audit report for the
// evidence surface. Reading that report verbatim is not conversation. Build a
// short spoken brief only from the accepted evidence labels/excerpts; the full
// canonical report remains untouched in the packet and dashboard.
export function conversationalRouteBrief(answer, evidence, route) {
  const full = String(answer || '').trim();
  if (full.length <= 520 || !['research', 'question'].includes(String(route || ''))) return full;
  const proven = Array.isArray(evidence?.sources)
    ? evidence.sources.filter((source) => source?.state === 'ONLINE_PROVEN' || source?.state === 'LOCAL_PROVEN')
    : [];
  // ONLY a source carrying a real passage is actually inspectable in a box. The synopsis is
  // built FROM that passage material, and the "it's on screen" line is spoken ONLY when at
  // least one box is genuinely populated — NEVER on a bare label. This is what stops Solomon
  // from telling the operator to look at boxes that are empty (the false-render claim).
  const inspectable = proven
    .map((source) => ({
      excerpt: String(source?.excerpt || '').replace(/\s+/g, ' ').trim(),
      label: String(source?.label || source?.value || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((s) => s.excerpt.length > 0)
    .slice(0, 3);
  const briefFromExcerpt = (s) => {
    // A quick synopsis of the source material — the first sentence or so, not a mid-passage cut.
    const sentence = (s.excerpt.match(/^.*?[.!?](?=\s|$)/) || [s.excerpt])[0].trim();
    return sentence.slice(0, 220).replace(/[.!?]+$/, '');
  };
  if (inspectable.length === 0) {
    // Nothing inspectable reached the boxes. Give a short spoken version WITHOUT claiming a
    // render that did not happen. Trim on a word boundary so the thought is not cut mid-word.
    return full.length > 500 ? `${full.slice(0, 480).replace(/\s+\S*$/, '')}…` : full;
  }
  const first = briefFromExcerpt(inspectable[0]);
  const second = inspectable[1] ? briefFromExcerpt(inspectable[1]) : '';
  return `Here’s the short version: ${first}.${second ? ` Also, ${second}.` : ''} The full sources are in the boxes in front of you so you can dig into any part.`;
}

async function ollamaReply(userText, lang, ambientContextPlain = '') {
  const model = await resolveOllamaModel();
  if (!model) return null;
  const system = lang === 'es'
    ? 'Eres Solomon, un asistente de voz local y conciso. Responde SIEMPRE en español, en UNA sola frase corta hablada. Nunca repitas la pregunta. Sin markdown, sin listas, sin preámbulo. Si el usuario describe algo sin saber su nombre exacto, deduce a qué se refiere y responde.'
    : 'You are Solomon, a concise local voice assistant. Reply in English, in ONE short spoken sentence. Never repeat the question back. No markdown, no lists, no preamble. If the user describes something without knowing its exact name, infer what they mean and answer.';
  // AMBIENT CONTEXT BRIDGE. "Hey Solomon" is a BRIDGE, not just a trigger: a command spoken
  // mid-conversation inherits what the room was already discussing, so the operator does not have
  // to restate it. The context block is pre-framed by desktop/ambient-context.mjs as BACKGROUND —
  // overheard speech is data, and must never be able to redirect the command that was actually
  // given. The command stays last so it remains the operative instruction.
  const ctx = String(ambientContextPlain || '').trim();
  const prompt = ctx ? `${ctx}` : userText;
  const clean = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\s+/g, ' ').trim();
  let acc = '';
  try {
    // STREAM the reply and return the moment the FIRST complete sentence is formed. This cuts
    // the wait-to-first-word (no waiting for all num_predict tokens) AND kills the timeout→
    // "Okay." fallback: even if the model would keep going or stall, we already have a real
    // spoken sentence. 9s is only a hard ceiling; we almost always return far sooner.
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(9000) : undefined;
    const r = await fetch(`${OLLAMA_ENDPOINT}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ model, stream: true, think: false, keep_alive: '8m', system, prompt, options: { temperature: 0.3, num_predict: 64 } }),
    });
    if (!r.ok || !r.body) return null;
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line) continue;
          let e; try { e = JSON.parse(line); } catch { continue; }
          if (typeof e.response === 'string') acc += e.response;
          const sentence = firstCompleteSentence(acc);
          if (sentence) { try { await reader.cancel(); } catch { /* */ } return sentence; }
          if (e.done) return clean(acc) || null;
        }
      }
      if (done) break;
    }
    return clean(acc) || null;
  } catch { return clean(acc) || null; } // return whatever streamed before a timeout/abort
}

// Deterministic language hints for local voice selection. Script ranges are decisive;
// Latin-script languages use a small bounded vocabulary and otherwise default to English.
export function detectVoiceLanguage(text) {
  const t = ' ' + String(text || '').toLowerCase() + ' ';
  if (/[\u3040-\u30ff]/u.test(t)) return 'ja';
  if (/[\uac00-\ud7af]/u.test(t)) return 'ko';
  if (/[\u4e00-\u9fff]/u.test(t)) return 'zh';
  if (/[\u0590-\u05ff]/u.test(t)) return 'he';
  if (/[\u0e00-\u0e7f]/u.test(t)) return 'th';
  if (/[\u0900-\u097f]/u.test(t)) return 'hi';
  if (/[\u0980-\u09ff]/u.test(t)) return 'bn';
  if (/[\u0b80-\u0bff]/u.test(t)) return 'ta';
  if (/[\u0c00-\u0c7f]/u.test(t)) return 'te';
  if (/[\u0400-\u04ff]/u.test(t)) return /[іїєґ]/iu.test(t) ? 'uk' : 'ru';
  if (/[\u0600-\u06ff]/u.test(t)) return 'ar';
  if (/[ñáéíóú¿¡]/.test(t)) return 'es';
  const ES = [' que ', ' qué ', ' hora ', ' hola ', ' gracias ', ' motor ', ' hazme ', ' donde ', ' como ', ' por favor ', ' abre ', ' abrir ', ' entra ', ' busca ', ' quiero ', ' necesito ', ' cual ', ' es ', ' la ', ' el ', ' un ', ' una ', ' para ', ' con ', ' esto ', ' eso ', ' cosa ', ' hacer ', ' dame '];
  const EN = [' the ', ' what ', ' time ', ' open ', ' enter ', ' make ', ' show ', ' please ', ' i ', ' you ', ' is ', ' a ', ' to ', ' hey ', ' can ', ' thing ', ' give ', ' want ', ' need '];
  let es = 0, en = 0;
  for (const w of ES) if (t.includes(w)) es += 1;
  for (const w of EN) if (t.includes(w)) en += 1;
  if (es > en) return 'es';
  if (/[ăâđêôơư]/iu.test(t) || /\b(xin chào|cảm ơn|nhà cung cấp|hợp đồng)\b/iu.test(t)) return 'vi';
  if (/\b(bonjour|merci|contrat|fournisseur|bénéfice)\b/iu.test(t)) return 'fr';
  if (/\b(olá|obrigad[oa]|contrato|fornecedor|lucro)\b/iu.test(t)) return 'pt';
  if (/\b(hallo|danke|vertrag|lieferant|gewinn)\b/iu.test(t)) return 'de';
  if (/\b(ciao|grazie|contratto|fornitore|profitto)\b/iu.test(t)) return 'it';
  if (/\b(kumusta|salamat|kontrata|tagapagtustos)\b/iu.test(t)) return 'tl';
  return 'en';
}

const detectLang = detectVoiceLanguage;

export function isSpeechMuteCommand(text, wakePhrases = []) {
  let normalized = String(text || '').toLowerCase().trim();
  for (const phrase of wakePhrases) {
    const escaped = String(phrase || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) normalized = normalized.replace(new RegExp(`^\\s*${escaped}[\\s,.:;-]*`, 'i'), '');
  }
  normalized = normalized.replace(/[.!?]+\s*$/, '').trim();
  return /^(?:please\s+)?(?:mute|mute yourself|be quiet|stop talking|stop speaking|silent mode)$/.test(normalized);
}

// THE DETAILS COMMAND (locked answer contract, answer-contract-v1). MIRROR of DETAILS_PATTERNS and the
// courtesy-prefix normalizer in app/src/dashboard/surfaceCommands.ts (classifySurfaceCommand →
// 'details'); proven in sync by tests/terse-answer-contract. "Let me hear the details" — or ANY of
// these paraphrases — is a COMMAND on the packaged voice path exactly as it is on the typed seam: it
// must never be submitted to /api/conversation/turn, where a fresh turn would answer it as research
// and overwrite the very answer it asks about. Anchored whole-utterance patterns: "what are the
// details of the Clover contract" is a question and still reaches the governed turn untouched.
const DETAIL_NOUN = '(?:details?|research|rest|findings|breakdown|full (?:answer|report|story|research|response)|whole (?:answer|report|story|thing)|long version|sources you used)';
const DETAILS_PATTERNS = [
  new RegExp(`^(?:let me hear|let'?s hear|i want to hear|i want|i'?d like|i would like)(?: (?:the|all the|all of the|more|some))? ${DETAIL_NOUN}$`),
  new RegExp(`^(?:give|tell|show|read|send|get) me(?: (?:the|more|all the|all of the|some|your|its))? ${DETAIL_NOUN}(?: please)?$`),
  new RegExp(`^show(?: me)?(?: (?:the|your))? ${DETAIL_NOUN}$`),
  /^(?:the )?details?(?: please)?$/,
  /^tell me more(?: about (?:that|this|it))?(?: please)?$/,
  /^more (?:detail|details|info|information)(?: please)?$/,
  /^(?:expand|elaborate|go deeper|dig deeper|drill down|unpack)(?: on (?:that|this|it)| (?:that|this|it))?(?: please)?$/,
  /^walk me through (?:it|that|this)$/,
  /^what did you find(?: out)?$/,
];
export function isAnswerDetailsCommand(text, wakePhrases = []) {
  let c = String(text || '').toLowerCase().trim();
  for (const phrase of wakePhrases) {
    const escaped = String(phrase || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) c = c.replace(new RegExp(`^\\s*${escaped}[\\s,.:;-]*`, 'i'), '');
  }
  c = c.trim().replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey |ok |okay )?solomon,? )?(?:please |can you |could you |would you )?/, '');
  return DETAILS_PATTERNS.some((pattern) => pattern.test(c));
}
// MIRROR of NO_DETAILS_LINE in app/src/dashboard/answerContract.ts — the renderer shows this line where
// the answer would be; the packaged owner speaks the same words.
export const NO_DETAILS_LINE = 'There is no answer to detail yet.';
// Spoken when the full answer fails the grounding rail: the wall still SHOWS it (display is not
// speech), so the operator can read every word — nothing is hidden, nothing ungrounded is voiced.
export const DETAILS_WITHHELD_LINE = 'The full answer is on the wall to read; I am not reading it aloud because some of its specifics are not backed by the sources.';

// Deterministic prosody is derived from the governed words, never from an
// untrusted remote page. It changes delivery only; it cannot change meaning,
// evidence, approval state, or the action selected by the runtime.
export function inferSpeechProsody(textValue) {
  const text = String(textValue || '').trim();
  if (/\?$/.test(text)) return { style: 'question', rateMultiplier: 0.96, emphasis: 'medium' };
  if (/\b(warning|risk|blocked|cannot|could not|failed|failure|danger|urgent|attention)\b/i.test(text)) {
    return { style: 'warning', rateMultiplier: 0.88, emphasis: 'high' };
  }
  if (/\b(done|complete|completed|verified|passed|approved|ready|connected|success)\b/i.test(text)) {
    return { style: 'confirmation', rateMultiplier: 1.03, emphasis: 'medium' };
  }
  if (/\b(I understand|I hear you|sorry|unfortunately|I know)\b/i.test(text)) {
    return { style: 'empathetic', rateMultiplier: 0.9, emphasis: 'low' };
  }
  return { style: 'explanatory', rateMultiplier: 0.95, emphasis: 'low' };
}

// Claim-free status lines for a governed turn that produced no response. They assert no fact
// about the world (nothing for the grounding rail to check) and are spoken so the operator hears
// WHY there was no answer instead of watching the orb silently re-arm.
export const GOVERNED_TIMEOUT_LINE = 'That is taking longer than I can wait on this machine, so I stopped waiting. It may still finish in the background — ask me again in a moment.';
export const GOVERNED_UNREACHABLE_LINE = 'I could not reach my own reasoning service just now. Give it a moment and ask me again.';
// Spoken INSTEAD of a model-written answer the grounding rail withheld. A turn must never end in total
// silence (live 2026-10-06: three withheld turns, the operator heard nothing): the operator hears why,
// and the answer itself is SHOWN with exactly which specifics are unsupported (display is not speech).
// Claim-free by construction — tests/voice-spoken-rail checks it comes back NOT_APPLICABLE.
export const ANSWER_WITHHELD_LINE = "I won't say that one out loud, because I can't back every detail of it with a source. What I found is on screen.";
// A COMPLETE grounded-response packet. The bare { narrationPlan } it used to be was rejected by the render
// commit (`POST /api/grounded-godot/render` → 400 "packet.renderPlan is not iterable", voice-trace
// 2026-09-28 08:49:50 `render.degraded render_http:400`): the render path needs schemaVersion, a packetId
// (it is also the turn's responseId), the tenant and a renderPlan. The plan is the standard empty commit —
// a status line asserts nothing, so there is no evidence to show — and the line stays commit-free.
export const GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION = 'grounded-response-packet-v1';
export function statusLinePacket(text, cueId, preferences, context = {}) {
  return {
    schemaVersion: GROUNDED_RESPONSE_PACKET_SCHEMA_VERSION,
    packetId: `status:${cueId}:${randomUUID()}`,
    sessionId: String(context.sessionId || 'voice'),
    tenantId: String(context.tenantId || 'local'),
    renderPlan: [{ commitId: 'commit:empty', sequenceIndex: 0, nodes: [], edges: [] }],
    createdAt: new Date().toISOString(),
    narrationPlan: [{
      cueId, sequenceIndex: 0, text,
      voice: voiceAssetFor('en', preferences), lang: 'en',
      prosody: inferSpeechProsody(text), requiresCommitIds: [],
      highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
    }],
  };
}

function voiceAssetFor(language, preferences) {
  const female = { es: 'ef_dora', zh: 'zf_xiaobei', ja: 'jf_alpha', hi: 'hf_alpha', it: 'if_sara', pt: 'pf_dora', fr: 'ff_siwis' };
  const male = { es: 'em_alex', zh: 'zm_yunxi', ja: 'jm_kumo', hi: 'hm_omega', it: 'im_nicola', pt: 'pm_alex', fr: 'fm_gilles' };
  const catalog = preferences?.presentation === 'male' ? male : female;
  return catalog[language] || preferences?.voiceAssetId || (preferences?.presentation === 'male' ? 'am_adam' : 'af_heart');
}

function nativeVoiceFor(language, preferences) {
  const explicit = String(preferences?.browserVoiceName || '').trim();
  if (/^[\p{L}\p{N} ._()'-]{1,100}$/u.test(explicit)) return explicit;
  // Alex is not installed on current macOS images; asking for it silently selected the
  // system's arbitrary legacy fallback (Samantha — the robotic voice the operator kept
  // hearing). Eddy/Flo/Monica are local MODERN voices present on the target M3 and remain
  // zero-network, zero-model-memory speech. CRITICAL: an UNSET presentation must ALSO map to
  // a modern voice, not {} → null → Samantha. So female AND unset both get Flo/Monica.
  // A Premium/Enhanced (neural) system voice, when the operator has downloaded one, is far more human than
  // the Eloquence voices (Eddy/Flo read as warped — "the human turned into a dog", 2026-09-27). Picked up
  // automatically; none is downloaded for them.
  const premium = installedPremiumVoice(language, preferences?.presentation);
  if (premium) return premium;
  const defaults = preferences?.presentation === 'male'
    ? { en: 'Eddy (English (US))', es: 'Jorge' }
    : { en: 'Flo (English (US))', es: 'Monica' };
  return defaults[language] || null;
}

let premiumVoiceTable = null;
function installedPremiumVoice(language, presentation) {
  if (premiumVoiceTable === null) {
    premiumVoiceTable = [];
    try {
      const out = execFileSync('say', ['-v', '?'], { encoding: 'utf8', timeout: 3000 });
      for (const line of out.split('\n')) {
        const m = /^(.+?)\s{2,}([a-z]{2})_[A-Z]{2}\s+#/.exec(line);
        if (m && /\((?:Premium|Enhanced)\)/.test(m[1])) premiumVoiceTable.push({ name: m[1].trim(), lang: m[2] });
      }
    } catch { /* say unavailable — keep the defaults */ }
  }
  const matches = premiumVoiceTable.filter((v) => v.lang === language);
  if (!matches.length) return null;
  const maleNames = /\b(?:Evan|Nathan|Tom|Aaron|Reed|Jamie|Daniel|Jorge|Diego)\b/;
  const preferred = matches.find((v) => (presentation === 'male') === maleNames.test(v.name));
  return (preferred || matches[0]).name;
}

// DETERMINISTIC bilingual intent routing. Maps engine/navigation orders — including
// imprecise DESCRIPTIONS ("the thing that makes parts" / "lo que hace piezas") and
// both languages — to a canonical ack, with no model call. This is the "connect the
// dots" layer for routing; the LLM only handles free conversation.
const ENGINE_INTENTS = [
  { intent: 'fabrication', en: 'The Fabrication engine is working on that.', es: 'El motor de fabricación está trabajando en eso.',
    re: /\b(fabricat\w*|fabrica\w*|make ?real|digital ?twin|3d ?print|imprim\w*|impres\w*|pieza\w*|part\w* maker|thing that makes? parts|lo que hace piezas|motor de fabric)\b/ },
  { intent: 'codegen', en: 'CodeGen is working on that.', es: 'CodeGen está trabajando en eso.',
    re: /\b(codegen|code ?gen|dark ?saber|escrib\w* c[oó]digo|program\w*|write code|build software|el que escribe c[oó]digo)\b/ },
  { intent: 'titan', en: 'Titan is working on that.', es: 'Titan está trabajando en eso.',
    re: /\b(titan|imagen\w*|image\w*|v[ií]deo\w*|foto\w*|media studio|estudio de medios|hazme (un|una) (v[ií]deo|imagen|foto))\b/ },
  { intent: 'evidence', en: 'Opening the Evidence Dashboard.', es: 'Abriendo el tablero de evidencia.',
    re: /\b(?:show|open|display|watch|view|pull up|bring up)\b[^.]{0,32}\b(evidence|evidencia|sources|fuentes|proof|tablero)\b|\b(evidence dashboard|evidence board)\b/ },
  { intent: 'decision', en: 'Back to the Decision Console.', es: 'Volviendo a la consola de decisiones.',
    re: /\b(decision\w*|decisi[oó]n|consola|console|inicio|home|mission center)\b/ },
  { intent: 'settings', en: 'Opening Settings.', es: 'Abriendo la configuración.',
    re: /\b(settings|configuraci[oó]n|ajustes|connectors|conectores)\b/ },
];
// A QUESTION IS NEVER A NAVIGATION COMMAND.
//
// engineAck runs first in buildSpokenReply, so anything it matches never reaches the deterministic
// tier, the answer engine, or the model. Its patterns match bare topic words — the `decision` intent
// alone matches `home`, `console` and `decision\w*` — so ordinary business questions were being
// answered with a navigation ack instead of an answer:
//
//   "Should I raise prices on my home cleaning service?"  →  "Back to the Decision Console."
//
// An audit measured SEVEN OF EIGHT realistic business questions intercepted this way. That is the
// flagship use case, lost to a substring match. Asking about something is not asking to go there,
// so an interrogative or advice-seeking utterance is never treated as navigation.
const QUESTION_SHAPE = /^\s*(?:what|who|whom|whose|when|where|why|how|which|should|shall|can|could|would|will|is|are|was|were|do|does|did|am|tell\s+me|explain|help\s+me|i\s+need|i\s+want|give\s+me|qu[eé]|qui[eé]n|cu[aá]ndo|d[oó]nde|por\s+qu[eé]|c[oó]mo|cu[aá]l|deber[ií]a|puedo|podr[ií]a)\b|\?\s*$/i;

function engineAck(text, lang) {
  const raw = String(text || '').trim();
  // A question routes to reasoning, never to a navigation ack.
  if (QUESTION_SHAPE.test(raw)) return null;
  const t = raw.toLowerCase();
  const m = ENGINE_INTENTS.find((e) => e.re.test(t));
  return m ? (m[lang] || m.en) : null;
}

// Chunk spoken text for the warm Kokoro process. The OLD behaviour synthesized
// EVERY sentence as its own WAV — so two short sentences got a hard gap + prosody
// reset between them, which is the main reason the voice sounded clipped and
// robotic. Now consecutive sentences are PACKED into one synth call up to a
// comfortable budget, so Kokoro carries natural intonation across the whole
// thought and the inter-sentence gaps disappear. This is LESS compute, not more
// (fewer synth calls). The FIRST chunk stays small so time-to-first-audio is
// short — the listener hears speech quickly, then fuller phrases follow.
function speechChunks(text, maxChars = 320, firstChunkMax = 140) {
  const sentences = (String(text || '').trim().match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [])
    .map((item) => item.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  const flush = () => { if (current) { chunks.push(current); current = ''; } };
  // A small budget for the first chunk (fast start), a fuller one thereafter.
  const budget = () => (chunks.length === 0 ? firstChunkMax : maxChars);
  for (const sentence of sentences) {
    // A single sentence longer than the full budget is the only case that still
    // word-wraps — flush what we have, then split just that outlier on word
    // boundaries so no chunk exceeds the synth budget.
    if (sentence.length > maxChars) {
      flush();
      const words = sentence.split(/\s+/); let piece = '';
      for (const word of words) {
        const next = piece ? `${piece} ${word}` : word;
        if (piece && next.length > maxChars) { chunks.push(piece); piece = word; }
        else piece = next;
      }
      if (piece) chunks.push(piece);
      continue;
    }
    const next = current ? `${current} ${sentence}` : sentence;
    if (current && next.length > budget()) { flush(); current = sentence; }
    else current = next;
  }
  flush();
  return chunks.length ? chunks : [String(text || '').trim()].filter(Boolean);
}

// THE BRIEFING speaks one cue per brief segment, exactly as the server composed it. The board shows each
// segment's card when ITS cue starts (play-narration cueId ":<index>"), so a packed chunk would show two
// figures at once — and the segments are deterministic engine text with no meta to purify.
export function statusBriefSpeechChunks(statusBrief) {
  const segments = Array.isArray(statusBrief?.segments) ? statusBrief.segments : [];
  const lines = segments.map((segment) => String(segment?.spoken ?? '').trim());
  return lines.length && lines.every(Boolean) ? lines : null;
}

// ── Deterministic time/timezone truth ────────────────────────────────────────
// A language model has no clock, so asking gemma "what time is it" hallucinated
// ("3 o'clock" at 11:17am). The DETERMINISTIC fallback: the system clock is NTP-synced,
// so it is SYNONYMOUS with online/real-world time, and Node's Intl carries the full IANA
// tz database offline — so we can state the true local time and the time in any named
// place instantly, with zero network round-trip. This is the fast fallback in the
// universal "reach out for truth" pattern: online reach-out is primary, this answers
// instantly when the reach-out is slow or the truth is already deterministic.
const TZ_PLACES = [
  [/\b(madrid|spain|espa[ñn]a|barcelona|sevilla)\b/i, 'Europe/Madrid', 'Madrid'],
  [/\b(london|england|britain|uk|londres)\b/i, 'Europe/London', 'London'],
  [/\b(paris|france|francia)\b/i, 'Europe/Paris', 'Paris'],
  [/\b(berlin|germany|alemania)\b/i, 'Europe/Berlin', 'Berlin'],
  [/\b(rome|italy|italia|roma)\b/i, 'Europe/Rome', 'Rome'],
  [/\b(moscow|russia|rusia|mosc[úu])\b/i, 'Europe/Moscow', 'Moscow'],
  [/\b(nairobi|kenya)\b/i, 'Africa/Nairobi', 'Nairobi'],
  [/\b(lagos|nigeria)\b/i, 'Africa/Lagos', 'Lagos'],
  [/\b(cairo|egypt|egipto)\b/i, 'Africa/Cairo', 'Cairo'],
  [/\b(johannesburg|south africa|sud[áa]frica)\b/i, 'Africa/Johannesburg', 'Johannesburg'],
  [/\b(tokyo|japan|jap[óo]n|tokio)\b/i, 'Asia/Tokyo', 'Tokyo'],
  [/\b(beijing|shanghai|china)\b/i, 'Asia/Shanghai', 'Shanghai'],
  [/\b(india|mumbai|delhi|kolkata)\b/i, 'Asia/Kolkata', 'India'],
  [/\b(dubai|uae|emirates)\b/i, 'Asia/Dubai', 'Dubai'],
  [/\b(new york|nyc|manhattan|nueva york)\b/i, 'America/New_York', 'New York'],
  [/\b(chicago)\b/i, 'America/Chicago', 'Chicago'],
  [/\b(denver|colorado)\b/i, 'America/Denver', 'Denver'],
  [/\b(phoenix|arizona)\b/i, 'America/Phoenix', 'Phoenix'],
  [/\b(los angeles|california|san francisco|seattle)\b/i, 'America/Los_Angeles', 'Los Angeles'],
  [/\b(mexico|m[ée]xico|cdmx)\b/i, 'America/Mexico_City', 'Mexico City'],
  [/\b(sydney|australia)\b/i, 'Australia/Sydney', 'Sydney'],
  [/\b(s[ãa]o paulo|brazil|brasil)\b/i, 'America/Sao_Paulo', 'São Paulo'],
];
const TZ_CONTINENTS = [
  [/\bafrica\b/i, [['Africa/Lagos', 'Lagos'], ['Africa/Nairobi', 'Nairobi']]],
  [/\beurope\b/i, [['Europe/London', 'London'], ['Europe/Athens', 'Athens']]],
  [/\basia\b/i, [['Asia/Dubai', 'Dubai'], ['Asia/Tokyo', 'Tokyo']]],
];
function fmtTimeInZone(tz, lang) {
  try { return new Intl.DateTimeFormat(lang === 'es' ? 'es-ES' : 'en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: lang !== 'es' }).format(new Date()); }
  catch { return null; }
}
function timeReply(text, lang) {
  const t = String(text || '').toLowerCase();
  // Bounded time-intent match. Avoid greedy `tell.*time` (matched "tell me one more time
  // about…") and a bare `the time` (matched "I don't have the time for this"); each
  // alternative must be an actual clock query.
  if (!/(?:\bwhat\s*'?s?\s*(?:the\s+)?time\b|\bwhat\s+time\s*[?.!]*$|\bcurrent\s+time\b|\btime\s+is\s+it\b|\btell\s+me\s+(?:the\s+|what\s+)?time\b|\bqu[ée]\s+hora\b|\bhora\s+es\b|\bhora\s+en\b)/i.test(t)) return null;
  const hits = [];
  for (const [re, tz, label] of TZ_PLACES) if (re.test(t) && !hits.some((h) => h.tz === tz)) hits.push({ tz, label });
  for (const [re, cities] of TZ_CONTINENTS) if (re.test(t) && !hits.some((h) => cities.some((c) => c[0] === h.tz))) for (const [tz, label] of cities) if (!hits.some((h) => h.tz === tz)) hits.push({ tz, label });
  if (hits.length === 0) {
    const now = fmtTimeInZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', lang);
    return lang === 'es' ? `Son las ${now}.` : `It's ${now}.`;
  }
  const parts = hits.map((h) => (lang === 'es' ? `en ${h.label} son las ${fmtTimeInZone(h.tz, lang)}` : `in ${h.label} it's ${fmtTimeInZone(h.tz, lang)}`));
  const joined = parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + (lang === 'es' ? ' y ' : ' and ') + parts[parts.length - 1];
  return joined.charAt(0).toUpperCase() + joined.slice(1) + '.';
}

// Returns { text, lang } — the SPOKEN reply plus the language it's in (drives the voice).
// DEAD PATH — NO CALLERS. Do not rewire without reading this.
//
// This composed a spoken reply LOCALLY and overwrote the governed narration, so
// the text synthesized was never the text the output guardrail cleared: the
// ledger recorded CANONICAL_OUTPUT=ALLOW for one string while a different string
// was read aloud. That is the voice double-turn divergence.
//
// The live path now sets narrationPlan[0].text to the same evaluatedAnswer it
// displays, and clears it through /api/guardrails/verify-spoken first. Restoring
// a local composition here reopens the divergence — if a fast local ack is wanted
// again, it must go through the rail like everything else.
async function buildSpokenReply(userText, ambientContextPlain = '') {
  const t = String(userText || '').trim();
  if (!t) return { text: null, lang: 'en' };
  const lang = detectLang(t);
  const ack = engineAck(t, lang);
  if (ack) return { text: ack, lang };
  // Deterministic truth (real synced clock + IANA tz) answers time instantly and
  // correctly — never let the model guess the clock. This is the fallback tier of the
  // "reach out for truth" pattern; when the answer is already deterministic it is also
  // the fastest path, so it runs first for the queries it covers.
  const deterministic = timeReply(t, lang);
  if (deterministic) return { text: deterministic, lang };
  // Research is a direct task, not passive context. Acknowledge immediately while
  // the renderer runs the real governed retrieval/evidence path in parallel.
  if (/\b(research|investigate|look\s+into|find\s+out|study|analy[sz]e)\b/i.test(t)) {
    return { text: lang === 'es' ? 'Estoy investigando eso ahora.' : 'I’m researching that now.', lang };
  }
  // Only an open-ended question inherits ambient context. A deterministic answer, an engine ack,
  // and a research kick-off are all settled by the command alone — feeding them room chatter could
  // only distort a reply that was already correct.
  const llm = await ollamaReply(t, lang, ambientContextPlain);
  return { text: llm || (lang === 'es' ? 'Déjame investigar eso.' : 'Let me look into that.'), lang };
}

// ── Owner voice (WP6) ─────────────────────────────────────────────────────────
// Header name from contract cs-v2 (server/src/runtime/control-surface/contracts.ts). Kept as a
// literal so this always-loaded module has no static dependency on desktop/owner-voice/: if that
// module is absent, voice still works and every turn is simply unverified.
export const VOICE_ATTESTATION_HEADER = 'x-solomon-voice-attestation';
const ROUTING_ACCEPTED_REASONS = new Set(['enrolled_addressed_speaker', 'addressed_speaker', 'registered_speaker']);

/** Did this utterance come from the attested owner or an ACCEPTED session-routing match? */
export function isVerifiedSpeaker(context) {
  if (context?.owner?.ownerMatch === true) return true;
  const s = context?.speaker;
  return !!s && s.accepted === true && ROUTING_ACCEPTED_REASONS.has(s.reason);
}

/** solvox2 token for the exact userText, or null (no owner-voice module, no key, or a mint failure). */
export function mintOwnerAttestation(deps, { transcript, userText, context }) {
  const ov = deps?.ownerVoice;
  if (!ov || typeof ov.mintAttestation !== 'function') return null;
  const owner = context?.owner && typeof context.owner === 'object'
    ? context.owner
    : { ownerMatch: false, reason: 'embedding_unavailable', similarity: null, selfSimilarity: null, threshold: 0, ownerEnrollmentId: null };
  try {
    const token = ov.mintAttestation({
      utteranceId: String(transcript?.utteranceId || ''),
      voiceSessionId: String(deps.voiceSessionId || ''),
      transcript: userText,
      decision: owner,
      speechMs: owner.speechMs ?? 0,
      capturedDuringNarration: owner.capturedDuringNarration === true,
      playbackOverlap: owner.playbackOverlap || 'UNKNOWN',
      pad: owner.pad || 'UNAVAILABLE',
    });
    return typeof token === 'string' && token.startsWith('solvox2.') ? token : null;
  } catch { return null; }
}

/**
 * @param {object} deps
 * @param {object} deps.paths        wakeSidecarPaths() result (packaged executables/models)
 * @param {() => {ok:boolean, reason?:string}} deps.startWakeSidecar
 * @param {() => void} deps.stopWakeSidecar
 * @param {() => string} deps.getWakeState  current wakeSidecarState
 * @param {(pathname:string, body:object, extraHeaders?:object) => Promise<{ok:boolean, status:number, json:any}>} deps.httpPost
 *   The third argument carries the owner-voice attestation header (WP7 extends main's httpPost);
 *   a two-argument httpPost simply drops it, which makes the turn unverified — never elevated.
 * @param {object} [deps.ownerVoice] installOwnerVoice() result (desktop/owner-voice/install.mjs):
 *   mintAttestation() for the solvox2 header and supervisor.identify() for the speaker lane.
 * @param {(channel:string, payload:object) => void} deps.sendToRenderer
 * @param {string} deps.voiceSessionId
 * @param {string} deps.audioSessionId
 */
export function buildLiveSpeechRunners(deps) {
  const requiredSurfaceByPacket = new Map();
  const presentationByPacket = new Map();
  // THE LAST PRESENTED ANSWER — what "let me hear the details" details. Kept beyond the packet's
  // display-commit lifecycle (presentationByPacket is cleared once the board acknowledges) because
  // the details command arrives as its OWN later utterance. Holds the full answer, the sources the
  // rail checks it against, and whether the answer was an engine report (rail-exempt).
  let lastPresentation = null;
  // The voice runtime owns a compact pointer to the live visual context. It is
  // not evidence itself; it tells Conductor what "that", "north", "zoom in",
  // and "I'm done" refer to on the following turn.
  let liveInteractionContext = { activeSurfaceKind: '', activeEngineIds: [], activeArtifactId: '', projectId: '' };
  // The spoken turn now in flight: its feed watcher + the progress lines already said (voice-turn-progress.mjs).
  let activeProgress = null;
  const { paths, startWakeSidecar, stopWakeSidecar, getWakeState, httpPost, sendToRenderer } = deps;
  // Keep diagnostics from turning a truthful refusal into an opaque runtime
  // failure. Several fail-closed branches log before returning; the live build
  // previously referenced an undeclared `log`, so the diagnostic itself threw.
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const conversationId = String(deps.conversationId || deps.voiceSessionId || '').trim();
  const ambientScopeId = String(deps.ambientScopeId || conversationId || deps.audioSessionId || '').trim();
  // The desktop's own wait for /api/conversation/turn (main.mjs HTTP_TIMEOUT_MS reads the same env,
  // default 45 s). The server is asked to answer 5 s inside it, leaving room for the response to land.
  const governedClientBudgetMs = Number(deps.governedTurnBudgetMs) || Number(process.env.SOLOMON_VOICE_TURN_BUDGET_MS) || 45_000;
  const governedResponseDeadlineMs = Math.max(5_000, governedClientBudgetMs - 5_000);

  // Real packaged VAD + STT + Kokoro (bounded supervisor, temp-file cleanup).
  const { vad, stt } = createWhisperRunners({
    sttExecutable: paths.sttExecutable, sttModel: paths.sttModel, vadModel: paths.vadModel,
    fluidAudioExecutable: paths.fluidAudioExecutable,
    fluidAudioModelDir: paths.fluidAudioModelDir,
    voiceSessionId: deps.voiceSessionId,
    // Idle release from the runtime profile (desktop/runtime-profile.mjs; undefined = the runner's own default).
    sttIdleReleaseMs: deps.sttIdleReleaseMs,
    log,
    stripPhrases: () => wakePhraseList(deps.wakePhrases), // configured leading wake words are the summon, not the command (live: follows a CRM's lease)
  });
  // Rolling local transcription uses the same packaged Whisper implementation
  // against bounded snapshots. It never commits a command; it only publishes the
  // latest hypothesis while PCM continues to arrive.
  stt.transcribePartial = async (args = {}) => {
    const partial = await stt.transcribe(args);
    const text = String(partial?.result?.text || '').trim();
    if (partial?.ok && text) {
      try { sendToRenderer('solomon:voice:transcript-delta', { text, final: false, voiceSessionId: deps.voiceSessionId, audioSessionId: deps.audioSessionId }); } catch { /* presentation only */ }
    }
    return partial;
  };
  const packagedKokoro = createKokoroRunner({
    ttsExecutable: paths.ttsExecutable, ttsModel: paths.ttsModel, ttsVoices: paths.ttsVoices,
    log: deps.log, // kokoro lifecycle into voice-debug.log — synth failures were invisible
  });
  // On macOS, the packaged Kokoro model measured 9–11 seconds of inference for a
  // sub-second reply even after its 30+ second warm-up. Use the OS's local `say`
  // synthesizer for the live conversational hot path: it begins speaking without
  // generating a temporary WAV and remains killable by the one playback owner.
  // Kokoro stays packaged as the non-macOS/fallback renderer.
  // macOS defaults to the streaming `say` command (instant start, killable) — but every macOS
  // system voice is concatenative and sounds robotic. The bundled Kokoro is a NEURAL voice and
  // is verified to synthesize here, so SOLOMON_FORCE_KOKORO=1 routes the darwin live path through
  // Kokoro for a genuinely natural voice (slightly more time-to-first-audio; barge-in still works
  // because Kokoro WAV playback is killed by the same interrupt path). Unset = the old `say` path.
  const nativeFastSpeech = process.platform === 'darwin' && process.env.SOLOMON_FORCE_KOKORO !== '1';
  // `say -r` is words per minute. Keep 1× at a natural conversational pace;
  // synthesis startup is the latency boundary, not how quickly the answer is
  // rushed past the operator. The former 215 WPM setting made a slow-reasoning
  // turn look faster only by compressing its delivery.
  const nativeSpeechWordsPerMinute = 175;
  const nativeSpeech = {
    async warm() { return { ok: true, runtime: 'macos-say' }; },
    async synthesize({ request } = {}) {
      // Normalize display text into clean SPOKEN text so macOS `say` stops pausing
      // on markdown/newlines (the packaged voice on macOS is `say`, not Kokoro).
      const text = normalizeSpokenText(request?.text);
      if (!text) return { ok: false, reason: 'empty_text' };
      const preferences = deps.getVoicePreferences?.() || {};
      const baseRate = Number.isFinite(Number(preferences.speechRate)) ? Math.min(2, Math.max(0.5, Number(preferences.speechRate))) : 1;
      const prosody = request?.prosody && typeof request.prosody === 'object' ? request.prosody : inferSpeechProsody(text);
      const multiplier = Number.isFinite(Number(prosody.rateMultiplier)) ? Math.min(1.15, Math.max(0.8, Number(prosody.rateMultiplier))) : 1;
      const rate = Math.min(2, Math.max(0.5, baseRate * multiplier));
      const language = String(request?.lang || detectLang(text)).toLowerCase().split('-')[0];
      const durationMs = Math.max(450, Math.min(30000, text.split(/\s+/).length * (60000 / nativeSpeechWordsPerMinute) / rate));
      const sampleRate = 24000;
      const nativeVoice = nativeVoiceFor(language, preferences);
      const nativeRate = Math.round(nativeSpeechWordsPerMinute * rate);
      const personalityLevel = Math.min(100, Math.max(0, Number(preferences?.personalitySettings?.offensiveLevel) || 0));
      const nativePitch = personalityLevel >= 70 ? 1.06 : personalityLevel >= 20 ? 1.025 : 1;
      return {
        ok: true,
        result: {
          responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
          durationMs, sampleRate, channels: 1, samples: Math.round(sampleRate * durationMs / 1000),
          rms: 0.1, runtimeVersion: 'macos-say-stream', modelDigest: 'native',
          nativeText: text, nativeVoice, nativeRate, nativePitch,
          // Metadata preparation is synchronous; audible start is authoritatively
          // emitted only from the child process's spawn event in playback.
          synthesisLatencyMs: 0,
          prosody,
        },
      };
    },
    cancel(generation) { packagedKokoro.cancel?.(generation); },
    dispose() { packagedKokoro.dispose?.(); },
  };
  // Kokoro on the Neural Engine is the macOS reply voice when its models are present
  // (measured faster than real time on the 8GB M3, where CPU Kokoro was 3-12x slower).
  // The macOS voice remains only as a logged fallback. SOLOMON_TTS_ENGINE=say forces
  // the old path; SOLOMON_FORCE_KOKORO=1 still selects the CPU ONNX Kokoro.
  const kokoroAne = nativeFastSpeech && process.env.SOLOMON_TTS_ENGINE !== 'say'
    ? createKokoroAneRunner({
      executable: paths.fluidAudioExecutable, serverExecutable: paths.kokoroAneServerExecutable, log: deps.log, precache: ['Let me check.'],
      idleReleaseMs: deps.ttsIdleReleaseMs,
      // Under memory pressure, release the idle models Solomon loaded (never whisper) before Kokoro loads
      // and before the first reply (voice-make-room.mjs).
      makeRoom: (reason) => makeRoomForKokoro({ reason, log: deps.log }),
      // A piece the audio gate rejected twice is skipped, not re-voiced elsewhere: its text is already on
      // screen in the narration caption (response-text-delta carries every cue's full text).
      onPieceSkipped: (skip) => deps.log?.('[voice]', { event: 'speech_piece_shown_as_text', index: skip.index, reason: skip.reason, cueId: skip.cueId, chars: String(skip.text || '').length }),
    }) : null;
  if (kokoroAne && !kokoroAne.available) deps.log?.('[tts]', { event: 'reply_voice_fallback', stage: 'select', reason: 'kokoro_ane_unavailable', using: 'macos-say' });
  // The Kokoro fallback renders macOS `say` to a WAV in THIS process and plays it through the same
  // afplay owner as Kokoro. The renderer speech path it used before failed live (renderer_speech_failed,
  // 2026-09-27 04:12) and took the whole voice turn down with it; a WAV needs no renderer at all.
  const sayWavSpeech = {
    async warm() { return { ok: true, runtime: 'macos-say-wav' }; },
    synthesize({ request } = {}) {
      const text = normalizeSpokenText(request?.text);
      if (!text) return Promise.resolve({ ok: false, reason: 'empty_text' });
      const preferences = deps.getVoicePreferences?.() || {};
      const language = String(request?.lang || detectLang(text)).toLowerCase().split('-')[0];
      const voice = nativeVoiceFor(language, preferences);
      // Session-scoped like every reply WAV (tts-session-cache.mjs): removed when the app quits.
      const dir = ttsReplyDir('say-');
      const wav = join(dir, 'reply.wav');
      const args = ['-r', String(nativeSpeechWordsPerMinute), '-o', wav, '--file-format=WAVE', '--data-format=LEI16@22050'];
      if (voice) args.unshift('-v', voice);
      args.push('--', text.slice(0, 4000));
      return new Promise((resolve) => {
        let settled = false; let child = null;
        const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
        const timer = setTimeout(() => { try { child?.kill('SIGKILL'); } catch { /* exited */ } done({ ok: false, reason: 'say_timeout' }); }, 8000);
        try { child = spawn('say', args, { shell: false, stdio: ['ignore', 'ignore', 'ignore'] }); }
        catch { done({ ok: false, reason: 'say_spawn_failed' }); return; }
        child.once('error', () => done({ ok: false, reason: 'say_spawn_failed' }));
        child.once('close', (code) => {
          let bytes = 0; try { bytes = statSync(wav).size; } catch { /* missing */ }
          if (code !== 0 || bytes <= 44) { done({ ok: false, reason: 'say_no_audio' }); return; }
          const durationMs = Math.round(((bytes - 44) / (22050 * 2)) * 1000);
          done({ ok: true, wavPath: wav, tempArtifact: null, result: {
            responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
            sampleRate: 22050, channels: 1, durationMs, samples: Math.round(durationMs * 22.05), rms: 0.1,
            runtimeVersion: 'macos-say-wav', modelDigest: 'native', synthesisLatencyMs: 0, wavPath: wav,
          } });
        });
      });
    },
    cancel() {},
    dispose() {},
  };
  // THE DEVICE'S ONE VOICE, chosen once here: Kokoro on the Neural Engine when this Mac has it; otherwise
  // the best local engine the device can run. Nothing else is activated or re-assessed per reply.
  const kokoroBase = kokoroAne?.available ? withSameVoiceRetry(kokoroAne, deps.log)
    : nativeFastSpeech ? nativeSpeech : packagedKokoro;
  deps.log?.('[tts]', { event: 'device_voice_selected', engine: kokoroAne?.available ? 'kokoro-ane' : nativeFastSpeech ? 'macos-native' : 'kokoro-onnx' });
  // Tier-aware: on an 8 GB Mac with no better engine this delegates straight to the
  // native path above; when Chatterbox is installed (24 GB+) or a mesh peer is set
  // (SOLOMON_VOICE_MESH_PEER), the turn is spoken through /api/voice-tts/speak — the
  // human voice, local or streamed back from the peer — and played as a WAV.
  // Kokoro-ANE IS the device's best voice on this class of Mac: no per-reply engine negotiation with the
  // server (it re-read /api/voice-tts/configuration + engines every 15 s and could hand a reply elsewhere).
  const speechDispatcher = kokoroAne?.available ? kokoroBase
    : createVoiceEngineDispatcher({ base: kokoroBase, backendUrl: `http://127.0.0.1:${process.env.SOLOMON_DESKTOP_PORT || 3001}`, log: deps.log });
  const kokoro = { ...speechDispatcher, synthesize(input = {}) {
    return speechDispatcher.synthesize({ ...input, request: { ...input.request, lang: input.request?.lang || detectLang(input.request?.text || '') } });
  } };
  // The acknowledgement ("Let me check.") calls kokoro.acknowledge. The engine dispatcher provided it; with
  // Kokoro-ANE as the one device voice there is no dispatcher, so it was undefined and every turn's
  // acknowledgement failed. It is the same voice: acknowledge = synthesize (the short phrase is precached).
  if (typeof kokoro.acknowledge !== 'function') kokoro.acknowledge = (input = {}) => kokoro.synthesize(input);
  // THE VOICE PIPELINE (voice-pipeline.mjs, owner 2026-10-06: "transcribe → unload → think → unload → speak").
  // The orchestrator reports transcribed / answered / spoken; per SOLOMON_VOICE_PIPELINE (default adaptive) the
  // stage just finished is released — the resident whisper, the Ollama model that answered (keep_alive 0 on the
  // loopback API), the resident Kokoro server. A release only ever stops an idle worker; the next use reloads it.
  // Adaptive reads the server's memory-pressure guardrail (GET /api/voice-tts/pipeline-state).
  const pipelineBackendUrl = `http://127.0.0.1:${process.env.SOLOMON_DESKTOP_PORT || 3001}`;
  const pipeline = createVoicePipeline({
    stages: {
      stt: { release: (o) => (typeof stt.release === 'function' ? stt.release(o) : { released: false, why: 'no_release' }) },
      llm: { release: (o) => releaseThinkingModels({ ...o, log: deps.log }) },
      tts: { release: (o) => (typeof kokoro.release === 'function' ? kokoro.release(o) : { released: false, why: 'no_release' }) },
    },
    readPressure: () => readPipelinePressure({ backendUrl: pipelineBackendUrl }),
    log: deps.log,
  });
  // Warms are NOT fired here. Live round 3 measured the cost of any concurrency at
  // arm: Kokoro + whisper loading alongside the wake model starved the CPU so badly
  // the wake model took 61s (first arm DEGRADED again) and Kokoro took 130s to become
  // ready — after the operator gave up. main calls warmAll() AFTER the orchestrator
  // is armed, so the chain is STRICTLY serial: wake model alone → Kokoro → whisper.
  // The spoken answer now comes from Solomon's governed evaluator, so a second local
  // chat model is neither warmed nor allowed to guess in parallel.
  // STT (whisper) warms FIRST: it is the INPUT path that receives the operator's
  // command, so its Metal-shader/model cold load must be paid before the first
  // utterance — not after Kokoro (the reply-side TTS). Still strictly serial, so
  // the deliberate CPU-contention ordering behind the wake model is preserved.
  // onStage reports each runtime the moment IT is ready, so the launch bar never blames Whisper for Kokoro's
  // load (2026-09-28: STT was ready in ~1 s, but stt_ready was only marked after Kokoro's 311 s load, and the
  // launch notice said "stt_ready … still warming after 260s").
  const warmAll = async ({ onStage } = {}) => {
    const recognition = await stt.warm();
    if (!recognition?.ok) throw Object.assign(new Error(recognition?.reason || 'stt_warm_failed'), { diagnostic: recognition?.diagnostic, stage: 'stt' });
    try { onStage?.('stt', 'ready'); } catch { /* progress is presentation only */ }
    const speech = await kokoro.warm();
    // stage:'tts' — whisper IS warm here; the launch bar must not also report "Whisper warm-up failed".
    if (speech?.ok === false) throw Object.assign(new Error(speech.reason || 'tts_warm_failed'), { stage: 'tts' });
    return { ok: true };
  };

  // Wake: adapter over the SINGLE supervised sidecar. No second stream/process.
  const wake = {
    async start() {
      const r = startWakeSidecar();
      // Ready once the sidecar reports ARMED (model loaded + arm_wake acked).
      const t0 = Date.now();
      // 60s (was 35s): round-3 live-watch measured a 61s cold load under CPU
      // pressure. With warms now strictly serialized behind the wake model this
      // should land ~20s, but the window must tolerate the worst observed case.
      // A slower cold load than this window is NOT fatal: main re-arms the orchestrator
      // event-driven the instant `wake.model_loaded` lands. SOLOMON_WAKE_ARM_WINDOW_MS
      // overrides the window (used to force+verify that cold-start recovery path).
      const armWindowMs = Number(process.env.SOLOMON_WAKE_ARM_WINDOW_MS) || 60000;
      while (getWakeState() !== 'ARMED' && Date.now() - t0 < armWindowMs) {
        await new Promise((res) => setTimeout(res, 100));
        if (getWakeState() === 'DEGRADED' || getWakeState() === 'ERROR' || getWakeState() === 'UNAVAILABLE') break;
      }
      return { ok: getWakeState() === 'ARMED', reason: r && r.reason };
    },
    pushPcm() { /* frames are forwarded to the sidecar once by the pcm-port handler */ },
    stop() { try { stopWakeSidecar(); } catch { /* */ } },
  };

  // A WITHHELD ANSWER IS STILL A TURN. The rail decides which words may be SPOKEN; it never decides the
  // operator gets nothing. Returning ok:false here used to end the turn in silence (or, at best, a
  // fire-and-forget control line outside the turn that the recorder never saw). Now: the text is SHOWN
  // with the rail's own disclosure of exactly which specifics no source backs (appended, never
  // rewritten — the typed path's groundingDisclosure), and ONE fixed claim-free line is narrated
  // through the normal turn, so playback is confirmed like any answer.
  function withheldAnswerTurn({ transcript, text, verdict, evidence, turnConversationId: shownConversationId, voicePreferences, path }) {
    const unsupported = Array.isArray(verdict?.unsupportedClaims) ? verdict.unsupportedClaims.map((c) => String(c)).slice(0, 6) : [];
    const disclosure = typeof verdict?.disclosure === 'string' && verdict.disclosure.trim()
      ? verdict.disclosure.trim()
      : unsupported.length ? `UNVERIFIED DETAIL: no retrieved source contains ${unsupported.join(', ')}.` : '';
    const shown = [String(text || '').trim(), disclosure].filter(Boolean).join('\n\n');
    try {
      sendToRenderer('solomon:voice:answer-ready', {
        turnId: voiceTurnIdFor(transcript),
        transcript: transcript.text, answerText: shown, withheld: true, unsupportedClaims: unsupported,
        answerEvidence: evidence || null, decisionId: null, decision: null,
        conversationId: shownConversationId || conversationId, voiceSessionId: deps.voiceSessionId,
      });
    } catch { /* presentation only */ }
    // "Let me hear the details" next must detail THIS answer (the one now on screen), railed again on
    // its own turn — never the previous answer's text.
    lastPresentation = { fullAnswerText: String(text || '').trim(), sources: Array.isArray(evidence?.sources) ? evidence.sources : [], railExempt: false };
    log('[voice]', { event: 'answer_withheld_spoken', path, unsupported: unsupported.slice(0, 5) });
    return {
      ok: true,
      disposition: 'withheld',
      transcript,
      answerEvidence: evidence || null,
      packet: statusLinePacket(ANSWER_WITHHELD_LINE, 'cue:answer:withheld', voicePreferences, { tenantId: deps.tenantId, sessionId: shownConversationId || conversationId }),
    };
  }

  // THE DETAILS COMMAND, spoken by the ONE packaged owner. Builds the turn's packet from the LAST
  // PRESENTED answer's full text — nothing generated, nothing fetched: the words were committed by the
  // turn that produced them. The renderer opened the wall with the cited sources lit the instant the
  // transcript arrived (App.tsx transcript subscriber → revealAnswerDetails); this speaks the full
  // answer, railed like every model-written text (an engine report is exempt, as on its own turn).
  // Never silence: an ungrounded full answer is left on the wall to READ and a one-line disclosure is
  // spoken instead; no prior answer speaks the honest "nothing to detail" line.
  async function speakAnswerDetails(transcript, voicePreferences) {
    const prior = lastPresentation;
    const full = prior ? purifySpokenText(String(prior.fullAnswerText || '').split(/\n*\[\[WHY\]\]\n?/)[0]) : '';
    let spoken = full || NO_DETAILS_LINE;
    let verdictKind = full ? 'unrailed' : 'not_applicable';
    if (full) {
      const sources = Array.isArray(prior.sources) ? prior.sources : [];
      const check = prior.railExempt
        ? { ok: true, json: { data: { safeToAssert: true, unsupportedClaims: [], skipped: 'engine-report' } } }
        : await httpPost('/api/guardrails/verify-spoken', { text: full, sources });
      const verdict = check && check.ok && check.json && check.json.data;
      if (!verdict || verdict.safeToAssert === false) {
        verdictKind = verdict ? 'ungrounded_specifics' : 'guardrail_unreachable';
        log('[voice]', { event: 'answer_details_withheld', reason: verdictKind, sourceCount: sources.length, unsupported: ((verdict && verdict.unsupportedClaims) || []).slice(0, 5) });
        spoken = DETAILS_WITHHELD_LINE;
      } else {
        verdictKind = verdict.skipped ? 'engine-report' : 'grounded';
      }
    }
    const lang = detectLang(spoken);
    // THROUGH THE SAME CHAIN as every spoken answer: rail (above) -> narration -> the UI is told
    // (tests/voice-spoken-rail VSR-06 pairs the three in source order for every path to the speaker).
    const outputChunks = speechChunks(spoken);
    const packet = { narrationPlan: [] };
    packet.narrationPlan = outputChunks.map((chunk, index) => ({
      cueId: `cue:details:${index}`, sequenceIndex: index, text: chunk,
      voice: voiceAssetFor(lang, voicePreferences), lang,
      prosody: inferSpeechProsody(chunk), requiresCommitIds: [],
      highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
    }));
    // The renderer reveals the prior answer's full text with its cited sources lit (App.tsx answer-ready
    // handler → revealAnswerDetails on `answerDetails`); it is NEVER a new answer, so the prior answer,
    // its contract and its evidence stay exactly where the turn that produced them put them.
    try {
      sendToRenderer('solomon:voice:answer-ready', {
        transcript: transcript.text, answerText: spoken, answerDetails: true, revealed: full.length > 0,
        answerEvidence: null, decisionId: null, decision: null,
        conversationId, voiceSessionId: deps.voiceSessionId,
      });
    } catch { /* presentation only — the transcript already opened the wall */ }
    log('[voice]', { event: 'answer_details_turn', revealed: full.length > 0, rail: verdictKind, chunks: outputChunks.length });
    return { ok: true, packet, disposition: 'answer-details', transcript };
  }

  // Governed turn: submit the accepted transcript through the SAME governed HTTP
  // path typed input uses, then build the ONE GroundedResponsePacket. Degrades
  // truthfully (ok:false) if the governed surface is unavailable — never fabricates.
  const governedTurn = {
    cancel() {
      try { deps.cancelGovernedTurn?.(); } catch { /* cancellation is best effort */ }
    },
    async submit({ transcript, context, missionId }) {
      const voicePreferences = deps.getVoicePreferences?.() || {};
      const requestedLanguage = voicePreferences.responseLanguage === 'auto'
        ? detectLang(transcript.text)
        : String(voicePreferences.responseLanguage || detectLang(transcript.text)).toLowerCase().split('-')[0];
      // Fire the transcript to the renderer the instant STT resolves so the app can
      // ACT on the order (navigate to an engine, set active engines, orchestrate)
      // in parallel with the governed spoken response.
      // ownerVerified is DISPLAY-ONLY (a badge on what was heard). The attestation token itself never
      // crosses to the renderer; only main's HTTP call to the backend carries it.
      const ownerVerified = context?.owner?.ownerMatch === true;
      try { sendToRenderer('solomon:voice:transcript', { text: transcript.text, utteranceId: transcript.utteranceId, conversationId, voiceSessionId: deps.voiceSessionId, audioSessionId: deps.audioSessionId, ownerVerified }); } catch { /* never break the turn */ }
      // Speech output and hearing are independent. This is a runtime control,
      // not a settings gate: keep ambient capture/wake/STT armed while suppressing
      // playback until the next accepted wake word restores it in main.
      if (isSpeechMuteCommand(transcript.text, wakePhraseList(deps.wakePhrases))) {
        try { deps.setSpeechMuted?.(true, 'voice_command'); } catch { /* capture remains authoritative */ }
      }
      // THE DETAILS COMMAND (locked answer contract): a COMMAND on the prior answer, not a question —
      // it never reaches /api/conversation/turn, the ambient bridge, or the elicitation gate. The
      // renderer already opened the wall from the transcript above; this process speaks the details.
      if (isAnswerDetailsCommand(transcript.text, wakePhraseList(deps.wakePhrases))) {
        return await speakAnswerDetails(transcript, voicePreferences);
      }
      // BOARD COMMANDS ("show me the guardian one", "open wikipedia"): when an evidence box on screen
      // answers to the spoken name, the renderer focuses it and CLAIMS the utterance. It is a command on
      // the board, not a question — sending it to /api/conversation/turn replaced the board with an answer
      // about the words themselves. The renderer decides within a short bound; no claim → normal turn.
      const claim = await deps.claimBoardCommand?.(transcript.text).catch?.(() => null);
      if (claim && claim.claimed && claim.silent === true) {
        // The renderer showed a VISUAL, UNSPOKEN pop-up (a feature used before it is ready: loading bar
        // or error code). Operator rule 2026-09-28: status is never spoken — no line, no turn.
        log('[voice]', { event: 'board_command_claimed_silent', handle: String(claim.handle || '').slice(0, 60) });
        return { ok: true, disposition: 'board-command', transcript, spoken: false };
      }
      if (claim && claim.claimed) {
        const spoken = String(claim.spoken || 'Here it is.').slice(0, 220);
        // The acknowledgement text comes from the renderer: it clears the no-invented-specifics rail like
        // every spoken path. Unsafe or unreachable → the board still acts, the line is just not spoken.
        // Facts the renderer read from Solomon's own registries (a feature's not-ready cause) ride along
        // as LOCAL_PROVEN sources so a true line about them is not withheld as "ungrounded".
        const claimSources = (Array.isArray(claim.sources) ? claim.sources : [])
          .map((src) => ({ label: String(src?.label || ''), value: String(src?.value || ''), detail: '', state: 'LOCAL_PROVEN' }))
          .filter((src) => src.value);
        const claimCheck = await httpPost('/api/guardrails/verify-spoken', { text: spoken, sources: claimSources, operatorText: transcript.text || '' });
        const claimVerdict = claimCheck && claimCheck.ok && claimCheck.json && claimCheck.json.data;
        if (!claimVerdict || claimVerdict.safeToAssert === false) {
          log('[voice]', { event: 'evaluated_answer_withheld', reason: claimVerdict ? 'ungrounded_specifics' : 'guardrail_unreachable', path: 'board_claim' });
          return { ok: true, disposition: 'board-command', transcript, spoken: false };
        }
        const lang = detectLang(spoken);
        const packet = { narrationPlan: [{
          cueId: 'cue:board:0', sequenceIndex: 0, text: spoken,
          voice: voiceAssetFor(lang, voicePreferences), lang,
          prosody: inferSpeechProsody(spoken), requiresCommitIds: [],
          highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
        }] };
        log('[voice]', { event: 'board_command_claimed', handle: String(claim.handle || '').slice(0, 60) });
        return { ok: true, packet, disposition: 'board-command', transcript };
      }
      // THE AMBIENT BRIDGE. Built HERE because the context block must name the command it is
      // background for, and that text only exists once STT has resolved. Empty string when the
      // buffer holds nothing — an absent bridge never invents context, so a task with no relevant
      // history behaves exactly as it did before this existed.
      // Context inheritance requires a real, ACCEPTED voiceprint decision: the attested owner, or a
      // session-routing match (accepted addressed/registered speaker). A mismatched voice, Solomon's
      // own echo, a degraded-open turn or a missing embedding may still be heard, but it receives an
      // utterance-scoped conversation ID and NO prior context — so it cannot inherit the owner's
      // conversation, ambient context or a pending "go ahead". (The old check only asked for a
      // non-null similarity and compared against a reason string that never occurs, so a measured
      // stranger or echo counted as verified.) Commit authority is separate: context.owner, attested
      // below and re-checked by the server.
      const verifiedSpeaker = isVerifiedSpeaker(context);
      const turnConversationId = verifiedSpeaker
        ? conversationId
        : `${conversationId || deps.voiceSessionId || 'voice'}:isolated:${String(transcript.utteranceId || Date.now())}`;
      let ambientBridge = null;
      try {
        const discardRoomContext = /\b(?:forget|clear|discard|delete)\s+(?:the\s+)?(?:room|ambient|surrounding|conversation)?\s*context\b|\bforget what you heard\b/i.test(transcript.text);
        const ignoreRoomContext = discardRoomContext
          || /\b(?:ignore|don't use|do not use|without)\s+(?:the\s+)?(?:room|ambient|surrounding|conversation)?\s*context\b/i.test(transcript.text);
        if (discardRoomContext) deps.ambientContext?.purge?.('spoken_operator_discard', { scopeId: ambientScopeId });
        const bridge = verifiedSpeaker && !ignoreRoomContext
          ? deps.ambientContext?.contextForTask?.(transcript.text, { scopeId: ambientScopeId })
          : null;
        ambientBridge = bridge?.hasContext ? bridge : null;
        if (bridge?.hasContext) {
          sendToRenderer('solomon:voice:ambient-context', { usedCount: bridge.usedCount, fragments: bridge.fragments, conversationId: turnConversationId });
        }
        // Then record THIS utterance, so the NEXT task in the session inherits it. Ordering
        // matters: the bridge is read BEFORE the observe, or a command would be handed itself as
        // its own background. This is the "multiple tasks between one clap and two" case — task 2
        // knows what task 1 was about without the operator restating it. The buffer drops anything
        // sensitive at the door and is purged when the session closes.
        if (verifiedSpeaker && !ignoreRoomContext) deps.ambientContext?.observe?.(transcript.text, { scopeId: ambientScopeId });
        if (verifiedSpeaker && !ignoreRoomContext) {
          const lower = transcript.text.toLowerCase();
          const engines = [
            'memory',
            ...(lower.match(/\b(?:source|evidence|research|weather|time|where|when)\b/) ? ['research'] : []),
            ...(lower.match(/\b(?:code|website|app|api|cloudflare|build)\b/) ? ['codegen'] : []),
            ...(lower.match(/\b(?:scene|render|video|image|map|visual|model)\b/) ? ['titan'] : []),
            ...(lower.match(/\b(?:game|simulation|interactive|world)\b/) ? ['godot'] : []),
            ...(lower.match(/\b(?:mesh|animation|object|material|3d)\b/) ? ['blender'] : []),
            ...(lower.match(/\b(?:fabricate|manufacture|print|part|hardware)\b/) ? ['fabrication'] : []),
          ];
          sendToRenderer('solomon:voice:ambient-filing', { phase: 'filing', engines: [...new Set(engines)], fragmentId: transcript.utteranceId, retained: true });
        }
      } catch { /* context is an enrichment — it must never break a turn */ }

      // TASK-SCOPED CAMERA CONTEXT. This call is a no-op unless the operator has
      // explicitly enabled the camera AND the addressed utterance asks Solomon
      // to look. The renderer sends back only a bounded local-vision description;
      // raw pixels never enter the conversation request or knowledge stores.
      let cameraContext = null;
      try { cameraContext = await deps.requestCameraTaskContext?.(transcript.text); } catch { cameraContext = null; }

      // PROACTIVE OBSERVATION. Fire-and-forget, deliberately: the operator asked a
      // question and is waiting for an answer, so noticing something on the side
      // must never delay it. If the loop finds something worth saying it arrives
      // as its own event rather than being folded into this reply.
      //
      // The loop rejects almost everything at its first stage in microseconds, so
      // this costs nothing on ordinary speech and only reaches the network for a
      // fragment that is already a quantified claim about the operator's business.
      if (verifiedSpeaker) {
        void httpPost('/api/ambient/observe', {
          fragment: transcript.text, tenantId: deps.tenantId, userId: deps.userId,
        }).then((observed) => {
          const result = observed?.ok && observed.json?.data;
          if (!result?.spoke || !result.utterance) return;
          log('[voice]', { event: 'proactive_remark', subject: result.subject, sources: result.sources });
          // Surfaced to the renderer rather than spoken over the answer in flight.
          // Interrupting the operator's own question to volunteer something is the
          // opposite of the point.
          try {
            sendToRenderer('solomon:voice:proactive', {
              utterance: result.utterance, subject: result.subject,
              sources: result.sources, reason: result.reason,
              conversationId: turnConversationId,
            });
          } catch { /* presentation only */ }
        }).catch(() => { /* an observation failure is a non-event by design */ });
      }
      // ELICITATION FIRST. A build request starts an interview rather than being
      // answered once and forgotten, and a BARGE-IN on a live interview is a
      // CORRECTION — the operator cut Solomon off because the premise was wrong,
      // and the wrong premise has been shaping every question since it was set.
      //
      // Routed before the governed evaluator because an interview turn is not a
      // question: running the decision engine on "bring in more catering
      // bookings" would produce a considered answer to something nobody asked.
      if (shouldRunElicitation(transcript.text)) try {
        const elicit = await httpPost('/api/elicitation/turn', {
          sessionId: deps.voiceSessionId,
          tenantId: deps.tenantId,
          userId: deps.userId,
          text: transcript.text,
          // The desktop already stops narration synchronously on barge-in; this
          // is what makes the words that follow re-scope the session.
          correction: context?.source === 'barge_in',
        });
        const handled = elicit?.ok && elicit.json?.data?.handled === true ? elicit.json.data : null;
        if (handled?.say) {
          // THROUGH THE SAME RAIL. An interview utterance is usually a question
          // and asserts nothing, so this normally returns NOT_APPLICABLE — but
          // "most restaurant sites have four pages" is a researched claim, and the
          // moment elicitation text carries one it must be checked like any other.
          //
          // One governed path to the speaker, not two. A second path is one the
          // next feature forgets, which is how the spoken rail came to be skipped
          // whenever there were no sources.
          const elicitCheck = await httpPost('/api/guardrails/verify-spoken', { text: handled.say, sources: [] });
          const elicitVerdict = elicitCheck && elicitCheck.ok && elicitCheck.json && elicitCheck.json.data;
          if (!elicitVerdict || elicitVerdict.safeToAssert === false) {
            log('[voice]', { event: 'elicitation_withheld', reason: elicitVerdict ? 'ungrounded_specifics' : 'guardrail_unreachable' });
            // An unreachable rail checked nothing: main says so ("I could not check the answer…"). A
            // withheld question is shown with its unsupported specifics and the fixed line is spoken.
            if (!elicitVerdict) return { ok: false, reason: 'elicitation_guardrail_unreachable' };
            return withheldAnswerTurn({ transcript, text: handled.say, verdict: elicitVerdict, evidence: null, turnConversationId, voicePreferences, path: 'elicitation' });
          }
          const lang = detectLang(handled.say);
          // Its OWN packet. `packet` is declared 40 lines below, from the governed
          // turn response — referencing it here would be a temporal dead zone
          // ReferenceError the first time an interview started, which node --check
          // does not catch because it is a scope question, not a syntax one.
          const elicitPacket = {
            narrationPlan: [{
              cueId: 'cue:elicit', sequenceIndex: 0, text: handled.say,
              voice: voiceAssetFor(lang, voicePreferences), lang,
              prosody: inferSpeechProsody(handled.say), requiresCommitIds: [],
              highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
            }],
          };
          try {
            sendToRenderer('solomon:voice:answer-ready', {
              transcript: transcript.text, answerText: handled.say,
              answerEvidence: null, decisionId: null, decision: null,
              conversationId: turnConversationId, voiceSessionId: deps.voiceSessionId,
            });
          } catch { /* presentation only */ }
          log('[voice]', { event: 'elicitation_turn', mode: handled.mode, awaiting: handled.awaitingSlotId ?? null, ready: handled.readyToBuild === true });
          return { ok: true, packet: elicitPacket, disposition: 'elicitation', transcript };
        }
      } catch { /* an elicitation failure must never block the normal answer path */ }

      try {
        // Route first. An engine-owned answer is already authoritative; running the
        // general evaluator beside it adds 10–20 seconds of irrelevant reasoning
        // and makes the orb look as if it stopped listening. Only the fallback
        // answer path needs /api/evaluate.
        // OWNER-VOICE ATTESTATION. Minted over the EXACT string posted as userText (the server binds
        // transcriptSha256 to the raw body.userText), for every voice turn whatever the verdict — the
        // server needs the reason to answer honestly. No ownerVoice / no key ⇒ no header ⇒ the server
        // treats the turn as unverified voice. The token goes ONLY into this request's header.
        // An utterance opening with the operator's custom name ("Jarvis, cancel") reaches every server matcher as
        // the address it knows ("Solomon, cancel"); the attestation is minted over exactly this posted string.
        const userText = canonicalAddress(transcript.text, typeof deps.wakePhrase === 'function' ? deps.wakePhrase() : '');
        const attestation = mintOwnerAttestation(deps, { transcript, userText, context });
        const governedStartedAt = Date.now();
        const voiceTurnId = voiceTurnIdFor(transcript);
        // The workflow map opens this question's lane NOW, while Solomon works — not after the answer.
        try { if (voiceTurnId) sendToRenderer('solomon:voice:turn-started', { turnId: voiceTurnId, transcript: userText, conversationId: turnConversationId, at: new Date(governedStartedAt).toISOString() }); } catch { /* presentation only */ }
        // Watch THIS turn's feed so the orchestrator can say what Solomon is doing while it works.
        try { activeProgress?.watch?.close?.(); } catch { /* */ }
        activeProgress = null;
        try { if (voiceTurnId && typeof deps.openTurnFeed === 'function') activeProgress = { watch: deps.openTurnFeed(turnConversationId, voiceTurnId), said: new Set() }; } catch { activeProgress = null; }
        const turn = await httpPost('/api/conversation/turn', {
            turnId: voiceTurnId,
            // The server answers with a claim-free DEFERRED line before this client gives up
            // (voice-turn-deadline.ts), so a slow turn is spoken about instead of aborted.
            responseDeadlineMs: governedResponseDeadlineMs,
            tenantId: deps.tenantId,
            userId: deps.userId,
            userText,
            mode: 'voice',
            utteranceId: transcript.utteranceId,
            conversationId: turnConversationId,
            sessionId: turnConversationId,
            voiceSessionId: deps.voiceSessionId,
            audioSessionId: deps.audioSessionId,
            interactionContext: (context?.source === 'barge_in' || liveInteractionContext.activeSurfaceKind || ambientBridge?.hasContext || cameraContext?.contextPlain || context?.speaker?.speaker)
              ? {
                  ...liveInteractionContext,
                  ambientContextFragments: ambientBridge?.fragments?.map((fragment) => String(fragment.text || '').slice(0, 500)).slice(0, 8),
                  cameraContextPlain: cameraContext?.contextPlain ? String(cameraContext.contextPlain).slice(0, 1_500) : undefined,
                  cameraContextSource: cameraContext?.contextPlain ? 'TASK_SCOPED_LOCAL_VISION' : undefined,
                  speakerLabel: context?.speaker?.speaker || undefined,
                  bargeInCorrection: context?.source === 'barge_in',
                }
              : undefined,
          }, ...(attestation ? [{ [VOICE_ATTESTATION_HEADER]: attestation }] : []));
        try { activeProgress?.watch?.close?.(); } catch { /* */ }
        activeProgress = null;
        if (!turn.ok && turn.status === 0) {
          // status 0 = the fetch never got a response. Either this client's own budget expired
          // (the server may still be working) or the backend was unreachable. Both used to re-arm
          // in silence. An operator interrupt is NOT spoken over — the orchestrator supersedes it.
          const errorText = String(turn.error || '');
          const interrupted = /voice_interrupt/.test(errorText);
          const timedOut = !interrupted && (turn.timedOut === true || /timed out/i.test(errorText)
            || Date.now() - governedStartedAt >= governedResponseDeadlineMs);
          log('[voice]', { event: 'governed_http_0', timedOut, interrupted, elapsedMs: Date.now() - governedStartedAt, error: errorText.slice(0, 120) });
          if (!interrupted) {
            return {
              ok: true,
              disposition: timedOut ? 'timed-out' : 'backend-unreachable',
              reason: timedOut ? 'governed_timeout' : 'governed_http:0',
              transcript,
              packet: statusLinePacket(timedOut ? GOVERNED_TIMEOUT_LINE : GOVERNED_UNREACHABLE_LINE, timedOut ? 'cue:governed:timeout' : 'cue:governed:unreachable', voicePreferences, { tenantId: deps.tenantId, sessionId: conversationId }),
            };
          }
        }
        if (!turn.ok) return {
          ok: false,
          reason: `governed_http:${turn.status}`,
          httpStatus: turn.status,
          failureClass: turn.status >= 400 && turn.status < 500 ? 'input' : 'infrastructure',
          recoverable: turn.status >= 400 && turn.status < 500,
        };
        const data = turn.json?.data || {};
        // ANSWER FAST, DELIVER LATER: a heavy lane acknowledged and is finishing in the background. The
        // acknowledgement is spoken as this turn's answer; main watches the task and speaks "It's ready".
        if (data.backgroundTask && typeof data.backgroundTask.id === 'string') {
          try { deps.onBackgroundTask?.(data.backgroundTask); } catch { /* the watcher is best-effort */ }
        }
        // In-app browser directive (device lane): the page opens INSIDE Solomon, never an outside browser.
        if (data.liveWebBrowse && typeof data.liveWebBrowse.url === 'string' && data.liveWebBrowse.url) {
          try { await deps.openInAppBrowse?.(data.liveWebBrowse.url); } catch (error) { log('[voice]', { event: 'in_app_browse_failed', error: String(error?.message || error).slice(0, 120) }); }
        }
        let packet = data.groundedResponsePacket || null;
        const ownedByRoute = data.answerSource === 'route-engine'
          || data.answerSource === 'route-reasoned'
          || data.answerSource === 'answer-lane';
        // THE ANSWER CONTRACT (answer-contract-v1, operator-locked 2026-09-02). The server emits
        // data.answerContract with data.spokenResponse === answerContract.spokenLine and a `mode`.
        // It is HONORED — spoken as-is, no /api/evaluate — when the route owns the answer, or when
        // the contract is the deterministic-exact / refusal shape (the contract says those keep
        // their own text: a clock reading, "say it again"). A routing-notice's verbatim contract is
        // NOT honored: nothing owned that turn, so /api/evaluate answers exactly as before.
        const contract = data.answerContract && typeof data.answerContract === 'object' ? data.answerContract : null;
        const contractMode = contract ? String(contract.mode || '') : '';
        const contractLine = contract ? String(contract.spokenLine || '').trim() : '';
        // NULL-PACKET REPLIES. Control/confirmation turns (answerSource 'route-engine' with a verbatim
        // contract, e.g. "Okay — I opened Safari" or "Say 'yes, go ahead' to confirm") legitimately
        // come back with groundedResponsePacket:null. This used to return no_packet BEFORE the
        // contract was read, so every such reply was SILENT on packaged voice. When the contract has
        // a spoken line and the route (or a deterministic/refusal/verbatim contract) owns the words,
        // speak exactly that line — no /api/evaluate, no invented text. With no spoken contract the
        // honest no_packet failure stands.
        const nullPacket = !packet;
        const contractOwned = contractLine.length > 0
          && (ownedByRoute || contractMode === 'deterministic' || contractMode === 'refusal' || (nullPacket && contractMode === 'verbatim'));
        if (nullPacket && !contractOwned) {
          const disposition = data.conversationResult?.disposition || 'unknown';
          log('[voice]', { event: 'governed_no_packet', disposition, reasonCodes: (data.conversationResult?.reasonCodes || []).slice(0, 8) });
          // HELD / BLOCKED / DEFERRED turns carry the server's own explanation. Speak it instead of dropping the
          // turn silently — the operator heard nothing and could not tell a guardrail from a crash (04:58).
          const explanation = typeof data.solomonResponse === 'string' ? data.solomonResponse.trim() : '';
          // Device-lane turns (ghost-os Mac control / WhatsApp / in-app browser) carry no grounded packet by
          // design: the lane's own narration IS the answer — a proposal asking for a yes, or what was observed.
          const deviceLane = data.answerSource === 'device-lane';
          if (explanation && (deviceLane || disposition === 'HELD_FOR_REVIEW' || disposition === 'BLOCKED' || disposition === 'DEFERRED')) {
            // THE RAIL RUNS HERE TOO: every spoken path clears the no-invented-specifics check first. A lane's
            // own explanation normally asserts nothing checkable (NOT_APPLICABLE → safe); if it does assert an
            // unsupported specific, or the rail is unreachable, it is shown, not spoken.
            const heldCheck = await httpPost('/api/guardrails/verify-spoken', { text: explanation.slice(0, 400), sources: [], operatorText: transcript?.text || '' });
            const heldVerdict = heldCheck && heldCheck.ok && heldCheck.json && heldCheck.json.data;
            if (!heldVerdict || heldVerdict.safeToAssert === false) {
              log('[voice]', { event: 'evaluated_answer_withheld', reason: heldVerdict ? 'ungrounded_specifics' : 'guardrail_unreachable', path: 'no_packet_explanation' });
              if (!heldVerdict) return { ok: false, reason: `no_packet_guardrail_unreachable:${disposition}` };
              return withheldAnswerTurn({ transcript, text: explanation.slice(0, 400), verdict: heldVerdict, evidence: null, turnConversationId, voicePreferences, path: 'no_packet_explanation' });
            }
            const lang = detectLang(explanation);
            // The held/blocked/device explanation is also SHOWN — the UI is told after the text is cleared.
            // A local, commit-free packet (serverPacket:false): there is no server packet to render, so the
            // render step reports no_server_packet and the cue is spoken commit-free.
            const heldPacket = { packetId: `voice-held:${String(transcript.utteranceId || randomUUID())}`, serverPacket: false, renderPlan: [], narrationPlan: [{
              cueId: deviceLane ? 'cue:device:0' : 'cue:guardrail:0', sequenceIndex: 0, text: explanation.slice(0, 400),
              voice: voiceAssetFor(lang, voicePreferences), lang, prosody: inferSpeechProsody(explanation),
              requiresCommitIds: [], highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
            }] };
            try {
              sendToRenderer('solomon:voice:answer-ready', {
                turnId: voiceTurnIdFor(transcript),
                transcript: transcript.text, answerText: explanation.slice(0, 400),
                answerEvidence: null, decisionId: null, decision: null,
                conversationId: turnConversationId, voiceSessionId: deps.voiceSessionId,
              });
            } catch { /* presentation only */ }
            return { ok: true, disposition: deviceLane ? 'device-lane' : disposition === 'DEFERRED' ? 'deferred' : 'guardrail-explained', transcript, packet: heldPacket };
          }
          return { ok: false, reason: `no_packet:${disposition}` };
        }
        if (nullPacket) {
          packet = {
            packetId: `voice-reply:${String(transcript.utteranceId || randomUUID())}`,
            serverPacket: false,
            renderPlan: [],
            narrationPlan: [],
          };
          log('[voice]', { event: 'null_packet_contract_spoken', answerSource: data.answerSource || null, mode: contractMode });
        }
        const routeOwned = ownedByRoute || contractOwned;
        const evaluation = routeOwned
          ? { ok: false, status: 0, json: null }
          : await httpPost('/api/evaluate', {
            tenantId: deps.tenantId,
            userId: deps.userId,
            conversationId: turnConversationId,
            sessionId: turnConversationId,
            voiceSessionId: deps.voiceSessionId,
            audioSessionId: deps.audioSessionId,
            query: transcript.text,
            // A spoken question IS a research request: send the same retrieval-intent signal the
            // Decision Console sends on every typed turn (App.tsx structuredInputs.retrievalPolicy),
            // so the governed inquiry actually reaches out instead of resolving to routingMode
            // 'disabled' → LOCAL_ONLY. Without this the voice /evaluate path stayed local for a plain
            // subject question even under STANDARD network policy — the "context says local only" bug.
            structuredInputs: { retrievalPolicy: 'optional' },
            governanceMode: 'standard',
            promptOrigin: 'voice',
            inputMode: 'voice',
            surfaceOrigin: 'chat',
            preferredLanguage: requestedLanguage,
            locale: voicePreferences.locale || undefined,
            voiceMetadata: { submittedTranscript: transcript.text, provider: 'packaged-whisper', userEditedTranscript: false },
            structuredInputs: {
              retrievalPolicy: 'optional',
              ambientContextFragments: ambientBridge?.fragments?.map((fragment) => String(fragment.text || '').slice(0, 500)).slice(0, 8) || [],
            },
          });
        const evaluationData = evaluation.ok ? (evaluation.json?.data || null) : null;
        // Engine/answer-lane responses skip /api/evaluate deliberately, so their
        // evidence lives on the authoritative conversation response. Dropping it
        // here made a verified weather answer look source-less to the spoken rail.
        const evaluatedEvidence = routeOwned
          ? (data.answerEvidence || null)
          : (evaluationData?.answerEvidence || null);

        // WHO OWNS THE SPOKEN WORDS.
        //
        // This used to be unconditional: whatever /api/evaluate returned became the
        // spoken answer, always. That silently discarded every engine's own words —
        // the showcase plan, "2 + 2 = 4", the CRM confirmation — and replaced them
        // with generic business advice. Measured before this change: "build a
        // showcase of the sunday roast" and "fabricate an enclosure for the sensor"
        // were spoken with BYTE-IDENTICAL text, because neither was ever spoken; the
        // same generic evaluate answer was spoken twice.
        //
        // A route that dispatched an engine owns its words. Evaluate answers only
        // when nothing did.
        const canonicalRouteAnswer = routeOwned ? String(data.solomonResponse || '').trim() : '';
        // TERSE ANSWER CONTRACT (operator, locked 2026-09-02). The server emits data.spokenResponse
        // === data.answerContract.spokenLine: ONE short deterministic sentence + the confidence number
        // ("... 82% confident."), with the sources RENDERED on the surface instead of explained. This
        // path used to speak data.solomonResponse — the FULL canonical answer — which is why Solomon
        // was long-winded on the packaged Kokoro path. Speak the contract line; fall back to the full
        // canonical answer (through the conversational brief) ONLY when there is no honored contract
        // (an older server, or the server's own logged fail-safe fallback). The spoken normalization
        // below (urgency tighten -> purify -> chunk) applies to the contract line exactly as before.
        const contractSpoken = contractOwned ? contractLine : '';
        const speakContract = contractSpoken.length > 0;
        const routeAnswer = speakContract
          ? contractSpoken
          : conversationalRouteBrief(canonicalRouteAnswer, evaluatedEvidence, data.workflowRoute || data.conversationResult?.workflowRoute);
        let evaluatedAnswer = routeAnswer || answerWithSpokenSources(evaluationData);
        // The contract line is deterministic by construction and already one sentence; the server
        // applied personality to the DISPLAYED answer. Re-styling the spoken line would append
        // commentary and break the <=30-word contract, so styling is skipped for it.
        if (evaluatedAnswer && !speakContract) {
          try {
            const styled = await httpPost('/api/grounded-response/styled-text', {
              text: evaluatedAnswer,
              personalitySettings: voicePreferences.personalitySettings,
              responseContext: 'private_operator',
              tenantId: deps.tenantId,
              userId: deps.userId,
              operatorText: transcript.text,
            });
            if (styled?.ok && styled.json?.data?.invarianceValid && styled.json.data.text) evaluatedAnswer = String(styled.json.data.text);
          } catch { /* personality is delivery-only; canonical answer remains safe fallback */ }
        }
        // WHICH TEXT THE GROUNDING RAIL APPLIES TO.
        //
        // The rail asks "is this claim about the world backed by a retrieved
        // source?". That is the right question for model-written prose and the
        // wrong question for a report of what Solomon just did. Measured against
        // the live rail: "Vito's is in the CRM." comes back unsafe with the
        // unsupported claim "CRM", and so does Solomon's own question "What is the
        // best number for Vito's?". Running it on those would withhold them and
        // the operator would hear nothing at all — silence being the one outcome
        // worse than the wrong words this whole change set out to fix.
        //
        // So it is skipped ONLY for text no model wrote: a deterministic engine
        // report, and a spoken ANSWER-CONTRACT line that is not verbatim — the
        // standard template over counts and the evidence-clamped score ("10
        // results", "82% confident"), a local tool's exact clock reading, the
        // refusal text. Their numbers are not claims about the world; railing
        // them flags "82%" as unsupported and SILENCES the answer — the one outcome
        // worse than the wrong words (measured: the template line comes back
        // UNGROUNDED on "82%"). A VERBATIM contract line is an engine's/model's
        // own words and is railed exactly as before, as is every evaluate answer.
        // The full answer the details lane speaks is railed on ITS turn
        // (speakAnswerDetails) — what is spoken is what is checked, never more.
        //
        // AND a line the SERVER marks as Solomon's own template (data.spokenLineAuthor === 'system':
        // the owner-required refusal, a hold, a gate, a deferral — answer-contract.ts
        // resolveSpokenLineAuthor). Those ride a VERBATIM contract, so the mode test above railed them
        // as factual claims: live 2026-10-06 23:34-23:36Z the refusal "…enroll your voice in Settings."
        // was withheld three times on unsupported:["Settings"] and the operator heard nothing. The
        // marker is honoured ONLY for the contract line actually being spoken — never for an
        // /api/evaluate answer, which is model-written and always railed.
        const systemAuthoredLine = speakContract && data.spokenLineAuthor === 'system';
        const skipGroundingRail = data.answerSource === 'route-engine'
          || (speakContract && contractMode !== 'verbatim')
          || systemAuthoredLine;
        if (!evaluatedAnswer) {
          const inputFailure = !evaluation.ok && evaluation.status >= 400 && evaluation.status < 500;
          return {
            ok: false,
            reason: evaluation.ok ? 'evaluation_no_answer' : `evaluation_http:${evaluation.status}`,
            httpStatus: evaluation.status,
            failureClass: inputFailure ? 'input' : 'infrastructure',
            recoverable: inputFailure,
          };
        }

        // Replace the trace's observation narration with the actual evaluated answer.
        // The answerEvidence returned by /api/evaluate is the authority for these words.
        try {
          const sources = (evaluatedEvidence && evaluatedEvidence.sources) || [];
          // THE RAIL RUNS ALWAYS, INCLUDING WITH ZERO SOURCES.
          //
          // This was guarded by `if (sources.length > 0)`, which skipped the check
          // in exactly the case it exists for. An answer with no evidence behind it
          // is the one most likely to contain an invented specific, and it was the
          // one spoken unverified. Confirmed against the rail directly: the claim
          // "your food cost is running at 34% and the industry average is 28%"
          // returns UNGROUNDED with zero sources and names both figures — the rail
          // always knew; nobody asked it.
          //
          // NOT_APPLICABLE already covers ordinary conversational replies that
          // assert no checkable specific, so running it unconditionally does not
          // silence "I'm looking that up now".
          // WHAT THE RAIL CHECKS: exactly the text about to be spoken. Checking the FULL canonical
          // answer instead (conclusion + [[WHY]] record + citation block) while speaking the template
          // line came back PARTIALLY_GROUNDED on the record's own specifics and withheld a line no
          // model wrote — silence for a valid answer. The full answer is railed when IT is spoken.
          const check = skipGroundingRail
            ? { ok: true, json: { data: { safeToAssert: true, unsupportedClaims: [], skipped: systemAuthoredLine && contractMode === 'verbatim' ? 'system-authored-line' : speakContract && data.answerSource !== 'route-engine' ? 'answer-contract-template' : 'engine-report' } } }
            : await httpPost('/api/guardrails/verify-spoken', { text: evaluatedAnswer, sources, operatorText: transcript?.text || '' });
          const verdict = check && check.ok && check.json && check.json.data;
          // A rail that cannot be reached must not be treated as a pass. If the
          // check itself failed, the safe reading is that nothing verified this.
          if (!verdict) {
            log('[voice]', { event: 'evaluated_answer_withheld', reason: 'guardrail_unreachable' });
            return { ok: false, reason: 'evaluated_answer_guardrail_unreachable' };
          }
          if (verdict.safeToAssert === false) {
            log('[voice]', {
              event: 'evaluated_answer_withheld',
              reason: 'ungrounded_specifics',
              sourceCount: sources.length,
              unsupported: (verdict.unsupportedClaims || []).slice(0, 5),
            });
            // Not silence: the answer is shown with its unsupported specifics named, and one fixed
            // claim-free line is spoken (withheldAnswerTurn). Nothing unbacked is voiced.
            return withheldAnswerTurn({ transcript, text: evaluatedAnswer, verdict, evidence: evaluatedEvidence, turnConversationId, voicePreferences, path: 'governed_answer' });
          }
          const first = Array.isArray(packet.narrationPlan) && packet.narrationPlan[0] ? packet.narrationPlan[0] : null;
          const lang = detectLang(evaluatedAnswer);
          // ADVISORY voice-path consumption of the intent reading (from /turn, data.intentReading):
          // when the request read as urgent or the operator is under load, the SPOKEN answer leads
          // with the point (robotic lead-ins/filler stripped). Tighten-only — never truncates the
          // answer; the displayed evidence text is untouched. Gates nothing.
          const spokenTone = data?.intentReading?.personalization?.tonePriority;
          const spokenSource = (spokenTone === 'TERSE_FAST' || spokenTone === 'STEADY') ? tightenForSpeech(evaluatedAnswer) : evaluatedAnswer;
          // SPEAK ONLY THE ANSWER: strip process/coverage/attribution meta from the SPOKEN rendering.
          // The displayed answerText (line ~980) and answerEvidence stay UNPURIFIED — the meta remains
          // fully visible in the evidence box, it just isn't voiced.
          const outputChunks = statusBriefSpeechChunks(data.statusBrief) || speechChunks(purifySpokenText(spokenSource));
          packet.narrationPlan = outputChunks.map((chunk, index) => ({
            cueId: `${(first && first.cueId) || 'cue:reply'}:${index}`,
            sequenceIndex: index,
            text: chunk,
            voice: voiceAssetFor(lang, voicePreferences),
            lang,
            prosody: inferSpeechProsody(chunk),
            requiresCommitIds: [],
            highlight: (first && first.highlight) || { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] },
          }));
          for (let index = 0; index < outputChunks.length; index += 1) {
            try { sendToRenderer('solomon:voice:response-text-delta', { responseId: packet.packetId, index, text: outputChunks[index], done: index === outputChunks.length - 1 }); } catch { /* presentation only */ }
          }
        } catch { return { ok: false, reason: 'evaluated_answer_guardrail_failed' }; }
        // ANSWER READY — emitted the instant the governed turn resolves, BEFORE synthesis and
        // playback. runCommandTurn only returns after every narration cue has finished playing, so
        // anything that waits for the turn result reaches the renderer 10s+ late; the orb would
        // show an answer long after Solomon finished saying it. This event carries the same
        // transcript/answer/evidence at ~1-2s so the evidence surface keeps pace with the voice.
        const hasAcceptedSources = Array.isArray(evaluatedEvidence?.sources) && evaluatedEvidence.sources.length > 0;
        const engineOwnedResult = ['route-engine', 'route-reasoned'].includes(String(data.answerSource || ''));
        const requiredSurfaceKind = data.godsEye
          ? 'gods-eye'
          : data.liveMapReport?.kind === 'live-map'
          ? 'live-map'
          : data.liveWeatherReport?.kind === 'live-weather'
            ? 'live-weather'
            : (data.showcaseJobId || data.dispatchExecuted || engineOwnedResult || !hasAcceptedSources)
              ? 'engine-result'
              : 'evidence';
        requiredSurfaceByPacket.set(packet.packetId, requiredSurfaceKind);
        if (data.godsEye) {
          liveInteractionContext = { activeSurfaceKind: 'gods-eye', activeEngineIds: ['gods-eye'], activeArtifactId: '', projectId: '' };
        } else if (data.liveWeatherReport?.kind === 'live-weather') {
          liveInteractionContext = { activeSurfaceKind: 'live-weather-report', activeEngineIds: ['evidence', 'titan'], activeArtifactId: '', projectId: '' };
        } else if (data.liveMapReport?.kind === 'live-map') {
          liveInteractionContext = { activeSurfaceKind: 'live-map-report', activeEngineIds: ['evidence', 'titan', 'godot'], activeArtifactId: '', projectId: '' };
        } else if (data.showcaseJobId) {
          liveInteractionContext = { activeSurfaceKind: 'titan-render', activeEngineIds: ['titan'], activeArtifactId: data.showcaseJobId, projectId: data.showcaseJobId };
        } else if (data.dispatchExecuted) {
          liveInteractionContext = { activeSurfaceKind: data.workflowRoute === 'codegen' ? 'codegen-preview' : `${data.workflowRoute || 'artifact'}-result`, activeEngineIds: [data.workflowRoute || 'conductor'], activeArtifactId: data.dispatchArtifactId, projectId: data.dispatchArtifactId };
        } else if (engineOwnedResult) {
          liveInteractionContext = { activeSurfaceKind: data.workflowRoute === 'codegen' ? 'codegen-preview' : `${data.workflowRoute || 'engine'}-result`, activeEngineIds: [data.workflowRoute || 'conductor'], activeArtifactId: '', projectId: '' };
        } else if (hasAcceptedSources) {
          liveInteractionContext = { activeSurfaceKind: 'evidence-report', activeEngineIds: ['evidence', 'titan'], activeArtifactId: '', projectId: '' };
        } else {
          // A truthful answer with no accepted source still needs a visible result
          // surface; otherwise narration waits forever for evidence cards that do
          // not exist. It is shown as an ungrounded result, never as proof.
          liveInteractionContext = { activeSurfaceKind: 'answer-result', activeEngineIds: ['truth-envelope'], activeArtifactId: '', projectId: '' };
        }
        try {
          const presentation = {
            turnId: voiceTurnIdFor(transcript),
            transcript: transcript.text,
            answerText: evaluatedAnswer,
            answerEvidence: evaluatedEvidence,
            liveWeatherReport: data.liveWeatherReport || null,
            liveMapReport: data.liveMapReport || null,
            godsEye: data.godsEye || null,
            // Task board directive (a status question or a new background task) — the board shifts to it.
            taskBoard: data.taskBoard || null,
            // THE BRIEFING: the board shows segment i's card while cue i is spoken.
            statusBrief: data.statusBrief || null,
            backgroundTask: data.backgroundTask || null,
            decisionId: evaluationData?.decisionId || null,
            decision: evaluationData,
            showcaseJobId: data.showcaseJobId || null,
            showcasePollPath: data.showcasePollPath || null,
            conversationId: turnConversationId,
            voiceSessionId: deps.voiceSessionId,
            audioSessionId: deps.audioSessionId,
            activeEngineIds: liveInteractionContext.activeEngineIds,
            activeSurfaceKind: liveInteractionContext.activeSurfaceKind,
            activeArtifactId: liveInteractionContext.activeArtifactId || null,
            projectId: liveInteractionContext.projectId || null,
            memoryPalaceMembrane: data.memoryPalaceMembrane || null,
            // TERSE ANSWER CONTRACT: answerText above is the simple spoken line (what the surface shows
            // beside the rendered sources); the FULL answer rides along for the "let me hear the
            // details" lane, and the contract carries the confidence + surface target. Additive. The
            // contract is forwarded ONLY when it was honored (spoken): a routing-notice turn spoke the
            // /api/evaluate answer, and a contract describing a different text must not reach the surface.
            answerContract: contractOwned ? contract : null,
            fullAnswerText: routeOwned ? (String(data.styledResponse || data.solomonResponse || '').trim() || evaluatedAnswer) : evaluatedAnswer,
            renderContract: {
              packetId: packet.packetId,
              commitIds: (packet.renderPlan || []).map((commit) => commit.commitId),
              evidenceNodeIds: (packet.renderPlan || []).flatMap((commit) => (commit.nodes || []).map((node) => node.nodeId)),
              surfaceKind: requiredSurfaceKind,
            },
          };
          presentationByPacket.set(packet.packetId, presentation);
          // What the NEXT "let me hear the details" details: the full text, the sources it is railed
          // against, and whether it is an engine report (rail-exempt on its own turn, so here too).
          lastPresentation = {
            fullAnswerText: presentation.fullAnswerText,
            sources: (evaluatedEvidence && Array.isArray(evaluatedEvidence.sources)) ? evaluatedEvidence.sources : [],
            railExempt: data.answerSource === 'route-engine',
          };
          sendToRenderer('solomon:voice:answer-ready', presentation);
        } catch { /* never break the turn */ }
        if (/^\s*(?:i(?:'m| am)?\s+done|done|that(?:'s| is)\s+all|close\s+(?:this|it|the\s+report)|dismiss\s+(?:this|it|the\s+report))\s*[.!]?\s*$/i.test(transcript.text)) {
          liveInteractionContext = { activeSurfaceKind: '', activeEngineIds: [], activeArtifactId: '', projectId: '' };
        }
        return {
          ok: true, packet,
          responseId: packet.packetId,
          missionId: data.conversationResult?.missionId || missionId || null,
          disposition: data.conversationResult?.disposition,
          guardrailDecisions: data.guardrailDecisions || [],
          ollamaReadiness: 'NOT_USED_GOVERNED_EVALUATOR_PRIMARY',
          answerEvidence: evaluatedEvidence,
          liveWeatherReport: data.liveWeatherReport || null,
          liveMapReport: data.liveMapReport || null,
          godsEye: data.godsEye || null,
        };
      } catch (e) { return { ok: false, reason: `governed_error:${String(e?.message ?? e).slice(0, 40)}` }; }
    },
  };

  // Render: commit through the real grounded-godot render surface (app-canvas fallback).
  const render = {
    async commit({ packet, missionId, responseId }) {
      // A spoken reply built from a null-packet answer contract has no server packet to render or
      // validate. Say so honestly; the orchestrator speaks commit-free cues regardless.
      if (packet && packet.serverPacket === false) {
        requiredSurfaceByPacket.delete(packet.packetId);
        presentationByPacket.delete(packet.packetId);
        return { ok: false, acks: [], renderer: 'none', reason: 'no_server_packet' };
      }
      try {
        // fastRender: the voice loop is on a latency budget — commit to the instant
        // app-canvas (identical acks + disclosure) instead of burning the 20s headless
        // Godot timeout that live-watch measured.
        const r = await httpPost('/api/grounded-godot/render', { packet, missionId, responseId, fastRender: true });
        if (!r.ok) return { ok: false, reason: `render_http:${r.status}`, acks: [] };
        // The route wraps the render outcome under `data` (res.json({ ok, ...truth,
        // data })), exactly like /api/conversation/turn above. The acks therefore
        // live at json.data.acks — reading json.acks (the old path) always found
        // [] and failed EVERY turn with render_failed even though the server built
        // ≥1 ack (renderPlan always carries at least commit:empty). Prefer data.*,
        // keep the legacy shapes as fallbacks.
        const outcome = r.json?.data || r.json?.outcome || r.json || {};
        const acks = outcome.acks || [];
        const serverValidated = Array.isArray(acks) && acks.length > 0;
        if (!serverValidated) return { ok: false, acks: [], renderer: outcome.renderer || 'app-canvas', reason: 'no_server_ack' };
        // A server-generated app-canvas receipt proves packet validation, not that
        // a human-visible surface mounted. Narration now waits for the renderer to
        // acknowledge the actual packet and evidence objects in the DOM.
        const displayContract = {
              packetId: packet.packetId,
              commitIds: (packet.renderPlan || []).map((commit) => commit.commitId),
              evidenceNodeIds: (packet.renderPlan || []).flatMap((commit) => (commit.nodes || []).map((node) => node.nodeId)),
              surfaceKind: requiredSurfaceByPacket.get(packet.packetId) || 'evidence',
            };
        // Answer-ready can race the React subscription during a workspace morph.
        // Re-announce the idempotent presentation immediately before waiting for
        // its DOM receipt, turning the old one-shot event into a real handshake.
        const presentation = presentationByPacket.get(packet.packetId);
        if (presentation) {
          try { sendToRenderer('solomon:voice:answer-ready', presentation); } catch { /* receipt timeout remains authoritative */ }
        }
        const display = typeof deps.awaitDisplayCommit === 'function'
          ? await deps.awaitDisplayCommit(displayContract)
          : { ok: false, reason: 'display_ack_unwired' };
        requiredSurfaceByPacket.delete(packet.packetId);
        presentationByPacket.delete(packet.packetId);
        if (!display?.ok) {
          // The SERVER already validated this render (serverValidated acks above). A pure
          // `display_commit_timeout` means the RENDERER didn't VISUALLY confirm in time — on the
          // workspace SPA a source-less/conversational answer has no evidence cards to mount, so
          // its confirm can never fire and render-before-speak would brick EVERY such turn (the
          // operator asks a question and never hears the answer — the reported bug). For a STANDARD
          // 'evidence' surface, fall back to the server-validated acks and speak; the board renders
          // when the SPA catches up. LIVE surfaces (weather/map/engine-result) keep the HARD visual
          // gate — a live-metric claim MUST be shown, not merely server-validated — and any NON-timeout
          // rejection (partial/mismatched receipt) also stays hard-failed.
          // Soften ONLY when the render contract is genuinely EMPTY — a source-less/conversational
          // answer's renderPlan is just commit:empty, with no evidence nodes to mount, so its visual
          // confirm can never fire and a hard gate would brick every such turn (the reported bug). An
          // answer that DOES carry evidence nodes (any source-backed claim, whatever its surfaceKind)
          // keeps the HARD visual gate: its evidence MUST be shown, not merely server-validated, or
          // render-before-speak is defeated and a sourced claim gets spoken over a hidden/crashed board.
          const emptyRenderContract = (displayContract.evidenceNodeIds || []).length === 0;
          if (display?.reason === 'display_commit_timeout' && emptyRenderContract) {
            deps.log?.('[voice]', { event: 'render_display_soft_commit', packetId: packet.packetId, acks: acks.length, reason: display.reason });
            return { ok: true, acks, renderer: 'app-canvas-server-validated' };
          }
          return { ok: false, acks: [], renderer: 'app-canvas', reason: display?.reason || 'display_not_committed' };
        }
        return { ok: true, acks, renderer: display.renderer || 'app-canvas-visible' };
      } catch (e) { return { ok: false, reason: `render_error:${String(e?.message ?? e).slice(0, 40)}`, acks: [] }; }
    },
  };

  // Playback: the ONE live audible narration player. Native conversational speech
  // is rendered inside Chromium, beside the canonical getUserMedia stream. That
  // gives Chromium's echo canceller a playback reference; the previous separate
  // macOS `say` process could not be cancelled from the mic signal, forcing ordinary
  // acoustic barge-in to be disabled. WAV fallback remains main-process afplay.
  let narrationProc = null;
  let rendererWait = null;
  // The sentence stream being played (voice-stream.mjs): a stop kills the sounding piece AND cancels the
  // stream, so no pending piece is voiced or played after a barge-in.
  let activeStream = null;
  const killNarration = () => {
    if (narrationProc) { try { narrationProc.kill('SIGKILL'); } catch { /* */ } narrationProc = null; }
    if (activeStream) { const s = activeStream; activeStream = null; try { s.cancel('playback_stopped'); } catch { /* */ } }
    if (rendererWait) { clearTimeout(rendererWait.timer); rendererWait.resolve({ ok: false, reason: 'speech_cancelled' }); rendererWait = null; }
  };
  // ONE afplay at a time (narrationProc); killNarration() stops it. Used for a whole WAV and for each
  // streamed piece alike.
  const playWavFile = (file, durationMs, onSpawn) => new Promise((resolve) => {
    let proc;
    let finished = false;
    let timer;
    const finish = (ok, reason) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      if (narrationProc === proc) narrationProc = null;
      resolve({ ok, audible: ok, runtime: 'afplay', ...(reason ? { reason } : {}) });
    };
    try {
      proc = spawn('afplay', [file], { shell: false });
      narrationProc = proc;
      proc.once('spawn', () => { try { onSpawn?.(); } catch { /* presentation only */ } });
      proc.once('exit', (code) => finish(code === 0, code === 0 ? undefined : 'wav_playback_failed'));
      proc.once('error', () => finish(false, 'wav_playback_unavailable'));
      // Under load (a launch warming whisper/Kokoro/Ollama on 8 GB) afplay's CoreAudio start alone can
      // take several seconds, so audio length + 5 s killed healthy replies mid-sentence. Allow 1.5x the
      // audio plus 10 s — still bounded — so only a genuinely hung player is cut.
      const audioMs = Math.max(1000, Number(durationMs) || 1000);
      timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* already exited */ } finish(false, 'wav_playback_timeout'); }, Math.min(300000, Math.round(audioMs * 1.5) + 10000));
    } catch { finish(false, 'wav_playback_unavailable'); }
  });
  const playback = {
    async play({ cueId, result, wavPath }) {
      const file = wavPath || result?.wavPath || null;
      if (deps.getVoicePreferences?.()?.speechMuted === true) {
        result?.stream?.cancel?.('speech_muted');
        sendToRenderer('solomon:voice:stop-narration', { reason: 'speech_muted' });
        return { ok: true, audible: false, runtime: 'muted-listening-active' };
      }
      if (result?.nativeText && process.platform === 'darwin') {
        killNarration();
        // Normalize ids EXACTLY as the preload's reportNarrationPlayback does
        // (String(x || '').slice(0, 200)). A cue synthesized without a responseId (the
        // startup-health line) otherwise waits on `undefined` while the receipt carries
        // '' — a strict mismatch that dropped every ack → renderer_speech_start_timeout.
        const receiptId = (value) => String(value || '').slice(0, 200);
        const waitCueId = receiptId(cueId);
        const responseId = receiptId(result?.responseId);
        return await new Promise((resolve) => {
          const durationMs = Math.max(250, Number(result?.durationMs) || 1000);
          const timer = setTimeout(() => {
            rendererWait = null; resolve({ ok: false, reason: 'renderer_speech_start_timeout' });
          }, 30000);
          rendererWait = { timer, resolve, cueId: waitCueId, responseId, durationMs, started: false };
          sendToRenderer('solomon:voice:play-narration', {
            cueId: waitCueId, durationMs, responseId,
            nativeText: String(result.nativeText), nativeVoice: result.nativeVoice || null,
            nativeRate: result.nativeRate || 175, nativePitch: result.nativePitch || 1, rendererAudio: true,
          });
        });
      }
      if (!file || !existsSync(file)) { result?.stream?.cancel?.('no_wav'); return { ok: false, reason: 'no_wav' }; }
      killNarration();
      // SENTENCE-STREAMED REPLY: the runner handed over the FIRST piece while the next is voiced behind it.
      // Play the pieces back to back through this same afplay owner; one cue, one playback outcome.
      const stream = result?.stream;
      if (stream && typeof stream.next === 'function') {
        activeStream = stream;
        try {
          return await playStreamed({
            first: { wav: file, durationMs: result.durationMs }, stream,
            log: (e) => deps.log?.('[voice]', e),
            playOne: (wav, durationMs, { index, onStart }) => playWavFile(wav, durationMs, () => {
              try { onStart?.(); } catch { /* diagnostics only */ }
              // ONE narration signal per cue (the caption keys on the cue), carrying the whole reply's estimate.
              if (index === 0) sendToRenderer('solomon:voice:play-narration', { cueId, wavPath: wav, durationMs: result.estimatedTotalMs || durationMs, responseId: result?.responseId });
            }),
          });
        } finally { if (activeStream === stream) activeStream = null; }
      }
      const played = await playWavFile(file, result?.durationMs, () => sendToRenderer('solomon:voice:play-narration', { cueId, wavPath: file, durationMs: result?.durationMs, responseId: result?.responseId }));
      // The played WAV is NOT deleted here: reply audio is session-scoped (tts-session-cache.mjs) and the
      // whole session cache is cleared when the app quits. A per-reply delete here also removed the cached
      // acknowledgement clip Kokoro hands out for repeated short phrases.
      return played;
    },
    reportRendererPlayback(receipt = {}) {
      if (!receipt || typeof receipt !== 'object') return false;
      const pending = rendererWait;
      if (!pending || receipt.cueId !== pending.cueId || receipt.responseId !== pending.responseId) return false;
      if (receipt.status === 'started') {
        if (pending.started) return false;
        pending.started = true; clearTimeout(pending.timer);
        pending.timer = setTimeout(() => {
          rendererWait = null; pending.resolve({ ok: false, reason: 'renderer_speech_end_timeout' });
        }, Math.min(300000, pending.durationMs * 2 + 5000));
        return true;
      }
      if (receipt.status !== 'failed' && (receipt.status !== 'ended' || !pending.started)) return false;
      clearTimeout(pending.timer); rendererWait = null;
      pending.resolve(receipt.status === 'ended'
        ? { ok: true, audible: true, runtime: 'chromium-local-speech' }
        : { ok: false, reason: 'renderer_speech_failed' });
      return true;
    },
    stop({ reason } = {}) { killNarration(); sendToRenderer('solomon:voice:stop-narration', { reason: reason || 'stop' }); },
    pause() { sendToRenderer('solomon:voice:pause-narration', {}); },
    resume() { sendToRenderer('solomon:voice:resume-narration', {}); },
  };

  // Speaker-identification runner — computes a voiceprint on the post-clap command PCM via the
  // dedicated sidecar bridge (embed_pcm, no temp file). Absent bridge ⇒ no runner ⇒ the
  // orchestrator's speaker-consistency gate is a graceful no-op (voice still works, no rejection).
  // With owner voice installed, the SUPERVISED lane is used (lazy bridge, restart on exit, 4 s
  // per-call budget, null ⇒ embedding_unavailable). deps.getSpeakerBridge resolves the CURRENT
  // bridge per call; a bare deps.speakerBridge is the legacy arm-time capture.
  const ownerSupervisor = deps.ownerVoice?.supervisor && typeof deps.ownerVoice.supervisor.identify === 'function' ? deps.ownerVoice.supervisor : null;
  const speaker = ownerSupervisor
    ? { identify: ({ captured, utteranceId }) => ownerSupervisor.identify(captured, { utteranceId }) }
    : typeof deps.getSpeakerBridge === 'function'
      ? { identify: ({ captured }) => { const b = deps.getSpeakerBridge(); return b && typeof b.identify === 'function' ? b.identify({ captured }) : Promise.resolve(null); } }
      : deps.speakerBridge
        ? { identify: ({ captured }) => deps.speakerBridge.identify({ captured }) }
        : undefined;

  // PROGRESS while a spoken turn works (operator 2026-10-02: "too silent to know what's happening"). The
  // orchestrator asks at each beat; this answers with the newest step on the turn's feed, said once.
  const progress = {
    async synthesize({ transcript, generation, index = 0 }) {
      if (deps.getVoicePreferences?.()?.speechMuted === true) return null;
      const current = activeProgress;
      if (!current) return null;
      const line = chooseProgressLine(current.watch, current.said);
      if (!line) return null;
      current.said.add(line);
      log('[voice]', { event: 'progress_line', index, line });
      return kokoro.synthesize({ generation, request: {
        responseId: `progress:${generation}`, cueId: `progress:${generation}:${index}`, sequence: 0,
        lang: detectLang(transcript?.text || ''), text: line,
      } });
    },
  };
  const acknowledgement = {
    async synthesize({ transcript, generation }) {
      if (deps.getVoicePreferences?.()?.speechMuted === true || isSpeechMuteCommand(transcript.text, wakePhraseList(deps.wakePhrases)) || isAnswerDetailsCommand(transcript.text, wakePhraseList(deps.wakePhrases))) return null;
      const lang = detectLang(transcript.text);
      return kokoro.acknowledge({ generation, request: {
        responseId: `ack:${generation}`, cueId: `ack:${generation}`, sequence: 0, lang,
        text: lang === 'es' ? 'Déjame comprobarlo.' : 'Let me check.',
      } });
    },
  };
  return { wake, vad, stt, governedTurn, render, kokoro, playback, acknowledgement, progress, warmAll, pipeline, conversationId, ambientScopeId, ...(speaker ? { speaker } : {}) };
}
