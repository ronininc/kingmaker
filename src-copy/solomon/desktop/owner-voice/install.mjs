// installOwnerVoice — the desktop owner-voice interface (architecture E5, WP6 → WP7).
//
// Main does:
//   const ownerVoice = await import('./owner-voice/install.mjs')
//     .then((m) => m.installOwnerVoice({ ipcMain, safeStorage, userDataDir, attestationKeyHex,
//                                       isAuthoritativeSender, createSpeakerBridge, log }))
//     .catch(() => null);
// and hands the result to the orchestrator (opts.ownerVoice) and the live runners (deps.ownerVoice).
// If this module is absent or throws, there is no attestation: every voice turn is unverified.
//
// Everything Electron is INJECTED (ipcMain, safeStorage, the sender check), so this module and its
// siblings import no Electron and are exercised hermetically by tests/owner-voice-*.
//
// IPC (authoritative window only — the voice path can never reach these handlers):
//   solomon:owner-voice:status | enroll-start | enroll-cancel | enroll-commit | forget
//   events → window: solomon:owner-voice:enroll-progress | status-changed (empty invalidation, pushed
//   to every authoritative window that reads status: on enrollment changes, an embedding-model change
//   and every speaker supervisor state change — crash, restart, give-up)
//
// Nothing here reads the speaker ROUTING registry; it stays routing-only (a static test enforces it).

import { join } from 'node:path';
import { composeEmbeddingModelId, createOwnerPrintStore, DEFAULT_EMBEDDING_MODEL_ID, isFiniteVector, l2normalize } from './owner-print-store.mjs';
import { createOwnerVoiceGate } from './owner-voice-gate.mjs';
import { createOwnerEnrollment, ENROLLMENT_LIMITS } from './owner-enrollment.mjs';
import { createSpeakerSupervisor } from './speaker-supervisor.mjs';
import { buildVoiceAttestationPayload, isValidAttestationKey, mintVoiceAttestation, VOICE_ATTESTATION_HEADER } from './voice-attestation.mjs';

export const OWNER_VOICE_IPC = Object.freeze({
  status: 'solomon:owner-voice:status',
  enrollStart: 'solomon:owner-voice:enroll-start',
  enrollCancel: 'solomon:owner-voice:enroll-cancel',
  enrollCommit: 'solomon:owner-voice:enroll-commit',
  forget: 'solomon:owner-voice:forget',
  progressEvent: 'solomon:owner-voice:enroll-progress',
  statusChangedEvent: 'solomon:owner-voice:status-changed',
});

function meanNormalized(vectors) {
  const list = (Array.isArray(vectors) && Array.isArray(vectors[0]) ? vectors : [vectors]).filter((v) => isFiniteVector(v));
  if (list.length === 0) return null;
  const dim = list[0].length;
  if (!list.every((v) => v.length === dim)) return null;
  const sum = new Array(dim).fill(0);
  for (const v of list) { const n = l2normalize(v); for (let i = 0; i < dim; i += 1) sum[i] += n[i]; }
  return l2normalize(sum);
}

/**
 * @param {{ ipcMain?: object, safeStorage: object, userDataDir: string, attestationKeyHex?: string,
 *           isAuthoritativeSender?: (event: any) => boolean, createSpeakerBridge?: () => any,
 *           log?: (tag: string, detail: object) => void, env?: object, embeddingModelId?: string,
 *           now?: () => number, random?: () => number, timers?: object }} opts
 */
export function installOwnerVoice({
  ipcMain, safeStorage, userDataDir, attestationKeyHex, isAuthoritativeSender, createSpeakerBridge,
  log, env = process.env, embeddingModelId, now = Date.now, random = Math.random, timers,
} = {}) {
  if (!userDataDir) throw new Error('OWNER_VOICE_USERDATA_REQUIRED');
  const audit = (event, detail = {}) => { try { log?.('[owner-voice]', { event, ...detail }); } catch { /* logging never breaks voice */ } };
  // The embedding model's IDENTITY. Starts as the configured label; once the speaker sidecar reports
  // which model FILE it loaded (sha256, speaker.model_loaded), it becomes '<label>@sha256:<digest>'.
  // A print enrolled under another digest is then reenroll_required — the label alone cannot tell
  // two model files apart (scripts/solomon-provision-voice-models.mjs swaps the file, not the label).
  const modelLabel = String(embeddingModelId || env.SOLOMON_SPEAKER_MODEL_ID || DEFAULT_EMBEDDING_MODEL_ID);
  let modelId = modelLabel;
  const store = createOwnerPrintStore({ dir: join(userDataDir, 'owner-voice'), safeStorage, env });
  store.load({ embeddingModelId: modelId });

  // Solomon's own TTS print ("anti-print") — used to reject self echo at the gate and during
  // enrollment. Sealed with the owner record when one exists; otherwise held in memory only.
  // ALWAYS A PRIVATE COPY, never the store's cached array: the store zero-fills its cache in place on
  // load/save/forget (biometric hygiene), and an aliased anti-print would silently become all zeros
  // after one Settings "Delete" — disabling matches_self and the gate's self_echo. Handed out as a copy
  // too, so no caller can mutate it.
  const copyVec = (v) => (Array.isArray(v) ? v.slice() : null);
  let selfPrint = copyVec(store.current()?.selfPrint);
  const getSelfPrint = () => copyVec(selfPrint);

  const gate = createOwnerVoiceGate({ store, env, getSelfPrint });
  let enrollment = null;
  // Every window that read status, by its sender. Declared before the supervisor, which reports into it.
  const statusObservers = new Map();
  // Called by the supervisor BEFORE it hands back the first embedding from a (re)loaded model, so the
  // gate never compares an embedding with a print from a different embedding space.
  function onModelIdentity(identity) {
    const next = composeEmbeddingModelId(modelLabel, identity?.checksum);
    if (next === modelId) return;
    const previous = modelId;
    modelId = next;
    // The model changed under a running enrollment (a restart loaded another file): its samples
    // would span two embedding spaces. The first identification (label → label@digest) is not a change.
    if (previous !== modelLabel && enrollment?.active) { enrollment.cancel(); audit('enroll_cancelled', { reason: 'embedding_model_changed' }); }
    const st = store.load({ embeddingModelId: modelId });
    audit('embedding_model_identified', { digest: `${String(identity?.checksum).slice(0, 12)}…`, state: st.state });
    pushStatusChanged();
  }
  // A speaker crash / restart / give-up changes status().speaker: tell the watching windows.
  const supervisor = createSpeakerSupervisor({ createSpeakerBridge, log, env, onModelIdentity, onStateChange: () => pushStatusChanged(), ...(timers ? { timers } : {}) });

  let progressSender = null;
  // An invalidation only: no print, sample, identity, key or attestation crosses this event.
  // Re-check each window's authority when publishing; a window that lost it (or closed) is dropped.
  function pushStatusChanged() {
    for (const [sender, event] of [...statusObservers]) {
      try {
        if (isAuthoritativeSender?.(event) !== true || sender?.isDestroyed?.()) { statusObservers.delete(sender); continue; }
        sender.send(OWNER_VOICE_IPC.statusChangedEvent, {});
      } catch { /* presentation only; that window's next guarded status read catches up */ }
    }
  }
  const pushProgress = (progress) => {
    const target = progressSender;
    if (!target) return;
    try {
      if (typeof target.isDestroyed === 'function' && target.isDestroyed()) { progressSender = null; return; }
      target.send(OWNER_VOICE_IPC.progressEvent, progress);
    } catch { /* presentation only */ }
  };
  enrollment = createOwnerEnrollment({ store, embeddingModelId: () => modelId, getSelfPrint, env, random, now, onChange: pushProgress });

  function status() {
    const s = store.status();
    const sealing = s.sealingAvailable ? 'available' : 'unavailable';
    let state = s.state;
    if (!s.enrolled && sealing === 'unavailable') state = 'sealing_unavailable';
    return {
      ok: true,
      available: true,
      state,
      enrolled: s.enrolled,
      sealing,
      canEnroll: sealing === 'available',
      enrolledAt: s.enrolledAt,
      sampleCount: s.sampleCount,
      threshold: s.threshold,
      ownerEnrollmentId: s.ownerEnrollmentId,
      embeddingModelId: modelId,
      attestation: isValidAttestationKey(attestationKeyHex) ? 'configured' : 'missing',
      speaker: supervisor.status(),
      enrollment: enrollment.progress(),
      limits: { minAccepted: ENROLLMENT_LIMITS.minAccepted, targetSamples: ENROLLMENT_LIMITS.targetSamples, minSpeechMs: ENROLLMENT_LIMITS.minSpeechMs },
    };
  }

  /**
   * Mint the solvox2 header value for the EXACT text the live runner will POST as body.userText.
   * Returns null (→ no header → unverified voice) when there is no valid per-launch key or the
   * decision is malformed. Never throws.
   */
  function mintAttestation({ utteranceId, voiceSessionId, transcript, decision, speechMs, capturedDuringNarration, playbackOverlap, pad } = {}) {
    if (!isValidAttestationKey(attestationKeyHex)) return null;
    try {
      const decidedAt = decision && typeof decision.decidedAt === 'string' && !Number.isNaN(Date.parse(decision.decidedAt)) ? decision.decidedAt : null;
      const payload = buildVoiceAttestationPayload({
        utteranceId, voiceSessionId, transcript, decision, speechMs,
        capturedAt: decidedAt || new Date(now()).toISOString(),
        capturedDuringNarration, playbackOverlap, pad,
      });
      return mintVoiceAttestation(attestationKeyHex, payload);
    } catch { return null; }
  }

  /** Record Solomon's own voice print (one or more embeddings of its TTS). */
  function setSelfPrint(embeddings) {
    const vec = meanNormalized(embeddings);
    if (!vec) return { ok: false, reason: 'bad_embedding' };
    selfPrint = vec.slice();
    try { if (store.current()) store.saveSelfPrint(vec.slice()); } catch (e) { audit('self_print_not_sealed', { reason: e?.code || 'save_failed' }); }
    audit('self_print_set', { sealed: !!store.current()?.selfPrint });
    return { ok: true };
  }

  // ── IPC (authoritative window only) ──────────────────────────────────────────────────────────
  const registered = [];
  const guard = (channel, fn) => async (event, ...args) => {
    let allowed = false;
    try { allowed = typeof isAuthoritativeSender === 'function' && isAuthoritativeSender(event) === true; } catch { allowed = false; }
    if (!allowed) { audit('ipc_refused', { channel, reason: 'UNAUTHORIZED_WINDOW' }); return { ok: false, reason: 'UNAUTHORIZED_WINDOW' }; }
    try {
      const result = await fn(event, ...args);
      if (channel !== OWNER_VOICE_IPC.status && result?.ok === true) pushStatusChanged();
      return result;
    } catch (e) { return { ok: false, reason: e?.code || 'owner_voice_error' }; }
  };
  const handlers = {
    [OWNER_VOICE_IPC.status]: (event) => { if (event?.sender) statusObservers.set(event.sender, event); return status(); },
    [OWNER_VOICE_IPC.enrollStart]: (event) => {
      if (!store.sealingAvailable()) { audit('enroll_refused', { reason: 'SEALING_UNAVAILABLE' }); return { ok: false, reason: 'SEALING_UNAVAILABLE', status: status() }; }
      progressSender = event && event.sender ? event.sender : null;
      const progress = enrollment.start();
      audit('enroll_started', { prompts: progress.prompts.length });
      return { ok: true, progress, status: status() };
    },
    [OWNER_VOICE_IPC.enrollCancel]: () => {
      const r = enrollment.cancel();
      if (r.cancelled) audit('enroll_cancelled', {});
      return { ok: true, cancelled: r.cancelled, status: status() };
    },
    [OWNER_VOICE_IPC.enrollCommit]: () => {
      const r = enrollment.commit();
      if (r.ok) audit('enrolled', { ownerEnrollmentId: r.status?.ownerEnrollmentId, sampleCount: r.sampleCount, meanPairwise: r.meanPairwise, minPairwise: r.minPairwise });
      else audit('enroll_commit_refused', { reason: r.reason });
      return { ...r, status: status() };
    },
    [OWNER_VOICE_IPC.forget]: () => {
      enrollment.cancel();
      const prior = store.status().ownerEnrollmentId;
      const r = store.forget();
      audit('forgotten', { ownerEnrollmentId: prior, removed: r.removed });
      return { ok: true, removed: r.removed, status: status() };
    },
  };
  if (ipcMain && typeof ipcMain.handle === 'function') {
    for (const [channel, fn] of Object.entries(handlers)) {
      try { ipcMain.removeHandler?.(channel); } catch { /* not registered yet */ }
      ipcMain.handle(channel, guard(channel, fn));
      registered.push(channel);
    }
  }

  function dispose() {
    statusObservers.clear();
    progressSender = null;
    for (const channel of registered.splice(0)) { try { ipcMain.removeHandler?.(channel); } catch { /* */ } }
    try { enrollment.cancel(); } catch { /* */ }
    supervisor.stop();
  }

  audit('installed', { state: store.status().state, sealing: store.sealingAvailable() ? 'available' : 'unavailable', attestation: isValidAttestationKey(attestationKeyHex) ? 'configured' : 'missing', embeddingModelId: modelId });

  // The enrollment object the orchestrator sees exposes ONLY what enrollment-mode sampling needs.
  // start/commit/forget are reachable solely through the guarded IPC above.
  const enrollmentForVoicePath = Object.freeze({
    get active() { return enrollment.active; },
    addSample: (sample) => enrollment.addSample(sample),
    progress: () => enrollment.progress(),
  });

  return {
    attestationHeader: VOICE_ATTESTATION_HEADER,
    gate: Object.freeze({ evaluate: (input) => gate.evaluate(input) }),
    mintAttestation,
    supervisor: Object.freeze({ identify: supervisor.identify, warm: supervisor.warm, stop: supervisor.stop, status: supervisor.status }),
    enrollment: enrollmentForVoicePath,
    status,
    setSelfPrint,
    dispose,
    ipcChannels: OWNER_VOICE_IPC,
  };
}
