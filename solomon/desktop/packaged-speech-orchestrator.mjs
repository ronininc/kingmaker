// The ONE authoritative packaged-speech orchestrator (mission items 2, 9, 10).
//
// It owns exactly ONE sequence across the packaged voice stages and threads them
// into a single live runtime pipeline:
//
//   STANDBY → ARMING → ARMED_LOCAL → WAKE_ACCEPTED → CAPTURING_COMMAND →
//   VAD_ACTIVE → TRANSCRIBING → TRANSCRIPT_REVIEW → SUBMITTING_GOVERNED_TURN →
//   WAITING_FOR_EVIDENCE → WAITING_FOR_RENDER_COMMIT → SYNTHESIZING → SPEAKING →
//   (INTERRUPTED) → HOT_WINDOW → ARMED_LOCAL
//
// It does NOT own governance decisions, connector execution, evidence acceptance,
// active-node authority, or approvals — those stay in the Solomon mission runtime.
// The orchestrator only sequences stages and enforces the transition/ownership/
// sequence/cancellation invariants; every stage is performed by an injected runner
// (production runners wrap the real packaged sidecars + governed HTTP path; the
// deterministic test injects the SAME orchestrator with real-sidecar-backed runners
// and a TEST_FIXTURE PCM source — the only permitted difference).
//
// Privacy: the event trace NEVER carries raw PCM or ungoverned transcript text —
// only lengths, digests, counts, and structured stage metadata.

import { createSpeakerConsistencyGate } from './speaker-consistency.mjs';
import { addressName, canonicalAddress } from './wake-keywords.mjs';
import { isAddressConfirmation, isAddressRejection } from './addressee-context.mjs';

const INCOMPLETE_TRANSCRIPT_TAIL = /\b(?:a|an|the|my|your|our|this|these|those|to|for|with|from|of|and|or|but|because|if|when|then|also|plus|is|are|was|were|be|do|does|did|can|could|would|should|will|have|has|had)\s*[,.]?$/i;
// whisper.cpp emits these stock captions when a very short/noisy window contains
// no dependable language. They are not safe semantic endpoints or reusable
// partials: accepting one turns an unfinished real command into an unrelated web
// query. A genuine courtesy can be handled after a longer, stable final pass; it
// must never be the mechanism that closes a still-active capture.
const WHISPER_FILLER_TRANSCRIPT = /^(?:thank(?:s| you)(?: very much)?|thanks for (?:watching|listening)|please subscribe|bye(?:-bye)?)[.!?,\s]*$/i;
export function isLikelyWhisperFiller(value) {
  return WHISPER_FILLER_TRANSCRIPT.test(String(value || '').trim());
}
const wordsOf = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean).join(' ');
/** Two rolling passes heard the same words (punctuation/case aside). */
function sameWords(a, b) { const x = wordsOf(a); return x.length > 0 && x === wordsOf(b); }

/**
 * SELF-ECHO PREFIX. The hot window opens ~1 s after Solomon stops talking; a room speaker's tail of that
 * line can lead the next capture. Live 2026-10-02: "No execution was performed. Yeah, Solomon, this was
 * a research request." — Solomon's own sentence became the head of the operator's answer, and the search
 * ran on it. The whole-utterance self-echo drop needs an enrolled voice and cannot cut a leading
 * fragment. This strips a leading run of >= 3 words that Solomon just said, verbatim and in order.
 * Returns the remaining text ('' when the whole capture was the echo).
 */
export function stripEchoedNarrationPrefix(text, narration) {
  const raw = String(text || '').trim();
  const said = wordsOf(narration).split(' ').filter(Boolean);
  if (!raw || said.length < 3) return raw;
  const tokens = raw.split(/\s+/);
  const norm = tokens.map((t) => wordsOf(t));
  const saidLine = ` ${said.join(' ')} `;
  let cut = 0;
  for (let k = Math.min(tokens.length, said.length); k >= 3; k -= 1) {
    const head = norm.slice(0, k).filter(Boolean);
    if (head.length >= 3 && saidLine.includes(` ${head.join(' ')} `)) { cut = k; break; }
  }
  if (!cut) return raw;
  return tokens.slice(cut).join(' ').replace(/^[\s,.;:!?-]+/, '').trim();
}

export function isCompleteTranscriptCandidate(value) {
  const text = String(value || '').trim();
  return text.length > 0 && !isLikelyWhisperFiller(text) && !INCOMPLETE_TRANSCRIPT_TAIL.test(text);
}

export const ORCHESTRATOR_STATES = /** @type {const} */ ([
  'STANDBY', 'ARMING', 'ARMED_LOCAL', 'WAKE_ACCEPTED', 'CAPTURING_COMMAND',
  'VAD_ACTIVE', 'TRANSCRIBING', 'TRANSCRIPT_REVIEW', 'SUBMITTING_GOVERNED_TURN',
  'ACKNOWLEDGING', 'WAITING_FOR_EVIDENCE', 'WAITING_FOR_RENDER_COMMIT', 'SYNTHESIZING', 'SPEAKING',
  'INTERRUPTED', 'HOT_WINDOW', 'DEGRADED', 'ERROR',
]);

// The concerns the orchestrator owns at the main-process supervision boundary.
// Exactly one owner each — a second registration is rejected (never transferred).
export const ORCHESTRATOR_OWNER_KINDS = /** @type {const} */ ([
  'wake-detector', 'vad', 'stt-submission', 'transcript-review', 'narration', 'barge-in', 'command-environment',
]);

// Legal forward transitions. DEGRADED/ERROR are reachable from ANY state (failure
// escapes), and STANDBY is reachable from DEGRADED/ERROR (recovery), handled below.
const TRANSITIONS = {
  STANDBY: ['ARMING'],
  ARMING: ['ARMED_LOCAL', 'STANDBY'],
  // → TRANSCRIPT_REVIEW: a held "Did you mean me?" utterance the operator confirmed on screen.
  ARMED_LOCAL: ['WAKE_ACCEPTED', 'STANDBY', 'TRANSCRIPT_REVIEW'],
  WAKE_ACCEPTED: ['CAPTURING_COMMAND', 'ARMED_LOCAL'],
  CAPTURING_COMMAND: ['VAD_ACTIVE', 'ARMED_LOCAL'],
  VAD_ACTIVE: ['TRANSCRIBING', 'ARMED_LOCAL', 'HOT_WINDOW'],
  // → HOT_WINDOW: the words were not meant for Solomon; the open follow-up window resumes.
  TRANSCRIBING: ['TRANSCRIPT_REVIEW', 'ARMED_LOCAL', 'HOT_WINDOW'],
  TRANSCRIPT_REVIEW: ['SUBMITTING_GOVERNED_TURN', 'ARMED_LOCAL'],
  SUBMITTING_GOVERNED_TURN: ['ACKNOWLEDGING', 'WAITING_FOR_EVIDENCE', 'ARMED_LOCAL'],
  ACKNOWLEDGING: ['SUBMITTING_GOVERNED_TURN', 'INTERRUPTED'],
  WAITING_FOR_EVIDENCE: ['WAITING_FOR_RENDER_COMMIT', 'INTERRUPTED'],
  WAITING_FOR_RENDER_COMMIT: ['SYNTHESIZING', 'INTERRUPTED'],
  // SYNTHESIZING → ARMED_LOCAL: a reply that could not be VOICED (every cue's synthesis failed) is shown as
  // text and the ear stays armed — it is not a broken pipeline (2026-09-28: one no_narration turn parked the
  // session in DEGRADED for ~1.5 h until a manual re-arm).
  SYNTHESIZING: ['SPEAKING', 'INTERRUPTED', 'ARMED_LOCAL'],
  SPEAKING: ['HOT_WINDOW', 'ARMED_LOCAL', 'INTERRUPTED'],
  INTERRUPTED: ['HOT_WINDOW', 'ARMED_LOCAL'],
  HOT_WINDOW: ['WAKE_ACCEPTED', 'ARMED_LOCAL', 'TRANSCRIPT_REVIEW'],
  DEGRADED: ['ARMING', 'STANDBY', 'ARMED_LOCAL'],
  ERROR: ['STANDBY'],
};

// A conversation is under way in these states; leaving one for ARMED_LOCAL ends it (the voice pipeline's 'idle').
const CONVERSATION_STATES = new Set([
  'WAKE_ACCEPTED', 'CAPTURING_COMMAND', 'VAD_ACTIVE', 'TRANSCRIBING', 'TRANSCRIPT_REVIEW', 'SUBMITTING_GOVERNED_TURN',
  'SYNTHESIZING', 'SPEAKING', 'INTERRUPTED', 'HOT_WINDOW',
]);

// States in which Solomon is audible, so a wake heard here MIGHT be its own voice.
// It is no longer blanket-suppressed — see onWakeEvent.
const SELF_TRIGGER_SUPPRESSED_STATES = new Set(['ACKNOWLEDGING', 'SYNTHESIZING', 'SPEAKING']);

/** Every wake phrase that means "stop talking", not "start listening". */
const INTERRUPT_PHRASES = new Set(['solomon_stop', 'solomon_go_quiet']);

// AGNOSTIC SESSION DISMISS (#15) — spoken phrases that END an open follow-up session and return the
// mic to requiring a fresh wake word. Identity-agnostic on purpose (no "Solomon" required): the
// operator closes the session with any of these. Only consulted in open-session mode.
// The dismiss must BE the utterance, not merely appear inside it. Anchored to the WHOLE utterance,
// allowing only leading/trailing courtesy words and punctuation around the core phrase. Without this
// anchoring a command that happens to contain completion language — "I'm done with the analysis, now
// open the dashboard" — would wrongly end the session on the embedded "I'm done".
const DISMISS_CORE = "(?:that'?s all(?: for now)?|that (?:is|will) be all|we'?re (?:done|finished)|i'?m (?:done|finished)|session (?:over|complete|closed|ended?)|end (?:the |this )?session|you'?re dismissed|you are dismissed|dismissed|good ?bye(?: solomon)?|stand down)";
// Courtesy/filler words that may surround the dismiss without changing that it IS a dismiss.
const DISMISS_POLITE = "(?:ok(?:ay)?|alright|all right|so|well|now|please|thanks|thank you|hey|yeah|yep|solomon|and)";
const DISMISS_SEP = "[\\s.,;!?-]+";
const DISMISS_RE = new RegExp(`^[\\s.,]*(?:${DISMISS_POLITE}${DISMISS_SEP})*${DISMISS_CORE}(?:${DISMISS_SEP}${DISMISS_POLITE})*[\\s.,!?]*$`, 'i');
export function matchesVoiceDismiss(text, wakePhrase) {
  // "That's all, Jarvis" / "goodbye Jarvis": his custom name reads as "solomon" wherever it sits — safe here,
  // because the WHOLE utterance must still be a dismissal.
  const name = addressName(wakePhrase);
  const said = String(text || '').toLowerCase().trim();
  const t = name === 'solomon' ? said : said.replace(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}\\b`, 'g'), 'solomon');
  return DISMISS_RE.test(t);
}

/**
 * Resolve the personality profile a spoken narration cue is synthesized under.
 *
 * A governed turn ALWAYS threads the operator's saved personality settings into the turn context
 * (main.mjs → runCommandTurn `context.personalityProfile = voicePresentationPreferences.personalitySettings`,
 * which post-sanitize is always a live private-operator profile — offensiveLevel defaults to 35, never
 * "professional"). So for any ordinary operator turn this returns that real profile object unchanged.
 *
 * The bare string `'professional'` is a LAST-RESORT neutral, reached ONLY when a cue is synthesized
 * with no profile in context at all. It must never stand in for a turn that DID carry a profile —
 * that would be the silent Professional reset this P0 forbids. Centralized here (was duplicated inline
 * at both synth sites) so the fallback lives in exactly one place and the invariant is testable:
 * tests/voice-narration-personality asserts a threaded profile is honored and never downgraded.
 *
 * Behaviour-identical to the previous `context.personalityProfile || 'professional'`; this only names
 * the rule and gives it a single home + a regression guard.
 */
export function resolveNarrationPersonality(context) {
  const profile = context && context.personalityProfile;
  return profile ? profile : 'professional';
}

/**
 * Could Solomon itself have just said this wake phrase?
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 *
 * Anyone must be able to interrupt Solomon by name — the merchant mid-service, a
 * colleague leaning into a project. Interrupting is not committing: the authority
 * to COMMIT anything is the separate owner gate (desktop/owner-voice/owner-voice-gate.mjs,
 * attested per utterance and re-checked by the server's PrincipalVerifier), not here.
 *
 * The reason that was not already true is self-trigger: Kokoro plays through
 * afplay, past an echo canceller with no reference for it, so Solomon hears
 * itself. The old defence was to suppress EVERY wake while speaking, which
 * bought self-trigger immunity at the price of nobody being able to barge in by
 * name at all.
 *
 * This replaces the blanket rule with a targeted, deterministic one: Solomon
 * knows the exact words it is speaking right now, so it can ask whether the
 * phrase it just heard is in them. That check costs no model, no embedding and
 * no latency — and barge-in latency is the whole feature, so nothing that adds
 * milliseconds belongs on this path.
 *
 * The speaker registry is the BACKSTOP rather than the primary: it identifies
 * Solomon's own voice downstream, but only after the interrupt has already
 * stopped playback. A self-trigger that slips past this check therefore costs a
 * truncated sentence, which is recoverable — where a missed human interrupt is
 * the thing that makes people stop trying.
 */
/**
 * Did this wake arrive from Solomon's OWN playback rather than a microphone?
 *
 * The wake detector tags each event with where the audio came from. When it says
 * playback, that is definitive and outranks anything inferred from the words —
 * a source label is a fact, and matching the cue text is an inference.
 *
 * Absent or 'microphone' means a real room, so the barge-in path runs. Missing
 * the tag therefore fails toward LETTING PEOPLE INTERRUPT, which is the right
 * direction: a self-trigger costs a truncated sentence, a missed interrupt costs
 * the operator's trust in the feature.
 */
function fromOwnPlayback(audioSource) {
  return /tts|playback|narration|synth|loopback/i.test(String(audioSource ?? ''));
}

export function phraseIsInOwnSpeech(phraseId, spokenText, wakeName) {
  const said = String(spokenText ?? '').toLowerCase();
  if (!said) return false;
  // The detector listens for the BARE custom name (wake-keywords: buildWakeKeywordLines), whatever the phrase
  // id says ("hey_solomon"), so what can echo back out of Solomon's own line is that name. A line that says his
  // own name cannot wake him; a line that does not leaves the name free to interrupt. (With the acoustic
  // barge-in off by default, the cost is that the name does not cut him off during a line that says it.)
  const name = String(wakeName ?? '').toLowerCase().trim();
  if (name) return new RegExp(`(?:^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'u').test(said);
  const words = String(phraseId ?? '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  return Boolean(words) && said.includes(words);
}

function nowFallback() { return 0; }

// KILL-SWITCH UTTERANCE (contract cs-v2 B4 parseControlCommand → STAND_DOWN). Mirrored here because
// the desktop cannot import the server's TypeScript contract; tests/orchestrator-owner-gate pins this
// against the contract's parseControlCommand over a corpus. Used ONLY so that enrollment mode can never
// swallow a spoken stand-down (C6: anyone can disarm with a turn). It grants nothing: the utterance is
// submitted as an ordinary turn and the server decides.
// INTERRUPT BY NAME, THEN "STOP" (operator, 2026-10-01: "fix the wake word and barge-in"). The wake keyword is
// the bare name, so "Solomon" alone — or "Hey Solomon" — wakes him, and saying it while he talks IS the barge-in
// (onWakeEvent: anyone may interrupt by name). A spoken "stop" / "go quiet" / "never mind" right after it is the
// operator ending that, not a question: it ends the turn instead of being submitted as research.
// "Cancel" and "never mind" are NOT here: the server reads them as declining a pending proposal (a delegation,
// an outgoing message, a showcase), so swallowing them on the device left that proposal armed for a later "yes".
export function isInterruptOnlyUtterance(text, wakePhrase) {
  const t = canonicalAddress(String(text ?? ''), wakePhrase).normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|ok|okay)\s+)?solomon\s*/, '');
  return /^(?:stop(?: talking)?|go quiet|be quiet|quiet|hush|shut up|that's enough|enough|okay stop|ok stop)(?: now| please)?$/.test(t);
}

export function isStandDownUtterance(text, wakePhrase) {
  const t = canonicalAddress(String(text ?? ''), wakePhrase).normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|ok|okay)\s+)?solomon\s+/, '');
  return /^(?:stand down|stop everything|emergency stop|kill switch|disarm(?: yourself| device control)?)(?: now| please)?$/.test(t);
}

// ~1.5 s of 30 ms frames: the wake-boundary onset a spoken wake keeps from the pre-roll (the final
// pass and the rolling pass use the same number, so both transcribe the same audio).
const WAKE_ONSET_FRAMES = 50;

// How long a "Did you mean me?" stays answerable (spoken "yes" / the on-screen button).
const ADDRESS_CHECK_TTL_MS = 20000;
// After an uncertain or not-addressed utterance with no open follow-up window, keep a short
// one so a spoken "yes" can answer the on-screen question without the name.
const ADDRESS_CHECK_LISTEN_MS = 12000;
// A different voice heard within this window means "other people are here".
const OTHER_VOICES_WINDOW_MS = 60000;
// A NAME CALLED WHILE THE LAST UTTERANCE IS STILL BEING DECIDED. The wake detector keeps running
// while a capture is transcribed and its owner/speaker/addressee checks settle (seconds on an 8 GB
// box), but only ARMED_LOCAL / HOT_WINDOW can open a capture, so "Solomon, what are you doing right
// now" said then was rejected (not_armed:TRANSCRIBING) and the words that followed reached the next
// capture without the name — and were dropped as not addressed (live 2026-10-05, turns 2–6). The
// wake is now DEFERRED: the newest utterance is the command. It applies to the first capture opened
// after it, and is honoured for this long.
export const DEFERRED_WAKE_STATES = Object.freeze(new Set(['CAPTURING_COMMAND', 'VAD_ACTIVE', 'TRANSCRIBING', 'TRANSCRIPT_REVIEW']));
export const DEFERRED_WAKE_MAX_AGE_MS = 15000;
// When the decided turn hands back the mic, keep listening at least this long without a wake so
// the newest utterance can be captured (a plain ARMED_LOCAL would need the name a second time).
const DEFERRED_WAKE_LISTEN_MS = 10000;

export class PackagedSpeechOrchestrator {
  /**
   * @param {object} deps
   * @param {object} deps.runners - { wake, vad, stt, governedTurn, render, kokoro, playback }
   * @param {() => number} [deps.clock] - monotonic ms source (injectable for tests)
   * @param {(event: object) => void} [deps.onEvent] - structured trace sink (no PCM/transcript text)
   * @param {(kind: string, id: string) => { granted: boolean, release: () => void }} [deps.registerOwner]
   * @param {object} [deps.config] - { followUpWindowSeconds, sourceClassification, maxUtteranceMs, preRollMaxFrames, speakerIsolationRequired }
   */
  constructor(deps) {
    if (!deps || !deps.runners) throw new Error('PackagedSpeechOrchestrator requires runners');
    this.runners = deps.runners;
    this.clock = deps.clock || nowFallback;
    this.onEvent = deps.onEvent || (() => {});
    this.registerOwner = deps.registerOwner || (() => ({ granted: true, release: () => {} }));
    // The operator's custom wake phrase ("Hey Jarvis"): his name for the stop / stand-down / own-speech checks.
    this.wakePhrase = typeof deps.wakePhrase === 'function' ? deps.wakePhrase : () => '';
    const cfg = deps.config || {};
    this.config = {
      followUpWindowSeconds: clampFollowUp(cfg.followUpWindowSeconds ?? 12),
      sourceClassification: cfg.sourceClassification === 'TEST_FIXTURE' ? 'TEST_FIXTURE' : 'LIVE_MICROPHONE',
      // Keep this aligned with the live capture ceiling. End-of-speech normally
      // closes much earlier; this is only protection against an endless stream.
      maxUtteranceMs: cfg.maxUtteranceMs ?? 60000,
      // Hot-window speech begins before the detector has accumulated enough
      // frames to open the turn. Preserve ~3 seconds so a full opening clause is
      // available to onset merge instead of starting the transcript mid-thought.
      preRollMaxFrames: cfg.preRollMaxFrames ?? 100,
      speakerIsolationRequired: cfg.speakerIsolationRequired === true,
      // OPEN FOLLOW-UP SESSION (#15): when true, after Solomon answers the session STAYS listening for
      // follow-ups (no re-wake) until an agnostic dismiss ("that's all", "you're dismissed") or a safety
      // cap, instead of the short silence-expiry window. Default OFF — the existing hot window stands, so
      // this changes nothing until the operator opts in.
      openSessionUntilDismiss: cfg.openSessionUntilDismiss === true,
      openSessionMaxSeconds: Math.min(1800, Math.max(30, Math.round(Number(cfg.openSessionMaxSeconds) || 600))),
      // Spoken progress while a governed answer is being worked (awaitGovernedWithProgress).
      progressFirstMs: Math.max(0, Number(cfg.progressFirstMs ?? 6000)),
      progressEveryMs: Math.max(0, Number(cfg.progressEveryMs ?? 15000)),
      progressMaxLines: Math.max(0, Math.min(4, Math.round(Number(cfg.progressMaxLines ?? 2)))),
    };
    // Session speaker-consistency gate — rejects unrelated voices / TV speech within a session.
    // ROUTING isolation only; commit authority is the separate owner gate below. Injectable for tests.
    this.speakerGate = deps.speakerGate || createSpeakerConsistencyGate({
      ...(cfg.speakerGate || {}),
      missingEmbeddingPolicy: cfg.speakerIsolationRequired === true ? 'reject' : cfg.speakerGate?.missingEmbeddingPolicy,
    });
    this.voiceRegistry = deps.voiceRegistry || null;
    // ADDRESSEE CHECK (desktop/addressee-context.mjs): "was that said TO me?" — decided from the
    // words (name called vs talked about), the exchange (did Solomon just speak?), attention and
    // voice. Injected by main as { decide(input), context?(), onAsk?(check), onResolved?(info) };
    // absent ⇒ every transcript proceeds exactly as before.
    this.addressee = deps.addressee || null;
    this.lastSpokeEndedAtMs = null;  // when Solomon last finished (or was cut off) speaking
    this.lastSpokenText = '';        // what he said last (a question invites a bare answer)
    this.lastForeignVoiceAtMs = null; // last time a voice other than this session's was heard
    this.pendingAddressCheck = null; // { id, transcript, context, expiresAtMs }
    this.resumeHotWindowDeadlineMs = null; // the follow-up deadline a capture suspended
    this.turnOpenedBy = null;        // 'clap' | 'hot_window' | 'deferred_wake' | wake audioSource — the addressee trigger
    this.deferredWake = null;        // { phraseId, atMs } — a name heard while the last utterance was being decided
    // OWNER VOICE (WP6, desktop/owner-voice/install.mjs → installOwnerVoice()). Supplies the per-
    // utterance owner decision (gate.evaluate), the supervised speaker lane (supervisor.identify) and
    // enrollment-mode sampling. Absent ⇒ every utterance is decided `embedding_unavailable`: no voice
    // can be attested as the owner, so the server treats all voice as unverified (fail closed).
    this.ownerVoice = deps.ownerVoice || null;

    this.state = 'STANDBY';
    this.seq = 0;               // monotonic runtime sequence for emitted events
    this.generation = 0;        // bumped on cancel/interrupt/supersede; stale results rejected
    this.voiceSessionId = null;
    this.audioSessionId = null;
    this.missionId = null;
    this.correlationId = null;
    this.responseId = null;
    this.hotWindowDeadlineMs = null;
    this.lastInboundSeq = {};   // per-stream monotonic guard
    this.preRoll = [];          // bounded in-memory pre-roll (Float32 frames)
    // TRUE when any frame now in the pre-roll was buffered while Solomon was
    // audible. Carried into the speaker gate so a session can never enroll the
    // assistant's own voice as the addressed speaker. See speaker-consistency.mjs.
    this.preRollDuringNarration = false;
    this.preRollCleanFramesSinceNarration = 0;
    // The words Solomon is speaking RIGHT NOW. Read by the wake path to tell its
    // own voice from a person's without a model or a millisecond of latency.
    this.speakingCueText = '';
    // The words Solomon last finished saying (and when) — the next capture's echo-prefix strip.
    this.lastNarrationText = '';
    this.lastNarrationGen = null;
    this.lastNarrationEndedAtMs = null;
    this.captured = [];         // captured command frames (post-wake)
    this.grants = [];
    this.trace = [];            // full event trace (proof bundle)
    this.lastPacket = null;     // preserved on interrupt
    this.lastAcks = null;
    this.lastAcksResponseId = null; // responseId the current lastAcks belong to (prevents cross-turn leak)
    this.counters = { pcmToWake: 0, pcmToVad: 0, wakeAccepted: 0, selfTriggerSuppressed: 0, staleRejected: 0, interrupts: 0 };
    this.tempArtifacts = new Set(); // temp files the runners created (cleanup tracking)
    this.playbackStartedAtMs = null;
    this.playbackCueDurationMs = null;
    this.partialTranscriptPromise = null;
    this.partialTranscriptText = '';
    this.partialTranscriptUpdatedAtMs = 0;
    this.partialPassesSinceChange = 0;
    // The exact PCM frames (by identity) the pass that produced partialTranscriptText transcribed.
    // A rolling partial may become the turn's transcript — and the owner attestation is minted over
    // that text — only when every one of these frames is in the audio the owner gate embedded.
    this.partialTranscriptFrames = null;
    // How many pre-roll frames the rolling pass prepends: the same onset the final pass uses. A spoken
    // wake keeps the last ~1.5 s (the command can overlap detector acceptance); push-to-talk keeps none
    // (the press opens the capture, and its final pass transcribes post-press audio only).
    this.interimOnsetFrames = WAKE_ONSET_FRAMES;
  }

  // --- introspection ---------------------------------------------------------
  get current() { return this.state; }

  snapshot() {
    return {
      state: this.state, seq: this.seq, generation: this.generation,
      voiceSessionId: this.voiceSessionId, audioSessionId: this.audioSessionId,
      missionId: this.missionId, responseId: this.responseId,
      hotWindowDeadlineMs: this.hotWindowDeadlineMs,
      preRollFrames: this.preRoll.length, capturedFrames: this.captured.length,
      counters: { ...this.counters },
      ownerCounts: this.ownerCounts(),
      sourceClassification: this.config.sourceClassification,
      speakerIsolationRequired: this.config.speakerIsolationRequired,
    };
  }

  ownerCounts() {
    const counts = {};
    for (const k of ORCHESTRATOR_OWNER_KINDS) counts[k] = 0;
    for (const g of this.grants) if (g.granted) counts[g.kind] = (counts[g.kind] || 0) + 1;
    return counts;
  }

  getTrace() { return this.trace.slice(); }

  // --- envelope construction + validation ------------------------------------
  envelope(stage, extra = {}) {
    this.seq += 1;
    return {
      voiceSessionId: this.voiceSessionId,
      audioSessionId: this.audioSessionId,
      missionId: this.missionId,
      sequence: this.seq,
      generation: this.generation,
      timestamp: this.clock(),
      stage,
      correlationId: this.correlationId,
      ...extra,
    };
  }

  emit(type, stage, detail = {}) {
    const ev = { type, ...this.envelope(stage, detail), state: this.state };
    this.trace.push(ev);
    try { this.onEvent(ev); } catch { /* trace sink must never break the pipeline */ }
    return ev;
  }

  /**
   * Validate an INBOUND stage result/event against session, generation, and
   * per-stream monotonic sequence. Returns { ok, reason }.
   */
  validateInbound(evt, streamKey) {
    if (!evt || typeof evt !== 'object') return { ok: false, reason: 'malformed' };
    if (this.voiceSessionId && evt.voiceSessionId && evt.voiceSessionId !== this.voiceSessionId) return { ok: false, reason: 'wrong_voice_session' };
    if (this.audioSessionId && evt.audioSessionId && evt.audioSessionId !== this.audioSessionId) return { ok: false, reason: 'wrong_audio_session' };
    if (typeof evt.generation === 'number' && evt.generation !== this.generation) return { ok: false, reason: 'superseded_generation' };
    if (typeof evt.sequence === 'number') {
      const last = this.lastInboundSeq[streamKey] ?? 0;
      if (evt.sequence <= last) return { ok: false, reason: 'stale_or_duplicate_sequence' };
      this.lastInboundSeq[streamKey] = evt.sequence;
    }
    return { ok: true, reason: 'ok' };
  }

  // --- voice pipeline (desktop/voice-pipeline.mjs) ----------------------------
  /** A hot window or an open session follows an answer: the next utterance needs the same reasoning model. */
  conversationContinuesAfterAnswer() {
    return this.config.followUpWindowSeconds > 0 || this.config.openSessionUntilDismiss === true;
  }

  /**
   * Report a stage boundary to the injected voice pipeline ('transcribed' | 'answered' | 'spoken' | 'idle'), which
   * releases the stage just finished when its mode says so (strict: always; adaptive: under memory pressure).
   * No pipeline runner → a no-op, so every existing caller is unchanged. Never throws, never fails a turn.
   * `wait` holds the turn until the release has been asked (the pipeline bounds that itself).
   */
  pipelineStage(boundary, gen, { wait = false, detail = {} } = {}) {
    const pipeline = this.runners.pipeline;
    if (!pipeline || typeof pipeline.stageDone !== 'function') return Promise.resolve(null);
    const job = Promise.resolve()
      .then(() => pipeline.stageDone(boundary, { ...detail, generation: gen }))
      .then((r) => {
        // `releaseReason`, not `reason`: the per-turn recorder reads an event's `reason` as the turn's last reason.
        if (r && r.release) this.emit('pipeline.stage_release', this.state, { boundary, stage: r.release, mode: r.mode, releaseReason: r.reason, released: r.released === true });
        return r;
      })
      .catch(() => null);
    return wait ? job : Promise.resolve(null);
  }

  // --- transition core -------------------------------------------------------
  canTransition(to) {
    if (to === 'DEGRADED' || to === 'ERROR') return true; // failure escapes from any state
    return (TRANSITIONS[this.state] || []).includes(to);
  }

  transition(to, reason, detail = {}) {
    if (this.state === to) return true;
    if (!this.canTransition(to)) {
      this.emit('transition.rejected', to, { from: this.state, to, reason: `illegal_transition:${reason}` });
      return false;
    }
    const from = this.state;
    this.state = to;
    this.emit('transition', to, { from, to, reason, ...detail });
    // The conversation is over (the hot window / open session closed, or an answer ended with no follow-up):
    // the reasoning model the pipeline held for it may go now (voice-pipeline.mjs 'idle'; a no-op when nothing
    // was held or there is no pipeline runner).
    if (to === 'ARMED_LOCAL' && CONVERSATION_STATES.has(from)) void this.pipelineStage('idle', this.generation);
    return true;
  }

  fail(kind, reason) {
    this.generation += 1; // supersede any in-flight stage work
    // Silence any playing narration on failure — symmetric with interrupt/suspend/
    // dispose. Otherwise a turn that fails mid-answer leaves a voice playing with no
    // owner to stop it, which reads as a stale loop.
    try { this.runners.playback.stop({ reason: `fail:${reason}` }); } catch { /* nothing to stop */ }
    this.zeroizeAudio();
    this.transition(kind === 'error' ? 'ERROR' : 'DEGRADED', reason);
  }

  // --- lifecycle -------------------------------------------------------------
  /**
   * Arm the pipeline: STANDBY→ARMING→ARMED_LOCAL once the packaged wake runtime is
   * ready. Claims the single-owner concerns. Never arms from model existence alone —
   * the wake runner must report ready.
   */
  async arm({ voiceSessionId, audioSessionId, missionId = null, correlationId = null } = {}) {
    if (this.state !== 'STANDBY' && this.state !== 'DEGRADED') {
      this.emit('arm.rejected', 'ARMING', { reason: `not_armable_from:${this.state}` });
      return false;
    }
    this.voiceSessionId = voiceSessionId || this.voiceSessionId;
    this.audioSessionId = audioSessionId || this.audioSessionId;
    this.missionId = missionId;
    this.correlationId = correlationId || `corr:${voiceSessionId}`;
    // Claim single-owner concerns (fail closed on any duplicate).
    for (const kind of ORCHESTRATOR_OWNER_KINDS) {
      const g = this.registerOwner(kind, `orchestrator:${this.voiceSessionId}`);
      if (!g.granted) { this.emit('owner.duplicate_rejected', 'ARMING', { kind }); this.releaseOwners(); this.fail('degraded', `duplicate_owner:${kind}`); return false; }
      this.grants.push({ kind, granted: true, release: g.release });
    }
    this.transition('ARMING', 'arm_requested');
    const ready = await this.runners.wake.start({ voiceSessionId: this.voiceSessionId, audioSessionId: this.audioSessionId });
    if (!ready || ready.ok === false) { this.fail('degraded', 'wake_runtime_unavailable'); return false; }
    this.emit('wake.ready', 'ARMING', { detectorReady: true });
    this.transition('ARMED_LOCAL', 'wake_proof');
    return true;
  }

  releaseOwners() { for (const g of this.grants) { try { g.release(); } catch { /* */ } g.granted = false; } this.grants = []; }

  zeroizeAudio() {
    this.preRollDuringNarration = false;
    this.preRollCleanFramesSinceNarration = 0;
    this.captureDuringNarration = false;
    this.speakingCueText = '';
    for (const f of this.preRoll) if (f && f.fill) f.fill(0);
    for (const f of this.captured) if (f && f.fill) f.fill(0);
    this.preRoll = [];
    this.captured = [];
    // The frames are gone, so no rolling partial can be shown to cover this turn's audio any more
    // (and the zero-filled frames are not kept alive by the reference).
    this.partialTranscriptFrames = null;
  }

  // --- physical PCM ingress --------------------------------------------------
  /**
   * Route ONE canonical PCM frame. Before wake: only the bounded pre-roll + the
   * wake detector see it (no VAD/STT/transcript/network/persistence). After wake:
   * the same stream feeds VAD. `frame` is a Float32Array (mono, 16k).
   */
  ingestPcm(frame) {
    // Pre-wake: only the bounded pre-roll + the wake detector see the frame.
    if (this.state === 'ARMED_LOCAL' || this.state === 'HOT_WINDOW') {
      this.preRoll.push(frame);
      while (this.preRoll.length > this.config.preRollMaxFrames) this.preRoll.shift();
      // Once a complete pre-roll window of clean microphone frames has replaced
      // the frames captured during Solomon's narration, the next speaker sample
      // is safe to enroll. The old sticky boolean survived indefinitely and
      // rejected a valid follow-up even five seconds after playback had ended.
      if (this.preRollDuringNarration) {
        this.preRollCleanFramesSinceNarration += 1;
        if (this.preRollCleanFramesSinceNarration >= this.config.preRollMaxFrames) {
          this.preRollDuringNarration = false;
          this.preRollCleanFramesSinceNarration = 0;
        }
      }
      this.counters.pcmToWake += 1;
      this.runners.wake.pushPcm(frame);
      return 'wake';
    }
    // Post-wake (command begun): the SAME stream feeds capture/VAD — no mic reopen.
    if (this.state === 'WAKE_ACCEPTED' || this.state === 'CAPTURING_COMMAND' || this.state === 'VAD_ACTIVE') {
      this.captured.push(frame);
      this.counters.pcmToVad += 1;
      this.runners.vad.pushPcm(frame);
      return 'vad';
    }
    // While Solomon is composing/speaking, the operator's voice is INGESTED as
    // context, not discarded: the bounded pre-roll keeps rolling so a barge-in
    // command's first words are already in hand when the interrupt fires.
    if (this.state === 'ACKNOWLEDGING' || this.state === 'SYNTHESIZING' || this.state === 'SPEAKING' || this.state === 'INTERRUPTED') {
      this.preRoll.push(frame);
      // Solomon was audible while this frame was captured. INTERRUPTED counts:
      // afplay is SIGKILLed but the room's reverberant tail is still arriving.
      this.preRollDuringNarration = true;
      this.preRollCleanFramesSinceNarration = 0;
      while (this.preRoll.length > this.config.preRollMaxFrames) this.preRoll.shift();
      return 'context';
    }
    // While Solomon is THINKING (transcribing → submitting the governed turn → awaiting evidence/render),
    // it is not yet speaking, but the OPERATOR may still be talking — continuing the request, adding a
    // detail, or correcting it. Previously these states fell through to 'ignored' and the mic went DEAF the
    // instant speculative "thinking"/evidence activation began, so a continued utterance was discarded until
    // the post-answer HOT_WINDOW — the operator's real "it activated evidence before I was done and did NOT
    // keep listening." Keep the mic LISTENING: roll these frames into the bounded pre-roll (NO narration
    // flag — Solomon is silent here, unlike SYNTHESIZING/SPEAKING) so the continued words are already in hand
    // when HOT_WINDOW opens or a barge-in interrupt fires, instead of being dropped.
    if (
      this.state === 'TRANSCRIBING' || this.state === 'SUBMITTING_GOVERNED_TURN'
      || this.state === 'WAITING_FOR_EVIDENCE' || this.state === 'WAITING_FOR_RENDER_COMMIT'
    ) {
      this.preRoll.push(frame);
      while (this.preRoll.length > this.config.preRollMaxFrames) this.preRoll.shift();
      return 'context';
    }
    return 'ignored';
  }

  // --- wake acceptance -------------------------------------------------------
  /**
   * Handle a wake event from the packaged detector. `evt` carries phraseId +
   * audioSource. Ordinary "Hey Solomon" during SPEAKING/SYNTHESIZING is suppressed
   * (self-trigger). "Solomon stop" is routed to interrupt regardless.
   */
  onWakeEvent(evt) {
    const v = this.validateInbound(evt, 'wake');
    if (!v.ok) { this.counters.staleRejected += 1; this.emit('wake.rejected', this.state, { reason: v.reason }); return false; }
    const phrase = evt.phraseId || evt.phrase;
    // "Stop" and "go quiet" are interrupts in any state. solomon_go_quiet was
    // previously not routed here at all, so the phrase existed in the detector's
    // keyword list and did nothing — a wake word that is trained, shipped, and
    // silently inert.
    if (INTERRUPT_PHRASES.has(phrase) || evt.action === 'stop_narration') {
      return this.requestInterrupt(evt);
    }

    if (SELF_TRIGGER_SUPPRESSED_STATES.has(this.state)) {
      // ANYONE MAY INTERRUPT SOLOMON BY NAME. Suppress only when the wake is
      // demonstrably Solomon's own, rather than suppressing everyone because it
      // might be.
      //
      // Two independent signals, either of which settles it:
      //   audioSource   the detector says this audio came from playback, not a
      //                 microphone. Authoritative when present — a source label
      //                 beats any inference drawn from the words.
      //   own speech    the phrase appears in the cue Solomon is speaking now.
      if (fromOwnPlayback(evt.audioSource) || phraseIsInOwnSpeech(phrase, this.speakingCueText, addressName(this.wakePhrase()))) {
        this.counters.selfTriggerSuppressed += 1;
        this.emit('wake.self_trigger_suppressed', this.state, {
          phraseId: phrase, audioSource: evt.audioSource || 'unknown', matchedOwnSpeech: true,
        });
        return false;
      }
      // A human said Solomon's name while it was talking. That is a barge-in,
      // and it is honoured for a registered person and an unrecognised one
      // alike: anyone may interrupt and talk. The downstream gates still drop
      // the turn if the voice turns out to be Solomon's own, and a barge-in can
      // never authorize a commit (the owner gate marks it captured_during_narration).
      this.counters.bargeInByName = (this.counters.bargeInByName ?? 0) + 1;
      this.emit('wake.barge_in', this.state, { phraseId: phrase, audioSource: evt.audioSource || 'unknown' });
      return this.requestInterrupt(evt);
    }
    if (this.state === 'DEGRADED') {
      // SELF-RECOVERY: live-watch showed one failed turn (a synth timeout) parking the
      // orchestrator in DEGRADED where every subsequent wake was rejected — voice
      // stayed bricked until a manual re-arm. The wake sidecar is still armed and
      // delivering events, so a fresh summon IS the recovery gesture: return to
      // ARMED_LOCAL and accept the wake like normal.
      this.emit('wake.recovered', 'DEGRADED', { phraseId: phrase });
      this.transition('ARMED_LOCAL', 'wake_recovery');
    }
    if (this.state === 'HOT_WINDOW') {
      // Follow-up capture without a new wake word: reuse the absorb path.
      // SILENCE THE STALE TAIL. Main can leave SPEAKING before the renderer's
      // window.speechSynthesis actually finishes (playback resolves on a duration
      // ESTIMATE), so a follow-up here would speak OVER the still-playing prior
      // answer. playback.stop() sends stop-narration → the renderer cancels; it is a
      // no-op when nothing is playing.
      try { this.runners.playback.stop({ reason: 'new-turn-supersede' }); } catch { /* nothing to stop */ }
      this.resumeHotWindowDeadlineMs = this.hotWindowDeadlineMs;
      this.hotWindowDeadlineMs = null;
    } else if (this.state !== 'ARMED_LOCAL') {
      // Mid-decision: remember the name (DEFERRED_WAKE_STATES) so the operator's NEXT words count as
      // called, instead of throwing the call away. Any other busy state rejects exactly as before.
      const deferred = DEFERRED_WAKE_STATES.has(this.state);
      if (deferred) this.deferredWake = { phraseId: phrase, atMs: this.clock() };
      this.emit('wake.rejected', this.state, { reason: `not_armed:${this.state}`, phraseId: phrase, ...(deferred ? { deferred: true } : {}) });
      return false;
    }
    this.counters.wakeAccepted += 1;
    // A fresh wake opens its own capture; any earlier deferred call is spent.
    this.deferredWake = null;
    this.missionId = evt.missionId ?? this.missionId;
    // START EACH COMMAND WITH A FRESH CAPTURE BUFFER. this.captured is only zeroed on
    // expire/abort, never at turn start, so frames from prior turns — including
    // Solomon's OWN spoken replies picked up by the mic — piled up and were transcribed
    // together (10-12s buffers vs a 7s window → a garbled, fixed-looking transcript,
    // wrong/short answers). Clear it here so a turn transcribes ONLY this utterance.
    for (const f of this.captured) if (f && f.fill) f.fill(0);
    this.captured = [];
    this.partialTranscriptText = '';
    this.partialTranscriptUpdatedAtMs = 0;
    this.partialPassesSinceChange = 0;
    this.partialTranscriptFrames = null;
    this.interimOnsetFrames = (evt.audioSource === 'push_to_talk' || phrase === 'push_to_talk') ? 0 : WAKE_ONSET_FRAMES;
    if (this.state === 'ARMED_LOCAL') this.resumeHotWindowDeadlineMs = null;
    this.turnOpenedBy = evt.audioSource === 'clap' || phrase === 'clap_session' ? 'clap' : (evt.audioSource || 'wake');
    this.transition('WAKE_ACCEPTED', 'wake_accepted', { phraseId: phrase, audioSource: evt.audioSource || 'microphone' });
    return true;
  }

  /** The deferred wake still waiting for its capture, or null (an expired one is dropped here). */
  pendingDeferredWake() {
    const d = this.deferredWake;
    if (!d) return null;
    if (this.clock() - d.atMs > DEFERRED_WAKE_MAX_AGE_MS) { this.deferredWake = null; this.emit('wake.deferred_expired', this.state, { phraseId: d.phraseId }); return null; }
    return d;
  }

  /** Consume the deferred wake for the capture opening now. */
  takeDeferredWake() {
    const d = this.pendingDeferredWake();
    this.deferredWake = null;
    return d;
  }

  /** Begin the follow-up (hot-window) capture without a wake word. */
  hotWindowSpeech() {
    if (this.state !== 'HOT_WINDOW') return false;
    if (this.hotWindowDeadlineMs !== null && this.clock() > this.hotWindowDeadlineMs) { this.hotWindowExpire(); return false; }
    // Silence any still-playing prior answer before this follow-up captures — the
    // same estimate-timer race as onWakeEvent's HOT_WINDOW path. No-op if idle.
    try { this.runners.playback.stop({ reason: 'new-turn-supersede' }); } catch { /* nothing to stop */ }
    this.resumeHotWindowDeadlineMs = this.hotWindowDeadlineMs;
    this.hotWindowDeadlineMs = null;
    // The name was called while the previous utterance was being decided: these words are that call.
    const carried = this.takeDeferredWake();
    this.turnOpenedBy = carried ? 'deferred_wake' : 'hot_window';
    if (carried) this.emit('wake.deferred_carried', this.state, { phraseId: carried.phraseId, ageMs: this.clock() - carried.atMs });
    // START THE FOLLOW-UP WITH A FRESH CAPTURE BUFFER. this.captured still holds the PREVIOUS
    // turn's command frames (it's only cleared on the wake path + expire/abort), so a
    // clap-session follow-up or barge — which accepts through here, not onWakeEvent — would
    // otherwise transcribe [prior command] + [new command] together (garbled). Clear it here
    // so onset-merge prepends only the pre-roll onset to THIS utterance.
    for (const f of this.captured) if (f && f.fill) f.fill(0);
    this.captured = [];
    this.partialTranscriptText = '';
    this.partialTranscriptUpdatedAtMs = 0;
    this.partialPassesSinceChange = 0;
    this.partialTranscriptFrames = null;
    this.interimOnsetFrames = WAKE_ONSET_FRAMES;
    this.transition('WAKE_ACCEPTED', 'hot_window_speech');
    return true;
  }

  /**
   * Drop audio heard before an explicit operator gesture opens capture. A clap is
   * authorization to listen, not part of the command that follows it.
   */
  clearPreRoll() {
    for (const frame of this.preRoll) if (frame?.fill) frame.fill(0);
    this.preRoll = [];
  }

  hotWindowExpire() {
    if (this.state !== 'HOT_WINDOW') return;
    this.hotWindowDeadlineMs = null;
    this.zeroizeAudio();
    this.transition('ARMED_LOCAL', 'hot_window_expired');
  }

  closeHotWindow() { if (this.state === 'HOT_WINDOW') this.hotWindowExpire(); }

  /**
   * Realtime-style input lifecycle. The main-process PCM endpointer owns these
   * events while audio is still arriving; runCommandTurn consumes the committed
   * endpoint instead of running a second, batch end-of-turn detector afterward.
   */
  inputSpeechStarted(meta = {}) {
    this.emit('input_audio_buffer.speech_started', this.state, {
      audioStartMs: meta.audioStartMs ?? null,
      source: meta.source ?? null,
    });
  }

  inputSpeechStopped(meta = {}) {
    this.emit('input_audio_buffer.speech_stopped', this.state, {
      audioEndMs: meta.audioEndMs ?? null,
      speechMs: meta.speechMs ?? null,
      source: meta.source ?? null,
    });
    this.emit('input_audio_buffer.committed', this.state, {
      capturedFrames: this.captured.length,
      speechMs: meta.speechMs ?? null,
    });
  }

  requestInterimTranscript() {
    if (!this.runners.stt?.transcribePartial || this.partialTranscriptPromise || this.captured.length < 20) return false;
    const gen = this.generation;
    // Rolling Whisper must see the same wake-boundary onset as the final pass.
    // It previously transcribed only post-acceptance frames, then became the
    // authoritative result because it was non-empty. That converted
    // "what's the weather like today?" into "weather like today." even though
    // the missing words were present in the bounded pre-roll.
    // The SAME onset, not more: push-to-talk's final pass has no pre-roll, so neither does its
    // rolling pass — otherwise the last 1.5 s of whatever the room said before the press (a TV, a
    // stranger) became the transcript the owner attestation was minted over. runCommandTurn still
    // refuses any partial whose frames the owner gate did not embed (see partialTranscriptFrames).
    const onset = this.interimOnsetFrames > 0 ? this.preRoll.slice(-this.interimOnsetFrames) : [];
    const captured = onset.concat(this.captured);
    this.partialTranscriptPromise = Promise.resolve(this.runners.stt.transcribePartial({ captured, generation: gen, partial: true }))
      .then((result) => {
        if (this.generation !== gen) return;
        const text = String(result?.result?.text || '').trim();
        // Rolling Whisper re-runs over an increasingly long capture. On noisy or
        // long utterances a later pass can regress to only the newest fragment
        // (observed live: 24→31→10→48→33→8). Never let that short tail erase a
        // fuller hypothesis from the same PCM. Similar-length passes may still
        // replace the text so Whisper can correct wording and punctuation.
        const priorText = String(this.partialTranscriptText || '').trim();
        const regressionFloor = priorText ? Math.max(8, Math.floor(priorText.length * 0.72)) : 0;
        const acceptedText = !priorText || text.length >= regressionFloor ? text : priorText;
        if (acceptedText && acceptedText !== priorText) {
          this.partialTranscriptText = acceptedText;
          // acceptedText !== priorText ⇒ it is THIS pass's text, so these are the frames it came from.
          this.partialTranscriptFrames = captured;
          // Whisper re-punctuating or re-casing the same words is not the operator speaking again:
          // keep the stability clock running so a noisy room can still close the turn.
          if (!priorText || !sameWords(acceptedText, priorText)) {
            this.partialTranscriptUpdatedAtMs = Date.now();
            this.partialPassesSinceChange = 0;
          } else {
            this.partialPassesSinceChange = (this.partialPassesSinceChange || 0) + 1;
          }
          // Keep raw interim words out of the durable trace; only their arrival
          // and size are observable here. The renderer receives text directly.
          this.emit('input_audio_transcription.delta', this.state, { textLength: acceptedText.length });
        } else if (priorText && sameWords(text, priorText)) {
          // A finished pass over MORE audio that heard the SAME words: evidence the operator has
          // stopped talking even while the room keeps the acoustic bar alive (semanticEndpointReady).
          // A regressed (shorter) pass is not counted — it may be Whisper dropping the head of a
          // sentence that is still growing.
          this.partialPassesSinceChange = (this.partialPassesSinceChange || 0) + 1;
        }
        if (text && text !== priorText && acceptedText === priorText) {
          this.emit('input_audio_transcription.regression_ignored', this.state, {
            candidateLength: text.length,
            retainedLength: priorText.length,
          });
        }
      })
      .finally(() => { this.partialTranscriptPromise = null; });
    return true;
  }

  /**
   * Wait for the governed answer, saying what Solomon is doing while it works (operator 2026-10-02:
   * "too silent to know what's happening"). The first beat comes a few seconds after the
   * acknowledgement, then one more; each says the newest step on the turn's feed, or "still working"
   * once (runners.progress). Never more than PROGRESS_MAX lines, never over the answer: a line still
   * being synthesized when the answer lands is dropped. No runner → exactly the old wait.
   */
  async awaitGovernedWithProgress(job, { transcript, gen, superseded }) {
    const runner = this.runners.progress;
    if (!runner || typeof runner.synthesize !== 'function') return job;
    const { progressFirstMs: firstMs, progressEveryMs: everyMs, progressMaxLines: maxLines } = this.config;
    let settled = false;
    const done = Promise.resolve(job).then((value) => { settled = true; return value; }, () => { settled = true; return null; });
    let waitMs = firstMs;
    for (let beat = 0; beat < maxLines; beat += 1) {
      let timer = null;
      const tick = new Promise((resolve) => { timer = setTimeout(() => resolve('tick'), Math.max(0, waitMs)); });
      const winner = await Promise.race([done.then(() => 'done'), tick]);
      if (timer) clearTimeout(timer);
      if (winner === 'done' || settled || superseded()) break;
      let line = null;
      try { line = await runner.synthesize({ transcript, generation: gen, index: beat }); } catch { line = null; }
      if (settled || superseded()) break;
      if (line?.ok && line.result) {
        this.transition('ACKNOWLEDGING', 'progress');
        this.speakingCueText = line.result.nativeText || '';
        this.emit('progress.spoken', 'ACKNOWLEDGING', { beat });
        try { await this.runners.playback.play({ cueId: `progress:${gen}:${beat}`, result: line.result, generation: gen }); } catch { /* a missed progress line never fails the turn */ }
        this.speakingCueText = '';
        if (superseded()) break;
        this.transition('SUBMITTING_GOVERNED_TURN', 'awaiting_answer');
      }
      waitMs = everyMs;
    }
    return done;
  }

  semanticSilenceThreshold(defaultMs = 1900) {
    const text = String(this.partialTranscriptText || '').trim();
    // Until a partial transcript exists we have no semantic evidence that the
    // thought is complete. Treating the acoustic default as permission to commit
    // is what clipped deliberate commands before Whisper's first useful partial.
    if (!text) return Math.max(defaultMs, 2200);
    const words = text.split(/\s+/).filter(Boolean);
    // Incomplete clauses get more room; clearly closed questions/statements may
    // commit sooner. This mirrors semantic VAD locally without asking a second
    // model to reason on every 30ms audio frame.
    if (!isCompleteTranscriptCandidate(text)) return Math.max(defaultMs, 6000);
    if (words.length >= 5 && /[.?!]\s*$/.test(text)) return Math.min(defaultMs, 850);
    if (words.length >= 6 && /^(?:what|why|how|who|where|when|which|can|could|would|should|will|is|are|do|does|did)\b/i.test(text)) return Math.min(defaultMs, 1050);
    // No terminal punctuation means the language signal is ambiguous. Preserve
    // the command through a natural thinking pause instead of letting the raw
    // acoustic timer decide that the operator has finished.
    return Math.max(defaultMs, 3500);
  }

  /**
   * Commit a complete, stable interim sentence even when a fan, speaker, or room
   * reflection keeps the low acoustic continuation bar alive. The live failure
   * trace contained a complete 10-character time request at +12s, then captured
   * room audio until the 60s guard. Language stability is independent evidence
   * that the operator stopped; it must be allowed to end a noisy-room turn.
   */
  semanticEndpointReady(now = Date.now(), acousticActivityAgeMs = Number.POSITIVE_INFINITY) {
    const text = String(this.partialTranscriptText || '').trim();
    if (!text || !this.partialTranscriptUpdatedAtMs) return false;
    if (!isCompleteTranscriptCandidate(text)) return false;
    // Semantic stability cannot overrule evidence that the operator is still
    // speaking. The live failure committed "Thank you." only 496ms after fresh
    // acoustic activity while an eight-second instruction was underway. Wait
    // through a normal syllable/breath boundary before language may close audio.
    const words = text.split(/\s+/).filter(Boolean);
    const stableForMs = now - this.partialTranscriptUpdatedAtMs;
    // NOISY ROOM: language stopped growing while the acoustic bar stays lit. Live 2026-10-02: a
    // complete 216-character request stopped changing at +12 s, then a TV/fan kept acousticActivityAge
    // under 1.1 s until +34 s — 22 s of dead air before the request was even sent. Two finished
    // rolling passes over the longer capture that added no words, 4 s apart from the last change,
    // are independent proof the operator is done; they may close the turn despite the room.
    if (words.length >= 3 && stableForMs >= 4000 && (this.partialPassesSinceChange || 0) >= 2) return true;
    if (!Number.isFinite(acousticActivityAgeMs) || acousticActivityAgeMs < 1100) return false;
    const question = /^(?:what|why|how|who|where|when|which|can|could|would|should|will|is|are|do|does|did|tell|show|give)\b/i.test(text);
    return words.length >= 2 && stableForMs >= (question ? 1200 : 1800);
  }

  /** Clear the enrolled addressed-speaker voiceprint — call on session end (single-clap). */
  resetSpeakerSession() { if (this.speakerGate) this.speakerGate.reset(); }

  /**
   * The speaker-embedding lane for this utterance: the injected runner, else the supervised
   * owner-voice sidecar (resolved lazily per call, restarted on exit). Null ⇒ no embedding.
   */
  speakerRunner() {
    if (this.runners.speaker && typeof this.runners.speaker.identify === 'function') return this.runners.speaker;
    const supervisor = this.ownerVoice?.supervisor;
    if (supervisor && typeof supervisor.identify === 'function') {
      return { identify: ({ captured, utteranceId }) => supervisor.identify(captured, { utteranceId }) };
    }
    return null;
  }

  /**
   * The per-utterance OWNER decision (desktop/owner-voice/owner-voice-gate.mjs). Never throws; a
   * missing or failing gate is `embedding_unavailable` — never a match. Carries no embedding.
   */
  evaluateOwner({ embedding, speechMs, capturedDuringNarration, playbackOverlap, pad }) {
    const padState = PAD_STATES.has(pad) ? pad : 'UNAVAILABLE';
    const base = { speechMs, capturedDuringNarration, playbackOverlap, pad: padState, decidedAt: new Date().toISOString() };
    const unavailable = { ownerMatch: false, reason: 'embedding_unavailable', similarity: null, selfSimilarity: null, threshold: null, ownerEnrollmentId: null, ...base };
    const gate = this.ownerVoice?.gate;
    if (!gate || typeof gate.evaluate !== 'function') return unavailable;
    let d = null;
    try { d = gate.evaluate({ embedding, speechMs, capturedDuringNarration, playbackOverlap, pad: padState }); } catch { d = null; }
    if (!d || typeof d !== 'object' || typeof d.reason !== 'string') return unavailable;
    return {
      ownerMatch: d.ownerMatch === true && d.reason === 'owner_match',
      reason: d.reason,
      similarity: typeof d.similarity === 'number' ? d.similarity : null,
      selfSimilarity: typeof d.selfSimilarity === 'number' ? d.selfSimilarity : null,
      threshold: typeof d.threshold === 'number' ? d.threshold : null,
      ownerEnrollmentId: typeof d.ownerEnrollmentId === 'string' ? d.ownerEnrollmentId : null,
      ...base,
    };
  }

  /**
   * The routing registry's SELF identification for this embedding, or null. The registry is routing-
   * only and is consulted here solely to DROP Solomon's own voice — it can never elevate anyone.
   * Never throws; a failing registry is "not identified".
   */
  registrySelf(embedding) {
    const registry = this.voiceRegistry;
    if (!registry || typeof registry.identify !== 'function' || !Array.isArray(embedding) || embedding.length === 0) return null;
    try {
      const identity = registry.identify(embedding);
      return identity && identity.kind === 'SELF' ? identity : null;
    } catch { return null; }
  }

  /** Solomon's own voice heard back through the speakers is never a turn, in any mode. */
  dropSelfEcho(decision, owner) {
    this.emit('speaker.self_echo_dropped', 'TRANSCRIBING', {
      via: decision?.reason === 'solomon_own_voice' ? 'registry_self' : 'owner_gate_self_print',
      selfSimilarity: owner?.selfSimilarity ?? null,
    });
    this.transition('ARMED_LOCAL', 'self_echo');
    return { ok: false, reason: 'self_echo', dropped: true };
  }

  // --- the governed turn: VAD → STT → governed → render → synth → speak ------
  /**
   * Drive one full command turn through the injected runners. Returns a structured
   * result; the state machine and trace record every stage. Cancellation-safe: a
   * generation bump (interrupt/failure) aborts remaining stages.
   */
  async runCommandTurn(context = {}) {
    if (this.state !== 'WAKE_ACCEPTED') { this.emit('turn.rejected', this.state, { reason: `not_wake_accepted:${this.state}` }); return { ok: false, reason: 'not_wake_accepted' }; }
    const gen = this.generation;
    const superseded = () => this.generation !== gen;

    // Render acks belong to THIS turn only. Clear any prior turn's acks so the non-blocking
    // (background) render path can never return a previous turn's acks as this one's — they are
    // re-bound to this turn's responseId when this turn's own render commit resolves (see
    // resolveRender + the return below).
    this.lastAcks = null;
    this.lastAcksResponseId = null;

    // 1) CAPTURING_COMMAND — hand the pre-roll to VAD (same stream, no mic reopen).
    this.transition('CAPTURING_COMMAND', 'capture_start');
    const preRoll = this.preRoll;
    // Snapshot BEFORE clearing: this capture inherits the contamination of the
    // pre-roll it is built from, and the flag must not leak into the next turn.
    this.captureDuringNarration = this.preRollDuringNarration;
    this.preRoll = [];
    this.preRollDuringNarration = false;
    this.preRollCleanFramesSinceNarration = 0;
    this.emit('vad.preroll_handoff', 'CAPTURING_COMMAND', { preRollFrames: preRoll.length });
    await this.runners.vad.start({ preRoll, maxUtteranceMs: this.config.maxUtteranceMs, generation: gen });

    // ONSET MERGE. On a barge-in / open-mic follow-up the operator's FIRST words are
    // spoken while Solomon is still SPEAKING/HOT_WINDOW, so they land in the pre-roll —
    // NOT in this.captured (which only fills from WAKE_ACCEPTED onward). STT transcribes
    // this.captured, so those onset words were stranded and Whisper saw a ~6-frame
    // tail → empty transcript → the stt_empty failures. A fresh spoken wake has the
    // same boundary problem when the operator continues naturally without pausing:
    // detector acceptance can land after the first command word. Prepend only the
    // relevant bounded onset so STT sees the whole utterance; trimFramesToSpeech and
    // stripPhrases still remove silence and the configured wake phrase.
    // A natural invocation is one continuous sentence: "Hey Solomon, what's the
    // weather?" Wake acceptance lands after the wake phrase, so the opening command
    // words can already be in pre-roll. Whisper strips the configured wake phrase;
    // retaining the bounded pre-roll is what preserves the words immediately after it.
    const mergeOnset = context.source === 'wake'
      || context.source === 'barge_in'
      || context.source === 'session';
    // Do not hand Whisper the entire ambient pre-roll on a fresh wake. The final
    // ~1.5 seconds contain the wake phrase and any command words that overlapped
    // detector acceptance; older room audio is neither part of the order nor
    // authorized context. Follow-up sources already contain only bounded active-
    // session speech, so they retain their complete pre-roll.
    const onsetPreRoll = context.source === 'wake' ? preRoll.slice(-WAKE_ONSET_FRAMES) : preRoll;
    const utteranceFor = () => (mergeOnset && onsetPreRoll.length ? onsetPreRoll.concat(this.captured) : this.captured);

    // 2) VAD_ACTIVE — endpoint the utterance.
    this.transition('VAD_ACTIVE', 'vad_active');
    this.emit('vad.started', 'VAD_ACTIVE', {});
    // With liveEndpoint present, PCM was already chunked and committed by the
    // streaming start/stop detector. Re-running batch endpointing here adds delay
    // and creates two competing definitions of where the user stopped.
    const vad = context.liveEndpoint?.ok
      ? { ok: true, speechMs: context.liveEndpoint.speechMs ?? null, source: 'streaming_endpoint' }
      : await this.runners.vad.endOfTurn({ captured: utteranceFor(), generation: gen });
    if (superseded()) return this.abortTurn(gen, 'superseded_after_vad');
    if (!vad || vad.ok === false) { this.emit('vad.timeout', 'VAD_ACTIVE', { reason: vad?.reason || 'no_speech' }); this.transition('ARMED_LOCAL', 'vad_no_speech'); return { ok: false, reason: 'vad_no_speech' }; }
    this.emit('vad.speech_ended', 'VAD_ACTIVE', { speechMs: vad.speechMs ?? null, capturedFrames: this.captured.length, onsetMerged: mergeOnset ? onsetPreRoll.length : 0 });

    // The owner-gate inputs that do not depend on the transcript. Resolved once, used both for the
    // pre-filter owner check (strict isolation) and for the utterance's owner decision below.
    const speechMs = resolveSpeechMs(vad);
    const playbackOverlap = PLAYBACK_OVERLAP.has(context.playbackOverlap) ? context.playbackOverlap : 'UNKNOWN';
    // Captured over Solomon's own narration: the pre-roll carried narration frames, main measured a
    // playback overlap, or the turn IS a barge-in (spoken over Solomon by definition).
    const capturedDuringNarration = this.captureDuringNarration === true
      || context.capturedDuringNarration === true
      || context.source === 'barge_in'
      || playbackOverlap === 'OVERLAP';
    // ENROLLMENT MODE is decided up front: an enrollment sample is not a turn, so conversation routing
    // (the strict segment filter below) never applies to it.
    const enrolling = this.ownerVoice?.enrollment?.active === true;

    // SPEAKER GATE (dispatch) — compute the voiceprint on the SAME confirmed-voiced PCM, in a
    // DEDICATED sidecar, dispatched BEFORE the blocking STT so it OVERLAPS instead of adding
    // latency (STT is a blocking spawn). Collected + evaluated after STT, before the governed
    // submit. In strict production sessions an absent runner rejects the utterance rather than
    // allowing a second meeting or television voice into the active context.
    // A SNAPSHOT: these exact frames are what gets embedded and — unless strict filtering narrows
    // them — what the final STT pass transcribes. Frames still arriving are not part of this turn.
    let addressedUtterance = utteranceFor().slice();
    const speakerRunner = this.speakerRunner();
    let speakerProbe = speakerRunner
      ? Promise.resolve().then(() => speakerRunner.identify({ captured: addressedUtterance, generation: gen })).catch(() => null)
      : null;

    // MULTI-CONVERSATION ISOLATION. Once the operator is enrolled, classify short
    // time slices before transcription and feed Whisper only slices matching the
    // addressed voice. This handles the common room case where two conversations
    // interleave or talk over one another for part of a command; different languages
    // are then handled by the multilingual STT model, not treated as identity.
    // A single mono microphone cannot mathematically unmix two voices occupying the
    // exact same samples, so mixed slices fail closed instead of becoming a merged
    // command. Segment probes run concurrently to keep the added bound at one sidecar
    // inference window rather than N serial windows.
    if (this.config.speakerIsolationRequired && speakerRunner && this.speakerGate.enrolled && addressedUtterance.length >= 50 && !enrolling) {
      const segmentFrames = 40; // ~1.2 s at the canonical 30 ms frame size
      const segments = [];
      for (let i = 0; i < addressedUtterance.length; i += segmentFrames) {
        const frames = addressedUtterance.slice(i, i + segmentFrames);
        if (frames.length >= 10) segments.push(frames);
      }
      const segmentProbes = Promise.all(segments.map((frames, index) =>
        Promise.resolve().then(() => speakerRunner.identify({ captured: frames, utteranceId: `seg-${gen}-${index}`, generation: gen })).catch(() => null)));
      // THE OWNER IS NEVER FILTERED OUT BY A STRANGER-ANCHORED SESSION. When an owner is enrolled,
      // the whole-utterance embedding (already in flight) is checked against the owner gate BEFORE
      // the slices are compared with the routing centroid. On owner_match the routing gate is
      // re-anchored on the owner first, so a stranger who woke Solomon first cannot make every one
      // of the owner's slices look like "another conversation". This only re-anchors ROUTING; the
      // attested owner decision below is still made on exactly the slices that are transcribed.
      const ownerGateReady = typeof this.ownerVoice?.gate?.evaluate === 'function';
      const [wholeProbe, probes] = await Promise.all([ownerGateReady ? speakerProbe : Promise.resolve(null), segmentProbes]);
      if (superseded()) return this.abortTurn(gen, 'superseded_after_speaker_segmentation');
      const wholeEmbedding = wholeProbe && Array.isArray(wholeProbe.embedding) ? wholeProbe.embedding : null;
      if (ownerGateReady && wholeEmbedding && this.speakerGate.ownerSeeded !== true && typeof this.speakerGate.seed === 'function') {
        const preOwner = this.evaluateOwner({ embedding: wholeEmbedding, speechMs, capturedDuringNarration, playbackOverlap, pad: context.pad });
        // Solomon's own voice is never an anchor, even when it happens to embed close to the owner.
        if (preOwner.ownerMatch === true && !this.registrySelf(wholeEmbedding)) {
          this.speakerGate.seed(wholeEmbedding);
          this.emit('speaker.owner_reanchored', 'VAD_ACTIVE', { phase: 'before_segment_filter', similarity: preOwner.similarity });
        }
      }
      const accepted = [];
      const acceptedEmbeddings = [];
      for (let i = 0; i < segments.length; i += 1) {
        const embedding = probes[i]?.embedding || null;
        const similarity = this.speakerGate.similarity(embedding);
        if (similarity !== null && similarity >= this.speakerGate.acceptThreshold) {
          accepted.push(...segments[i]);
          acceptedEmbeddings.push(embedding);
        }
      }
      this.emit('speaker.segments_filtered', 'VAD_ACTIVE', {
        total: segments.length, accepted: acceptedEmbeddings.length,
        rejected: segments.length - acceptedEmbeddings.length,
      });
      if (accepted.length === 0) {
        this.transition('ARMED_LOCAL', 'speaker_overlap_no_addressed_speech');
        return { ok: false, reason: 'speaker_overlap_no_addressed_speech' };
      }
      addressedUtterance = accepted;
      // Use the mean of the already-computed matching segment embeddings for the
      // canonical gate evaluation; do not pay for a second sidecar pass. The owner decision is
      // therefore made on exactly the slices Whisper is handed below.
      const mean = new Array(acceptedEmbeddings[0].length).fill(0);
      for (const embedding of acceptedEmbeddings) for (let i = 0; i < mean.length; i += 1) mean[i] += embedding[i] / acceptedEmbeddings.length;
      speakerProbe = Promise.resolve({ embedding: mean, dim: mean.length });
    }

    // THE TRANSCRIPT IS BOUND TO THE EMBEDDED AUDIO. The owner decision below is made on the
    // embedding of `addressedUtterance`; the owner attestation is then minted over this turn's
    // transcript. So a rolling partial may stand in for the final pass only when every frame it
    // transcribed is one of those frames. Otherwise (push-to-talk pre-roll, slices the strict filter
    // dropped, a stale pass from an earlier capture) it could carry words the owner gate never
    // heard — a stranger's or a TV's — under the owner's verdict.
    const embeddedFrames = new Set(addressedUtterance);
    const partialIsBound = () => {
      const frames = this.partialTranscriptFrames;
      return Array.isArray(frames) && frames.length > 0 && frames.every((f) => embeddedFrames.has(f));
    };

    // 3) TRANSCRIBING — packaged whisper.cpp on the captured audio.
    this.transition('TRANSCRIBING', 'transcribe_start');
    // The rolling pass is Whisper over this same utterance, not a speculative
    // model. If it has already produced a useful command, do not run a second
    // blocking Whisper process over identical audio. On the measured weather turn
    // that duplicate pass added 4.2 seconds after the complete rolling transcript
    // was already available.
    if (this.partialTranscriptPromise) {
      await Promise.race([this.partialTranscriptPromise, new Promise((resolve) => setTimeout(resolve, 1200))]);
      if (superseded()) return this.abortTurn(gen, 'superseded_after_partial_wait');
    }
    const readyPartialText = String(this.partialTranscriptText || '').trim();
    const readyPartialBound = partialIsBound();
    // COVERAGE: the rolling pass only heard the audio up to when it started. On a long command
    // ("show me London, scan Big Ben and make a cutscene…", 7.4 s) the last pass had heard the first
    // phrase only, and its 16 characters were submitted as the whole command. Reuse it only when the
    // frames it transcribed cover >= 85% of the audio the final pass would transcribe (addressedUtterance);
    // otherwise the final pass transcribes everything said.
    const partialCoverage = addressedUtterance.length > 0
      ? Math.min(1, (this.partialTranscriptFrames?.length || 0) / addressedUtterance.length)
      : 0;
    const reusablePartial = readyPartialBound && readyPartialText.length >= 8 && isCompleteTranscriptCandidate(readyPartialText) && partialCoverage >= 0.85;
    if (readyPartialText && !readyPartialBound) {
      this.emit('stt.rolling_discarded', 'TRANSCRIBING', { reason: 'partial_frames_not_in_utterance', textLength: readyPartialText.length });
    } else if (readyPartialText && partialCoverage < 0.85) {
      this.emit('stt.rolling_stale', 'TRANSCRIBING', { textLength: readyPartialText.length, coverage: Math.round(partialCoverage * 100) / 100 });
    }
    const stt = reusablePartial
      ? {
          ok: true,
          latencyMs: 0,
          result: {
            voiceSessionId: this.voiceSessionId,
            utteranceId: `rolling:${this.voiceSessionId || 'voice'}:${this.seq + 1}`,
            text: readyPartialText,
            language: 'und',
            confidenceClass: 'ROLLING_FINAL',
            durationMs: vad?.speechMs ?? null,
            modelId: 'packaged-whisper-rolling',
            modelDigest: null,
            runtimeVersion: 'whisper.cpp',
            sequence: this.seq + 1,
          },
        }
      : await this.runners.stt.transcribe({ captured: addressedUtterance, vad, generation: gen });
    if (reusablePartial) {
      this.emit('stt.rolling_reused', 'TRANSCRIBING', { textLength: readyPartialText.length });
    }
    if (stt?.tempArtifact) this.tempArtifacts.add(stt.tempArtifact);
    if (superseded()) return this.abortTurn(gen, 'superseded_after_stt');
    // The rolling pass often has the complete words while the final Whisper pass
    // returns empty on a clipped tail. Give an already-running partial a short,
    // bounded chance to settle, then promote its text instead of deleting the
    // operator's command. This is recovery from the same audio, not hallucination.
    if ((!stt || stt.ok === false || !stt.result || !String(stt.result.text || '').trim()) && this.partialTranscriptPromise) {
      await Promise.race([this.partialTranscriptPromise, new Promise((resolve) => setTimeout(resolve, 750))]);
      if (superseded()) return this.abortTurn(gen, 'superseded_after_partial_recovery');
    }
    const partialBoundNow = partialIsBound();
    const partialText = partialBoundNow ? String(this.partialTranscriptText || '').trim() : '';
    if (!partialBoundNow && !readyPartialText && String(this.partialTranscriptText || '').trim()) {
      this.emit('stt.rolling_discarded', 'TRANSCRIBING', { reason: 'partial_frames_not_in_utterance', textLength: String(this.partialTranscriptText).trim().length });
    }
    const finalText = String(stt?.result?.text || '').trim();
    // /api/evaluate's governed minimum is ten characters. When final Whisper
    // returns a clipped fragment below that floor but the rolling pass from the
    // same PCM has a materially longer sentence, promote the useful hypothesis.
    // Only a partial over the embedded frames qualifies (partialIsBound above).
    // Also when the final pass kept only a sliver of what the rolling pass heard over FEWER frames
    // (live 2026-10-02: rolling 63 chars → final "confident." — exactly 10, so the old <10 rule let the
    // fragment through and Solomon had to ask what the request was). More audio cannot honestly mean
    // a quarter of the words.
    const clippedFinal = finalText.length > 0 && partialText.length >= 24
      && finalText.length < Math.floor(partialText.length * 0.4) && partialText.length >= finalText.length + 15;
    const recoveredFromPartial = partialText.length > 0
      && (!finalText || (finalText.length < 10 && partialText.length >= finalText.length + 5) || clippedFinal);
    if ((!stt || stt.ok === false || !stt.result || !finalText) && !recoveredFromPartial) {
      this.emit('stt.empty', 'TRANSCRIBING', { reason: stt?.reason || 'empty_transcript' });
      this.transition('ARMED_LOCAL', 'stt_empty');
      return { ok: false, reason: 'stt_empty' };
    }
    const heardTranscript = recoveredFromPartial
      ? {
          voiceSessionId: this.voiceSessionId,
          utteranceId: `partial:${this.voiceSessionId || 'voice'}:${this.seq + 1}`,
          text: partialText,
          language: stt?.result?.language || 'und',
          confidenceClass: 'PARTIAL_RECOVERED',
          durationMs: stt?.result?.durationMs ?? vad?.speechMs ?? null,
          modelId: stt?.result?.modelId || 'packaged-whisper-interim',
          modelDigest: stt?.result?.modelDigest || null,
          runtimeVersion: stt?.result?.runtimeVersion || 'whisper.cpp',
          sequence: stt?.result?.sequence ?? this.seq + 1,
        }
      : stt.result; // PackagedTranscriptResult
    // Cut Solomon's own just-spoken words off the head of a capture that began right after it spoke.
    const echoWindowOpen = this.lastNarrationText && this.lastNarrationEndedAtMs != null
      && this.clock() - this.lastNarrationEndedAtMs < 20_000;
    const echoStripped = echoWindowOpen ? stripEchoedNarrationPrefix(heardTranscript.text, this.lastNarrationText) : String(heardTranscript.text || '').trim();
    if (echoWindowOpen && echoStripped !== String(heardTranscript.text || '').trim()) {
      this.emit('stt.echo_prefix_stripped', 'TRANSCRIBING', { removedChars: String(heardTranscript.text || '').trim().length - echoStripped.length, remainingChars: echoStripped.length });
      if (echoStripped.split(/\s+/).filter(Boolean).length < 2) {
        this.emit('speaker.self_echo_dropped', 'TRANSCRIBING', { reason: 'narration_echo_transcript' });
        this.transition('ARMED_LOCAL', 'self_echo');
        return { ok: false, reason: 'self_echo', dropped: true };
      }
    }
    let transcript = echoStripped !== String(heardTranscript.text || '').trim() ? { ...heardTranscript, text: echoStripped } : heardTranscript;
    // The "sounds unfinished" tail guard exists for AUTOMATIC endpoints (silence/semantic close), where a
    // thinking pause must not fire a half-sentence. When the operator DELIBERATELY commits (mute-to-commit,
    // or a push-to-talk release) the utterance is theirs, whole — dropping it silently is what made voice
    // "not take commands" (2026-09-28: 69- and 57-char transcripts discarded). Whisper filler still drops.
    const operatorCommitted = context.liveEndpoint?.committedBy === 'mute' || context.source === 'push_to_talk';
    const incompleteTail = !isCompleteTranscriptCandidate(transcript.text);
    if (incompleteTail && (!operatorCommitted || isLikelyWhisperFiller(transcript.text))) {
      this.emit('stt.incomplete', 'TRANSCRIBING', { textLength: String(transcript.text).length });
      this.transition('ARMED_LOCAL', 'stt_incomplete');
      return { ok: false, reason: 'stt_incomplete' };
    }
    if (recoveredFromPartial) this.emit('stt.partial_promoted', 'TRANSCRIBING', { textLength: partialText.length });
    if (incompleteTail) this.emit('stt.incomplete_accepted', 'TRANSCRIBING', { textLength: String(transcript.text).length, committedBy: context.liveEndpoint?.committedBy ?? context.source ?? null });
    this.emit('stt.transcribed', 'TRANSCRIBING', {
      utteranceId: transcript.utteranceId, textLength: String(transcript.text).length,
      confidenceClass: transcript.confidenceClass, modelId: transcript.modelId,
      // durMs was the WAV's audio LENGTH (why it read 12000ms on a full window) — kept as
      // audioMs, and the TRUE transcription wall-clock is now emitted as transcribeMs so
      // the latency telemetry stops lying.
      audioMs: transcript.durationMs, transcribeMs: stt.latencyMs ?? null,
    });

    // SPEAKER + OWNER GATES (evaluate). Two different questions, answered from the SAME embedding
    // (one CAM++ pass per utterance, computed concurrently with STT above):
    //   ROUTING — desktop/speaker-consistency.mjs: does this AUDIO belong to the conversation this
    //     session is having, or is it another meeting / a TV? Isolation only, never authority.
    //   COMMIT AUTHORITY — desktop/owner-voice/owner-voice-gate.mjs (opts.ownerVoice): is this the
    //     ENROLLED OWNER speaking live? The verdict rides the turn as context.owner, is minted by the
    //     live runner into a transcript-bound solvox2 attestation, and is re-checked by the server's
    //     PrincipalVerifier, which is what refuses a commit from any other voice (founder decision FD-1).
    // An unverified voice (stranger, TV, short/overlapped audio, missing embedding) continues as
    // CONVERSATION ONLY; the server enforces that. Solomon's own voice is ALWAYS dropped.
    if (!speakerProbe && this.config.speakerIsolationRequired) {
      this.emit('speaker.decision', 'TRANSCRIBING', {
        accepted: false, enrolled: false, reason: 'speaker_runtime_unavailable', similarity: null, dim: 0,
      });
      this.transition('ARMED_LOCAL', 'speaker_isolation_unavailable');
      return { ok: false, reason: 'speaker_isolation_unavailable' };
    }
    let spk = null;
    if (speakerProbe) {
      spk = await speakerProbe;
      if (superseded()) return this.abortTurn(gen, 'superseded_after_speaker');
    }
    const embedding = spk && Array.isArray(spk.embedding) ? spk.embedding : null;
    const owner = this.evaluateOwner({ embedding, speechMs, capturedDuringNarration, playbackOverlap, pad: context.pad });
    context.owner = owner;
    if (owner.reason === 'owner_mismatch') this.lastForeignVoiceAtMs = this.clock();
    this.emit('owner.decision', 'TRANSCRIBING', {
      ownerMatch: owner.ownerMatch, reason: owner.reason, similarity: owner.similarity,
      selfSimilarity: owner.selfSimilarity, threshold: owner.threshold, speechMs, capturedDuringNarration, playbackOverlap,
    });

    // ENROLLMENT MODE — started only from the authoritative window's Settings (never by voice).
    // Push-to-talk utterances become enrollment samples; nothing else becomes a turn while it is
    // active — EXCEPT a spoken stand-down, from any source: the kill switch is open to anyone at any
    // time (C6), so it falls through to the ordinary turn path (it is not an enrollment sample).
    const standDownWhileEnrolling = (enrolling || this.ownerVoice?.enrollment?.active === true)
      && isStandDownUtterance(transcript?.text, this.wakePhrase());
    if (standDownWhileEnrolling) {
      this.emit('owner.enrollment_bypassed', 'TRANSCRIBING', { reason: 'stand_down', source: context.source ?? null });
    }
    if (!standDownWhileEnrolling && (enrolling || this.ownerVoice?.enrollment?.active === true)) {
      let sample = { accepted: false, reason: 'ignored_not_push_to_talk' };
      if (context.source === 'push_to_talk') {
        try {
          // Solomon's own voice never becomes part of the owner print: a sample the routing
          // registry identifies as SELF is rejected (matches_self) even with no self print set.
          const identifiedAsSelf = !!this.registrySelf(embedding);
          sample = this.ownerVoice.enrollment.addSample({ embedding, speechMs, capturedDuringNarration, transcript: String(transcript.text || ''), identifiedAsSelf }) || sample;
        } catch { sample = { accepted: false, reason: 'enrollment_error' }; }
      }
      this.emit('owner.enrollment_sample', 'TRANSCRIBING', { accepted: sample.accepted === true, reason: sample.reason ?? null, source: context.source ?? null });
      this.zeroizeAudio();
      this.transition('ARMED_LOCAL', 'owner_enrollment_sample');
      return { ok: true, enrollment: true, sample: { accepted: sample.accepted === true, reason: sample.reason ?? null }, disposition: 'owner_enrollment_sample', finalState: this.state };
    }
    if (owner.reason === 'owner_not_enrolled') this.speakerGate.clearOwnerSeed?.();

    if (speakerProbe) {
      let decision;
      const self = owner.ownerMatch === true && embedding ? this.registrySelf(embedding) : null;
      if (self) {
        // SOLOMON'S OWN VOICE IS ALWAYS DROPPED — the registry's SELF identification outranks an
        // owner match (an installed or cloned TTS voice can embed close to the owner). Checked before
        // the owner bypass, and before any re-anchoring, so it can neither submit nor seed.
        decision = { accepted: false, enrolled: false, similarity: self.similarity ?? null, reason: 'solomon_own_voice', speaker: self.label ?? 'Solomon' };
      } else if (owner.ownerMatch === true && embedding) {
        // The attested OWNER is never rejected by the routing gate, and re-anchors it: a stranger
        // who woke Solomon first can no longer lock the owner out of their own session.
        if (typeof this.speakerGate.seed === 'function') this.speakerGate.seed(embedding);
        decision = { accepted: true, enrolled: true, similarity: owner.similarity, reason: 'owner_verified_speaker', speaker: null };
      } else {
        decision = this.speakerGate.evaluate(embedding, {
          capturedDuringNarration: this.captureDuringNarration === true,
          registry: this.voiceRegistry,
        });
      }
      if (decision.reason === 'unrelated_voice' || decision.reason === 'different_registered_speaker') this.lastForeignVoiceAtMs = this.clock();
      this.emit('speaker.decision', 'TRANSCRIBING', {
        accepted: decision.accepted, enrolled: decision.enrolled, reason: decision.reason,
        similarity: decision.similarity === null || decision.similarity === undefined ? null : Number(decision.similarity.toFixed(3)),
        dim: embedding ? embedding.length : 0,
      });
      if (decision.reason === 'solomon_own_voice' || owner.reason === 'self_echo') return this.dropSelfEcho(decision, owner);
      if (!decision.accepted) {
        // A deliberate clap grants the orb one clean capture turn. If the first embedding races
        // the freshly loaded sidecar, discarding the already-transcribed operator command makes
        // the orb appear inert, so this first, gesture-opened turn continues in an explicitly
        // degraded state. It is conversation only: context.owner says embedding_unavailable, so
        // it can commit nothing. Subsequent turns and real mismatches stay isolated.
        const firstClapTurnDegraded = decision.reason === 'embedding_unavailable'
          && context.source === 'session'
          && this.speakerGate.enrolled === false;
        if (firstClapTurnDegraded) {
          this.emit('speaker.degraded_open', 'TRANSCRIBING', {
            reason: 'operator_clap_authorized_first_turn', identityUsedForAuthorization: false,
          });
          context.speaker = { accepted: false, enrolled: false, similarity: null, reason: 'operator_clap_authorized_first_turn' };
        } else if (this.config.speakerIsolationRequired) {
          // STRICT multi-person session ONLY: a measured mismatch / missing embedding is rejected as noise.
          const reason = decision.reason === 'embedding_unavailable' ? 'speaker_isolation_unavailable' : 'speaker_mismatch';
          this.transition('ARMED_LOCAL', reason);
          return { ok: false, reason };
        } else {
          // Isolation NOT required (the single-operator default): a routing mismatch — e.g. a
          // centroid poisoned by narration heard through the speakers — must not discard an
          // already-transcribed command. It continues as CONVERSATION ONLY: context.speaker says
          // accepted:false (the live runner gives it an isolated conversation), and commit
          // authority is decided solely by context.owner + the server's PrincipalVerifier.
          this.emit('speaker.advisory_open', 'TRANSCRIBING', {
            reason: decision.reason, identityUsedForAuthorization: false,
          });
          context.speaker = { accepted: false, enrolled: false, similarity: decision.similarity ?? null, reason: decision.reason };
        }
      }
      if (decision.accepted) context.speaker = {
        accepted: true,
        enrolled: decision.enrolled,
        similarity: decision.similarity,
        reason: decision.reason,
        speaker: decision.speaker ?? null,
      };
    } else if (owner.reason === 'self_echo') {
      return this.dropSelfEcho(null, owner);
    }

    // AGNOSTIC DISMISS (#15, open-session only): an explicit "that's all / you're dismissed" ENDS the
    // session instead of running as a governed turn — the mic returns to requiring a fresh wake word.
    // Checked before the review gate so a dismiss is never submitted as a command. Gated by
    // openSessionUntilDismiss, so default behavior (dismiss phrase runs as a normal turn) is unchanged.
    if (this.config.openSessionUntilDismiss && matchesVoiceDismiss(transcript?.text ?? transcript, this.wakePhrase())) {
      this.emit('session.dismissed', this.state, { transcript: String(transcript?.text ?? transcript ?? '').slice(0, 80) });
      this.zeroizeAudio();
      this.hotWindowDeadlineMs = null;
      this.transition('ARMED_LOCAL', 'session_dismissed');
      return { ok: true, dismissed: true, transcript, finalState: this.state };
    }

    // A bare "stop" / "go quiet" after the wake word (the barge-in already cut playback) ends the turn here.
    if (isInterruptOnlyUtterance(transcript?.text ?? transcript, this.wakePhrase())) {
      this.emit('turn.interrupt_only', this.state, { transcript: String(transcript?.text ?? transcript ?? '').slice(0, 40) });
      this.zeroizeAudio();
      this.transition('ARMED_LOCAL', 'interrupt_only');
      return { ok: true, interrupted: true, transcript, finalState: this.state };
    }

    // ADDRESSEE CHECK — was this said TO Solomon? Runs after the dismiss/stop checks (those are
    // controls, not requests) and before anything is reviewed or submitted. not_addressed is
    // dropped silently; ask holds the words behind an on-screen "Did you mean me?"; a spoken
    // "yes" to a pending question resumes the HELD words, with the held owner verdict.
    if (this.addressee) {
      const gate = await this.checkAddressee({ transcript, context });
      if (superseded()) return this.abortTurn(gen, 'superseded_after_address_check');
      if (gate.outcome === 'resume') { transcript = gate.transcript; context = gate.context; }
      else if (gate.outcome !== 'proceed') return gate.result;
    }
    return this.completeAddressedTurn({ transcript, context, gen, superseded });
  }

  /**
   * The decided-to-answer half of a turn: review → governed submit → render → speak → follow-up.
   * Shared by a live utterance and by a held "Did you mean me?" utterance the operator confirmed.
   */
  async completeAddressedTurn({ transcript, context, gen, superseded }) {
    // 4) TRANSCRIPT_REVIEW — the ONE canonical review gate (no separate voice route).
    this.transition('TRANSCRIPT_REVIEW', 'transcript_review');
    const review = this.runners.governedTurn.review
      ? await this.runners.governedTurn.review({ transcript, generation: gen })
      : { confirmed: true };
    if (superseded()) return this.abortTurn(gen, 'superseded_after_review');
    if (!review || review.confirmed === false) { this.emit('transcript.rejected', 'TRANSCRIPT_REVIEW', { reason: review?.reason || 'operator_rejected' }); this.transition('ARMED_LOCAL', 'transcript_rejected'); return { ok: false, reason: 'transcript_rejected' }; }

    // A name called while THIS utterance was being decided is answered by acting on it: the call is
    // spent, so it cannot force a capture of Solomon's own reply afterwards.
    if (this.deferredWake) { this.emit('wake.deferred_spent', this.state, { phraseId: this.deferredWake.phraseId }); this.deferredWake = null; }
    // 5) SUBMITTING_GOVERNED_TURN — the SAME governed path typed input uses.
    this.transition('SUBMITTING_GOVERNED_TURN', 'governed_submit');
    // Start the governed work now; the fixed acknowledgment makes no factual
    // claim and uses the same player. It never counts as an answered turn.
    const governedJob = Promise.resolve().then(() => this.runners.governedTurn.submit({ transcript, context, missionId: this.missionId, generation: gen }))
      .catch(() => ({ ok: false, reason: 'governed_submit_threw' }));
    // PIPELINE: transcribe → release STT → think. Asked alongside the submit, never ahead of it: the idle whisper
    // worker is stopped within milliseconds while the server is still routing the turn, and the answer never
    // waits on it (a rolling partial still in flight keeps the worker — release refuses while busy).
    void this.pipelineStage('transcribed', gen);
    if (this.runners.acknowledgement) {
      try {
        const ack = await this.runners.acknowledgement.synthesize({ transcript, generation: gen });
        if (superseded()) return this.abortTurn(gen, 'superseded_before_ack');
        if (ack?.ok && ack.result) {
          this.transition('ACKNOWLEDGING', 'acknowledgement');
          this.speakingCueText = ack.result.nativeText || '';
          await this.runners.playback.play({ cueId: `ack:${gen}`, result: ack.result, generation: gen });
          if (superseded()) return this.abortTurn(gen, 'superseded_during_ack');
          this.speakingCueText = '';
          this.transition('SUBMITTING_GOVERNED_TURN', 'awaiting_answer');
        }
      } catch {
        if (superseded()) return this.abortTurn(gen, 'superseded_during_ack');
        this.speakingCueText = '';
        this.transition('SUBMITTING_GOVERNED_TURN', 'acknowledgement_unavailable');
      }
    }
    const governed = await this.awaitGovernedWithProgress(governedJob, { transcript, gen, superseded });
    if (superseded()) return this.abortTurn(gen, 'superseded_after_governed');
    // A board command the renderer answered on screen (no line to speak) is a HANDLED turn. It used to
    // fall into the failure branch below — logged as governed_turn_failed and indistinguishable from a
    // dead backend.
    if (governed && governed.ok !== false && !governed.packet && governed.disposition === 'board-command') {
      this.emit('board_command.handled', 'SUBMITTING_GOVERNED_TURN', { spoken: false });
      this.transition('ARMED_LOCAL', 'board_command_handled');
      return { ok: true, boardCommand: true, transcript, finalState: this.state };
    }
    if (!governed || governed.ok === false || !governed.packet) {
      const reason = governed?.reason || 'no_packet';
      const recoverable = governed?.recoverable === true || governed?.failureClass === 'input';
      this.emit('governed.failed', 'SUBMITTING_GOVERNED_TURN', { reason, recoverable });
      void this.pipelineStage('answered', gen); // the think stage is over, answered or not
      if (recoverable) {
        this.transition('ARMED_LOCAL', 'governed_input_recoverable');
        // The transcript rides along so main SPEAKS why (a refused request is not a mishear); without
        // it this path was the one governed failure that ended in silence.
        return { ok: false, reason: 'governed_recoverable', detail: reason, transcript };
      }
      // A transport/infrastructure governed failure (governed_http:0 — the reasoning backend
      // was unreachable or timed out) is almost always TRANSIENT and must NOT brick the whole
      // voice loop. Parking in DEGRADED left the mic dead until a summon — the operator's
      // "I muted it and can't get it back" symptom. Stay ARMED and LISTENING instead (main
      // speaks a truthful "couldn't reach my reasoning service" line outside the render gate,
      // driven by this ok:false result) so the operator can simply try again. No packet was
      // produced, so the pipeline never entered SYNTHESIZING/SPEAKING and render-before-speak
      // is untouched; owners stay claimed (they belong to the live arm, not the turn). The
      // tap / spoken-wake DEGRADED recovery remains the backstop for any path that still
      // fails closed (a packet with NO narration cues below still parks DEGRADED; a cue whose synthesis
      // failed does not — it stays armed and shows the answer as text).
      this.transition('ARMED_LOCAL', 'governed_turn_failed_stay_armed');
      // detail + transcript let the caller explain the failure precisely (main maps "timed out" /
      // governed_http / _ungrounded to distinct spoken lines) instead of a generic one.
      return { ok: false, reason: 'governed_failed', detail: reason, transcript };
    }
    this.responseId = governed.responseId || governed.packet.packetId;
    this.missionId = governed.missionId ?? this.missionId;
    this.lastPacket = governed.packet;
    this.emit('governed.packet', 'SUBMITTING_GOVERNED_TURN', {
      packetId: governed.packet.packetId, renderCommits: (governed.packet.renderPlan || []).length,
      narrationCues: (governed.packet.narrationPlan || []).length, ollamaReadiness: governed.ollamaReadiness || 'OLLAMA_CONFIGURED_UNVERIFIED',
      // LENGTH only (trace privacy contract) — the per-turn recorder's answerChars.
      answerTextLength: (governed.packet.narrationPlan || []).reduce((n, cue) => n + String(cue?.text || '').length, 0),
      disposition: governed.disposition || null,
    });

    // PIPELINE: think → release the LLM → speak. Awaited (bounded by the pipeline): when the mode releases the
    // model that answered, it is let go BEFORE the first cue makes Kokoro load. Skipped without a pipeline runner.
    if (this.runners.pipeline) {
      // conversationContinues: a hot window / open session follows this answer, so adaptive HOLDS the model that
      // answered for the next utterance and lets it go at 'idle' (voice-pipeline.mjs, the conversation hold).
      await this.pipelineStage('answered', gen, { wait: true, detail: { conversationContinues: this.conversationContinuesAfterAnswer() } });
      if (superseded()) return this.abortTurn(gen, 'superseded_after_pipeline');
    }

    // 6) WAITING_FOR_EVIDENCE → WAITING_FOR_RENDER_COMMIT — render BEFORE speak.
    this.transition('WAITING_FOR_EVIDENCE', 'awaiting_evidence');
    const evidenceReadyAt = this.clock();
    this.emit('evidence.ready', 'WAITING_FOR_EVIDENCE', { evidenceNodes: countNodes(governed.packet) });
    this.transition('WAITING_FOR_RENDER_COMMIT', 'awaiting_render_commit');
    // OVERLAP: cues that require NO render commits (requiresCommitIds: []) start
    // synthesizing NOW, concurrently with the render commit — the invariant is
    // render-before-SPEAK, and playback still gates on the acks below. Cues that DO
    // reference commits keep synthesizing only after their acks exist.
    const preSynth = new Map();
    for (const cue of (governed.packet.narrationPlan || [])) {
      if ((cue.requiresCommitIds || []).length > 0) continue;
      const preReq = {
        responseId: this.responseId, cueId: cue.cueId, text: cue.text,
        personalityProfile: resolveNarrationPersonality(context),
        evidenceIds: highlightIds(cue), renderCommitSequence: 0,
        voiceAssetId: cue.voice || context.voiceAssetId || 'af_heart', sequence: cue.sequenceIndex ?? 0,
        prosody: cue.prosody,
      };
      preSynth.set(cue.cueId, this.runners.kokoro.synthesize({ request: preReq, generation: gen }).catch(() => null));
    }
    // NON-BLOCKING SPEAK: the render display-commit used to be AWAITED here, holding the fully-ready spoken
    // answer behind up to a 6.5s DOM evidence-mount receipt that, on a research / workspace-morph turn,
    // TIMED OUT and spoke anyway — pure dead air, and no benefit even on success. The render-before-speak
    // invariant binds ONLY cues that reference a commit (evidence highlights); the spoken ANSWER is
    // commit-free (requiresCommitIds: []). So the commit now runs in the BACKGROUND: commit-free cues
    // synthesize + speak immediately, and only a commit-GATED cue awaits the render acks. The evidence
    // board still renders — it fills in BEHIND the spoken answer (the soft-commit path already endorses this).
    const renderPromise = Promise.resolve(this.runners.render.commit({ packet: governed.packet, missionId: this.missionId, responseId: this.responseId, generation: gen })).catch((err) => ({ ok: false, acks: [], reason: (err && err.message) || 'render_threw' }));
    let render = null;
    let renderFold = null;
    // Bind any acks this turn produces to this turn's responseId. A prior turn's background
    // resolveRender that lands during THIS turn stamps the PRIOR responseId, so the return below
    // rejects it instead of leaking it as this turn's acks.
    const turnResponseId = this.responseId;
    // Fold the render acks exactly once (memoized). Emits the same degrade/committed events as before and
    // sets lastAcks — just not on the critical path to the first spoken word.
    const resolveRender = () => {
      if (!renderFold) {
        renderFold = (async () => {
          let r = await renderPromise;
          if (!r || r.ok === false || !Array.isArray(r.acks) || r.acks.length === 0) {
            this.emit('render.degraded', 'WAITING_FOR_RENDER_COMMIT', { reason: r?.reason || 'no_ack', speakingCommitFreeCues: true });
            r = { ok: false, acks: [], renderer: r?.renderer };
          } else {
            this.lastAcks = r.acks;
            this.lastAcksResponseId = turnResponseId;
            this.emit('render.committed', 'WAITING_FOR_RENDER_COMMIT', { renderer: r.renderer, acks: r.acks.length, lastSequence: r.acks[r.acks.length - 1].sequence });
          }
          render = r;
          return r;
        })();
      }
      return renderFold;
    };

    // 7) SYNTHESIZING — commit-free cues NOW; a commit-gated cue awaits its render acks first.
    this.transition('SYNTHESIZING', 'synthesize_start');
    const cues = governed.packet.narrationPlan || [];
    // Each cue owns its dependency wait. Awaiting a later cue here used to hold
    // an already-synthesized opening line behind the entire render commit.
    // Playback below preserves order; evidence-bound synthesis still fails closed.
    const synthJobs = cues.map((cue, index) => ({
      cue,
      promise: (async () => {
        if (superseded()) return null;
        const required = cue.requiresCommitIds || [];
        let renderSeq = 0;
        if (required.length > 0) {
          const committed = await resolveRender();
          if (superseded()) return null;
          const committedIds = new Set(committed.acks.map((a) => a.commitId));
          if (!required.every((id) => committedIds.has(id))) {
            this.emit('narration.gated', 'SYNTHESIZING', { cueId: cue.cueId, missing: required.filter((id) => !committedIds.has(id)) });
            return null;
          }
          renderSeq = committed.acks.length ? committed.acks[committed.acks.length - 1].sequence : 0;
        }
        const request = {
          responseId: turnResponseId, cueId: cue.cueId, text: cue.text,
          personalityProfile: resolveNarrationPersonality(context),
          evidenceIds: highlightIds(cue), renderCommitSequence: renderSeq,
          voiceAssetId: cue.voice || context.voiceAssetId || 'af_heart', sequence: cue.sequenceIndex ?? index,
          prosody: cue.prosody,
        };
        return preSynth.has(cue.cueId)
          ? preSynth.get(cue.cueId)
          : this.runners.kokoro.synthesize({ request, generation: gen });
      })().catch(() => null),
    }));
    if (synthJobs.length === 0) { this.emit('narration.none', 'SYNTHESIZING', { reason: 'no_synth' }); this.fail('degraded', 'no_narration'); return { ok: false, reason: 'no_narration' }; }
    // No commit-gated cue forced a resolve — fold the render in the BACKGROUND so the board's commit is
    // still recorded (lastAcks + render.committed) behind the spoken answer, without blocking playback.
    if (render === null) void resolveRender();

    // 8) PREBUFFER + SPEAK. All chunks begin synthesis now. Playback begins as
    // soon as chunk zero is ready; later chunks continue rendering behind it.
    this.playbackGeneration = gen;
    const narrationResults = [];
    const synthFailures = [];
    let speaking = false;
    for (const { cue, promise } of synthJobs) {
      const synth = await promise;
      if (synth?.tempArtifact) this.tempArtifacts.add(synth.tempArtifact);
      // A streamed reply (voice-stream.mjs) voices its next piece in the background: a superseded turn stops it.
      if (superseded()) { try { synth?.result?.stream?.cancel?.('superseded'); } catch { /* */ } return this.abortTurn(gen, 'superseded_after_kokoro'); }
      if (!synth || synth.ok === false || !synth.result || !(synth.result.durationMs > 0) || !(synth.result.sampleRate > 0)) { synthFailures.push(String(synth?.reason || 'no_audio').slice(0, 80)); this.emit('narration.synth_failed', 'SYNTHESIZING', { cueId: cue.cueId, reason: synth?.reason || 'no_audio' }); continue; }
      this.emit('narration.synthesized', 'SYNTHESIZING', { cueId: cue.cueId, sampleRate: synth.result.sampleRate, durationMs: synth.result.durationMs, samples: synth.result.samples, realMs: synth.result.synthesisLatencyMs ?? null, textLen: (cue.text || '').length, text: (cue.text || '').slice(0, 90), audioDigest: synth.result.audioDigest });
      if (!speaking) { this.transition('SPEAKING', 'prebuffer_ready'); speaking = true; }
      const result = synth.result;
      narrationResults.push({ cue, result });
      if (superseded()) { try { result.stream?.cancel?.('superseded'); } catch { /* */ } return this.abortTurn(gen, 'superseded_before_playback'); }
      this.speakingCueText = cue.text || '';
      this.playbackStartedAtMs = this.clock();
      // A streamed cue's durationMs is its FIRST piece (the audio in hand); truncation needs the whole cue.
      this.playbackCueDurationMs = result.estimatedTotalMs || result.durationMs;
      this.emit('playback.cue_start', 'SPEAKING', { cueId: cue.cueId, durationMs: result.durationMs, evidenceToPlaybackMs: Math.max(0, this.clock() - evidenceReadyAt) });
      const played = await this.runners.playback.play({ cueId: cue.cueId, result, generation: gen });
      // What Solomon just said, for the next capture's echo-prefix strip (stripEchoedNarrationPrefix).
      this.lastNarrationText = `${this.lastNarrationGen === gen ? `${this.lastNarrationText} ` : ''}${cue.text || ''}`.slice(-1200);
      this.lastNarrationGen = gen;
      this.lastNarrationEndedAtMs = this.clock();
      // Cleared the moment the cue ends. A stale cue text would keep suppressing
      // interrupts after Solomon stopped saying the phrase — the old blanket
      // behaviour returning through the back door.
      this.speakingCueText = '';
      this.playbackStartedAtMs = null;
      this.lastSpokeEndedAtMs = this.clock();
      this.lastSpokenText = String(cue.text || '').slice(0, 400);
      this.playbackCueDurationMs = null;
      if (superseded()) return this.abortTurn(gen, 'superseded_during_playback');
      if (played?.ok === false) {
        // A reply that could not be SPOKEN is not a broken EAR. Parking in DEGRADED here (2026-09-27
        // 04:12, renderer_speech_failed) left voice deaf for every question after it. Stop this turn's
        // audio, say why in the trace, and stay ARMED so the next wake or tap is heard normally.
        const reason = played.reason || 'playback_failed';
        this.generation += 1;
        try { this.runners.playback.stop({ reason: `speech_failed:${reason}` }); } catch { /* nothing to stop */ }
        this.zeroizeAudio();
        this.emit('playback.failed', 'SPEAKING', { cueId: cue.cueId, reason });
        this.transition('ARMED_LOCAL', 'speech_failed_stay_armed');
        void this.pipelineStage('spoken', gen);
        return { ok: false, reason };
      }
      this.emit('playback.cue_end', 'SPEAKING', { cueId: cue.cueId, runtimeVersion: result.runtimeVersion, audible: played?.audible === true, ...(played?.streamed ? { streamed: played.streamed } : {}) });
    }
    if (!speaking) {
      // THE ANSWER EXISTS, ONLY ITS VOICE FAILED (every cue's synthesis failed — e.g. Kokoro timing out under
      // swap). That is a per-turn TTS failure, not a broken ear: parking in DEGRADED here (2026-09-28 08:50)
      // left wake words, finished-task lines and typed-answer narration dead for ~1.5 h until a manual re-arm.
      // Fence this turn's late synthesis, show the answer as text (the caller has the packet) and stay ARMED.
      // The caller decides whether the TTS runtime itself needs a background re-warm (ttsFailed + reasons).
      this.emit('narration.none', 'SYNTHESIZING', { reason: 'no_synth' });
      this.generation += 1;
      try { this.runners.playback.stop({ reason: 'synth_failed' }); } catch { /* nothing to stop */ }
      this.zeroizeAudio();
      this.transition('ARMED_LOCAL', 'synth_failed_stay_armed');
      void this.pipelineStage('spoken', gen);
      return { ok: false, reason: 'no_narration', ttsFailed: true, synthFailures, transcript, packet: governed.packet, answerEvidence: governed.answerEvidence ?? null, finalState: this.state };
    }

    // 9) HOT_WINDOW or ARMED_LOCAL.
    this.enterFollowUp('narration_complete');
    // PIPELINE: speak → release TTS. Every cue has finished playing; Kokoro refuses while anything still voices.
    void this.pipelineStage('spoken', gen);
    // answerEvidence rides along so the renderer can show a SPOKEN answer's evidence on the same
    // surface as a typed one. Null when the governed surface returned none — never fabricated here.
    // acks come from THIS turn only: the awaited commit-gated render (`render`), or this turn's own
    // background commit (guarded by responseId). A prior turn's acks are never returned as fallback.
    const ownAcks = (render && render.acks) || (this.lastAcksResponseId === this.responseId ? this.lastAcks : null) || [];
    return { ok: true, transcript, packet: governed.packet, answerEvidence: governed.answerEvidence ?? null, acks: ownAcks, narration: narrationResults.map((n) => n.cue.cueId), finalState: this.state };
  }

  /** The addressee trigger for the turn in hand: how capture was opened. */
  addresseeTrigger(context) {
    if (context.source === 'push_to_talk') return 'push_to_talk';
    // Opened for a name the detector heard a moment earlier: a wake, not a nameless follow-up.
    if (this.turnOpenedBy === 'deferred_wake') return 'wake';
    if (context.source === 'session' && this.turnOpenedBy === 'clap') return 'clap';
    return context.source || 'session';
  }

  /** The live inputs the addressee classifier reads (no audio, no embedding — verdicts only). */
  addresseeInput(transcript, context) {
    const now = this.clock();
    const owner = context.owner || {};
    const spk = context.speaker || null;
    let live = {};
    try { live = this.addressee.context?.() || {}; } catch { live = {}; }
    // A deferred wake's name was spoken BEFORE this capture opened, so it is not in these words — the
    // same position as the wake phrase STT strips into `invocation`. Hand the check the name it heard.
    const invocation = transcript?.invocation
      || (this.turnOpenedBy === 'deferred_wake' ? `${addressName(this.wakePhrase()).replace(/^./, (c) => c.toUpperCase())},` : null);
    return {
      text: [invocation, transcript?.text ?? transcript].filter(Boolean).join(' ').trim(),
      trigger: this.addresseeTrigger(context),
      names: live.names,
      msSinceSolomonSpoke: this.lastSpokeEndedAtMs === null ? null : Math.max(0, now - this.lastSpokeEndedAtMs),
      solomonLastSaid: this.lastSpokenText || null,
      gaze: live.gaze ?? null,
      windowFocused: live.windowFocused ?? null,
      onCall: live.onCall === true,
      // Only a MEASURED verdict counts; too-short / not-enrolled / unavailable stay unknown.
      ownerMatch: owner.reason === 'owner_match' ? true : owner.reason === 'owner_mismatch' ? false : null,
      speakerMatch: !spk ? null : spk.accepted === true ? true
        : (spk.reason === 'unrelated_voice' || spk.reason === 'different_registered_speaker') ? false : null,
      otherVoicesRecent: this.lastForeignVoiceAtMs !== null && now - this.lastForeignVoiceAtMs < OTHER_VOICES_WINDOW_MS,
    };
  }

  async checkAddressee({ transcript, context }) {
    const text = String(transcript?.text ?? transcript ?? '');
    // 1) A pending "Did you mean me?" — this utterance may BE the answer.
    const pending = this.pendingAddressCheck;
    if (pending && this.clock() > pending.expiresAtMs) this.clearAddressCheck('expired');
    else if (pending) {
      // The answer has to come from the voice that was asked (or an unmeasured one) — a
      // different person's "yes" never releases someone else's held words.
      const otherVoice = context.speaker?.accepted === false
        && (context.speaker.reason === 'unrelated_voice' || context.speaker.reason === 'different_registered_speaker');
      if (!otherVoice && isAddressConfirmation(text)) {
        this.pendingAddressCheck = null;
        this.emit('address.confirmed', this.state, { checkId: pending.id, by: 'voice' });
        try { this.addressee.onResolved?.({ id: pending.id, outcome: 'confirmed', by: 'voice' }); } catch { /* presentation only */ }
        return { outcome: 'resume', transcript: pending.transcript, context: { ...pending.context, addressConfirmedBy: 'voice' } };
      }
      if (isAddressRejection(text)) {
        this.clearAddressCheck('declined', 'voice');
        this.zeroizeAudio();
        this.returnToListening('address_declined');
        return { outcome: 'stop', result: { ok: true, notAddressed: true, disposition: 'address_declined', finalState: this.state } };
      }
      this.clearAddressCheck('superseded');
    }
    // 2) Decide.
    const input = this.addresseeInput(transcript, context);
    const t0 = this.clock();
    let decision;
    try { decision = await this.addressee.decide(input); } catch { decision = null; }
    // A classifier fault must not silently act OR silently drop: ask.
    if (!decision || !['addressed', 'not_addressed', 'ask'].includes(decision.verdict)) decision = { verdict: 'ask', reasons: ['classifier_unavailable'], score: null, nameUse: null };
    // Trace: verdict, score and the reason TAGS — never the words.
    this.emit('address.decision', this.state, {
      verdict: decision.verdict, score: decision.score ?? null, nameUse: decision.nameUse ?? null, trigger: input.trigger,
      reasons: (decision.reasons || []).slice(0, 12), source: decision.source || 'rules', latencyMs: this.clock() - t0,
    });
    context.addressee = { verdict: decision.verdict, score: decision.score ?? null };
    if (decision.verdict === 'addressed') return { outcome: 'proceed' };
    this.zeroizeAudio();
    if (decision.verdict === 'not_addressed') {
      this.returnToListening('not_addressed');
      return { outcome: 'stop', result: { ok: true, notAddressed: true, disposition: 'not_addressed', finalState: this.state } };
    }
    // ask — hold the words (in memory only, bounded by the TTL) and put the question on screen.
    this.addressCheckCount = (this.addressCheckCount || 0) + 1;
    const id = `addr:${this.voiceSessionId || 'voice'}:${this.addressCheckCount}`;
    this.pendingAddressCheck = { id, transcript, context: { ...context }, expiresAtMs: this.clock() + ADDRESS_CHECK_TTL_MS };
    try {
      this.addressee.onAsk?.({ id, text: String(transcript?.text ?? ''), heard: input.text, reasons: decision.reasons || [], expiresInMs: ADDRESS_CHECK_TTL_MS });
    } catch { /* presentation only */ }
    this.emit('address.asked', this.state, { checkId: id, expiresInMs: ADDRESS_CHECK_TTL_MS });
    this.returnToListening('address_check', { holdMs: ADDRESS_CHECK_LISTEN_MS });
    return { outcome: 'stop', result: { ok: true, notAddressed: true, addressCheck: { id }, disposition: 'address_check', finalState: this.state } };
  }

  /** Back to listening without a turn: the open follow-up window resumes if it had time left. */
  returnToListening(reason, { holdMs = 0 } = {}) {
    const now = this.clock();
    const resume = this.resumeHotWindowDeadlineMs;
    this.resumeHotWindowDeadlineMs = null;
    let deadline = resume !== null && resume > now ? resume : holdMs > 0 ? now + holdMs : null;
    // The operator called the name while this utterance was being decided: keep the mic open for
    // their next words without making them say it again.
    if (this.pendingDeferredWake() && (deadline === null || deadline < now + DEFERRED_WAKE_LISTEN_MS)) deadline = now + DEFERRED_WAKE_LISTEN_MS;
    if (deadline !== null) {
      this.hotWindowDeadlineMs = deadline;
      this.transition('HOT_WINDOW', reason, { followUpWindowSeconds: Math.round((deadline - now) / 1000), resumed: resume !== null && resume > now });
      return;
    }
    this.transition('ARMED_LOCAL', reason);
  }

  clearAddressCheck(outcome, by = null) {
    const pending = this.pendingAddressCheck;
    if (!pending) return;
    this.pendingAddressCheck = null;
    this.emit(`address.${outcome}`, this.state, { checkId: pending.id, by });
    try { this.addressee?.onResolved?.({ id: pending.id, outcome, by }); } catch { /* presentation only */ }
  }

  /**
   * The operator answered "Did you mean me?" on screen. Yes resumes the HELD voice turn —
   * the same words, the same owner verdict, the same governed path (never re-presented as
   * typed input). No drops it. Only while listening; a busy pipeline refuses.
   */
  async resolveAddressCheck(id, accept) {
    const pending = this.pendingAddressCheck;
    if (!pending || pending.id !== id) return { ok: false, reason: 'no_such_check' };
    if (this.clock() > pending.expiresAtMs) { this.clearAddressCheck('expired'); return { ok: false, reason: 'expired' }; }
    if (!accept) { this.clearAddressCheck('declined', 'screen'); return { ok: true, declined: true }; }
    if (this.state !== 'ARMED_LOCAL' && this.state !== 'HOT_WINDOW') return { ok: false, reason: `busy:${this.state}` };
    this.pendingAddressCheck = null;
    this.emit('address.confirmed', this.state, { checkId: id, by: 'screen' });
    try { this.addressee?.onResolved?.({ id, outcome: 'confirmed', by: 'screen' }); } catch { /* presentation only */ }
    this.hotWindowDeadlineMs = null;
    this.resumeHotWindowDeadlineMs = null;
    this.generation += 1; // fence anything still settling from the turn that asked
    const gen = this.generation;
    const superseded = () => this.generation !== gen;
    this.lastAcks = null;
    this.lastAcksResponseId = null;
    return this.completeAddressedTurn({ transcript: pending.transcript, context: { ...pending.context, addressConfirmedBy: 'screen' }, gen, superseded });
  }

  enterFollowUp(reason) {
    if (this.config.followUpWindowSeconds <= 0 && !this.config.openSessionUntilDismiss) { this.transition('ARMED_LOCAL', `${reason}:no_hot_window`); return; }
    // Open-session mode holds the follow-up window open up to a safety cap so the operator can keep
    // talking without re-waking; an agnostic dismiss (checked at transcript review) closes it earlier.
    const windowSeconds = this.config.openSessionUntilDismiss ? this.config.openSessionMaxSeconds : this.config.followUpWindowSeconds;
    this.hotWindowDeadlineMs = this.clock() + windowSeconds * 1000;
    this.transition('HOT_WINDOW', reason, { followUpWindowSeconds: windowSeconds, openSession: this.config.openSessionUntilDismiss });
  }

  abortTurn(gen, reason) {
    // A superseding generation already ran (interrupt/failure). Do not overwrite its state.
    this.emit('turn.aborted', this.state, { reason, abortedGeneration: gen });
    return { ok: false, reason, aborted: true };
  }

  /**
   * Abandon a just-accepted turn whose capture held no speech (false barge / phantom
   * trigger), WITHOUT running VAD/STT/governed/synth. Returns to the follow-up window
   * so the operator can simply speak, instead of the machine burning a full dead cycle.
   */
  abandonTurn(reason) {
    if (this.state !== 'WAKE_ACCEPTED' && this.state !== 'CAPTURING_COMMAND') return false;
    this.zeroizeAudio();
    this.emit('turn.abandoned', this.state, { reason });
    // ARMED_LOCAL is the legal fallback from WAKE_ACCEPTED/CAPTURING_COMMAND (same as a
    // no-speech VAD timeout). A live clap-session keeps listening from here: open-mic
    // follow-ups (noteSessionSpeech) fire in ARMED_LOCAL just as in HOT_WINDOW.
    this.transition('ARMED_LOCAL', 'abandoned');
    return true;
  }

  // --- interruption ("Solomon stop") -----------------------------------------
  /**
   * Live interrupt. Stops the ONE playback stream, cancels outstanding Kokoro work,
   * preserves the packet / render acks / evidence / mission / response, and enters
   * HOT_WINDOW (or ARMED_LOCAL) through the canonical state machine.
   */
  requestInterrupt(evt = {}) {
    // A new human turn supersedes every expensive post-capture stage, not only
    // playback. The underlying HTTP/STT call may be physically uncancellable, but
    // the generation fence rejects its late result and the microphone can reopen.
    const interruptibleStates = new Set([
      'VAD_ACTIVE', 'TRANSCRIBING', 'TRANSCRIPT_REVIEW', 'SUBMITTING_GOVERNED_TURN',
      'ACKNOWLEDGING', 'WAITING_FOR_EVIDENCE', 'WAITING_FOR_RENDER_COMMIT', 'SYNTHESIZING', 'SPEAKING',
    ]);
    if (!interruptibleStates.has(this.state)) {
      this.emit('interrupt.ignored', this.state, { reason: `not_interruptible:${this.state}` });
      return false;
    }
    this.counters.interrupts += 1;
    const atMs = this.clock();
    this.generation += 1; // supersede all in-flight stage work (late results rejected)
    try { this.runners.stt.cancel?.(); } catch { /* cancel active recognition */ }
    try { this.runners.playback.stop({ reason: 'interrupt' }); } catch { /* */ }
    try { this.runners.governedTurn.cancel?.({ generation: this.generation, reason: 'interrupt' }); } catch { /* */ }
    // Pass the NEW (post-bump) generation so the runner drops any queued synth for the
    // superseded turn and abandons the in-flight one immediately — otherwise the warm
    // Kokoro process ran every superseded cue to completion and re-synthesized the same
    // sentence 3x (~10s wasted) behind the barge.
    try { this.runners.kokoro.cancel?.(this.generation); } catch { /* */ }
    const playedMs = this.playbackStartedAtMs === null
      ? 0
      : Math.max(0, Math.min(this.playbackCueDurationMs ?? Infinity, atMs - this.playbackStartedAtMs));
    if (this.speakingCueText) {
      this.emit('conversation.item.truncated', this.state, {
        responseId: this.responseId,
        audioEndMs: playedMs,
        unplayedMs: this.playbackCueDurationMs == null ? null : Math.max(0, this.playbackCueDurationMs - playedMs),
      });
    }
    if (this.speakingCueText) { this.lastSpokeEndedAtMs = atMs; this.lastSpokenText = String(this.speakingCueText).slice(0, 400); }
    this.playbackStartedAtMs = null;
    this.playbackCueDurationMs = null;
    this.transition('INTERRUPTED', 'interrupt', {
      phraseId: evt.phraseId || 'solomon_stop',
      preservedPacketId: this.lastPacket?.packetId || null,
      preservedResponseId: this.responseId,
      preservedMissionId: this.missionId,
      preservedAcks: (this.lastAcks || []).length,
      interruptLatencyMs: typeof evt.detectedAtMs === 'number' ? atMs - evt.detectedAtMs : null,
    });
    this.enterFollowUp('post_interrupt');
    return true;
  }

  // --- suspension / teardown -------------------------------------------------
  suspend(reason) {
    this.generation += 1;
    try { this.runners.stt.cancel?.(); } catch { /* cancel active recognition */ }
    try { this.runners.playback.stop?.({ reason: 'suspend' }); } catch { /* */ }
    try { this.runners.wake.stop?.(); } catch { /* */ }
    this.zeroizeAudio();
    this.hotWindowDeadlineMs = null;
    this.releaseOwners();
    this.transition('STANDBY', `suspend:${reason}`);
  }

  /**
   * Final lifecycle teardown. Unlike suspend(), this retires warm model processes;
   * callers that are closing a runtime or test graph must use this so a successful
   * voice path cannot leave Kokoro/wake nodes alive and block the next path.
   */
  dispose(reason = 'dispose') {
    this.generation += 1;
    try { this.runners.playback.stop?.({ reason }); } catch { /* */ }
    try { this.runners.governedTurn.cancel?.({ generation: this.generation, reason }); } catch { /* */ }
    try { this.runners.kokoro.cancel?.(this.generation); } catch { /* */ }
    try { this.runners.stt.dispose?.(); } catch { /* */ }
    try { this.runners.kokoro.dispose?.(); } catch { /* */ }
    try { this.runners.wake.stop?.(); } catch { /* */ }
    this.zeroizeAudio();
    this.hotWindowDeadlineMs = null;
    this.releaseOwners();
    if (this.state !== 'STANDBY') this.transition('STANDBY', `dispose:${reason}`);
  }

  /** Report temp artifacts still tracked (for the cleanup proof). */
  outstandingTempArtifacts() { return [...this.tempArtifacts]; }
  clearTempArtifact(p) { this.tempArtifacts.delete(p); }
}

// --- helpers -----------------------------------------------------------------
const PLAYBACK_OVERLAP = new Set(['NONE', 'OVERLAP', 'UNKNOWN']);
const PAD_STATES = new Set(['PASS', 'FAIL', 'UNAVAILABLE']);
/** Measured speech length from the endpoint/VAD. Unknown ⇒ 0, which the owner gate reads as too_short (fail closed). */
function resolveSpeechMs(vad) {
  const v = Number(vad?.speechMs);
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
}
function clampFollowUp(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.max(5, Math.min(60, Math.round(seconds)));
}
function countNodes(packet) {
  return (packet.renderPlan || []).reduce((n, c) => n + (c.nodes || []).length, 0);
}
function highlightIds(cue) {
  const h = cue.highlight || {};
  return [...new Set([...(h.nodeIds || []), ...(h.sourceIds || []), ...(h.proofGateIds || [])])];
}
