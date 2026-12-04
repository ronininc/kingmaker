// Pure deployment-posture classifier for Settings → Voice & Personality (item 9)
// and the mic-readiness IPC. Speech can be packaged self-contained while the
// reasoner (Ollama) remains an EXTERNAL local dependency — the honest label for
// that build is "Packaged voice · External local reasoner"
// (PACKAGED_VOICE_EXTERNAL_REASONER). This classifier NEVER reports
// FULLY_SELF_CONTAINED while the reasoner is external, and never reports a
// packaged posture in a non-packaged (developer) session.
//
// Kept pure (all inputs injected, no I/O) so the label strings are unit-tested.

/**
 * @param {object} o
 * @param {boolean} o.packaged        - app.isPackaged (true = the real Solomon.app)
 * @param {boolean} o.speechPackaged  - wake + STT + TTS executables all present in the bundle
 * @param {boolean} [o.reasonerExternal=true] - the local reasoner (Ollama) is an external dependency
 * @returns {{ classification: string, label: string, speech: string, reasoner: string }}
 */
export function classifyDeployment({ packaged = false, speechPackaged = false, reasonerExternal = true } = {}) {
  const reasoner = reasonerExternal ? 'EXTERNAL_LOCAL' : 'PACKAGED';
  // A developer / non-packaged session never claims a packaged posture.
  if (!packaged) {
    return { classification: 'DEV_SESSION', label: 'Developer session · external runtimes', speech: 'DEV', reasoner };
  }
  // Packaged app, but a speech runtime is missing → truthful partial state.
  if (!speechPackaged) {
    return { classification: 'PARTIAL_SPEECH', label: 'Packaged voice incomplete · external reasoner', speech: 'PARTIAL', reasoner };
  }
  // Speech fully packaged; reasoner external → the one honest label.
  if (reasonerExternal) {
    return { classification: 'PACKAGED_VOICE_EXTERNAL_REASONER', label: 'Packaged voice · External local reasoner', speech: 'PACKAGED', reasoner };
  }
  // Only if a reasoner were ALSO genuinely packaged.
  return { classification: 'FULLY_SELF_CONTAINED', label: 'Fully self-contained', speech: 'PACKAGED', reasoner };
}
