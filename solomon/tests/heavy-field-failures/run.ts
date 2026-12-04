import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-heavy-field-failures-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');

async function main(): Promise<void> {
try {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initRealityGraphStorage } = await import('../../server/src/reality_engine/reality-construction-engine.js');
  const { initVerificationRuntimeStorage } = await import('../../server/src/verification/verification-runtime.js');
  const { initRuntimeOrchestratorStorage, executeRuntimeRequest } = await import('../../server/src/runtime_orchestrator/runtime-orchestrator.js');
  const { processGovernedVoiceWorkflow } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { resolvePerplexityRoutingMode } = await import('../../server/src/providers/perplexity/execute.js');
  const {
    __resetSpatialGodotCompatibilityCircuit,
    recordSpatialGodotCompatibilityFailure,
    spatialGodotCompatibilityAvailability,
  } = await import('../../server/src/routes/spatial.js');
  const { answerFromGovernedEvaluation, answerWithSpokenSources, buildLiveSpeechRunners } = await import('../../desktop/packaged-speech-live-runners.mjs');
  const { createAmbientContextBuffer } = await import('../../desktop/ambient-context.mjs');
  const { isKnownWhisperHallucination } = await import('../../desktop/packaged-speech-runners.mjs');

  initDb();
  initCommandRuntimeStorage();
  initDigitalTwinStorage();
  initRealityGraphStorage();
  initVerificationRuntimeStorage();
  initRuntimeOrchestratorStorage();

  const transcript = 'What happened in AI this week?';
  const runtime = await executeRuntimeRequest({
    tenantId: 'primary',
    userId: 'operator',
    inputMode: 'voice',
    input: transcript,
  });
  assert.ok(runtime.narrationSegments.length > 0, 'voice turn must produce a narration plan');
  assert.ok(
    runtime.narrationSegments.every((segment) => !segment.text.toLowerCase().includes(transcript.toLowerCase())),
    'the runtime must not narrate the submitted transcript back as its answer',
  );

  const governed = processGovernedVoiceWorkflow({
    tenantId: 'primary', userId: 'operator', transcript, mode: 'voice',
  });
  assert.equal(governed.workflowRoute, 'research', '"this week" current-events prompts must route to research');
  assert.equal(
    resolvePerplexityRoutingMode({ tenantId: 'primary', userId: 'operator', query: transcript } as any),
    'optional',
    'current-events prompts must request governed retrieval when available',
  );

  const evaluated = answerFromGovernedEvaluation({
    executiveSummary: 'A governed answer backed by the evaluation record.',
    answer: 'lower-priority answer',
  });
  assert.equal(evaluated, 'A governed answer backed by the evaluation record.');
  assert.notEqual(evaluated, transcript, 'packaged speech must select the evaluated result, not the transcript');
  const sourcedSpokenAnswer = answerWithSpokenSources({
    narratedSummary: evaluated,
    answerEvidence: {
      sources: [{
        label: 'AI research update',
        url: 'https://example.test/articles/ai-research-update',
        state: 'ONLINE_PROVEN',
      }],
    },
  });
  assert.equal(
    sourcedSpokenAnswer,
    `${evaluated} Sources used: AI research update from example.test.`,
    'spoken answers must name accepted sources without reading proof plumbing',
  );

  const posted: Array<{ path: string; body: any }> = [];
  const rendererEvents: Array<{ channel: string; payload: any }> = [];
  const ambientContext = createAmbientContextBuffer();
  const live = buildLiveSpeechRunners({
    paths: { sttExecutable: '/missing/stt', sttModel: '/missing/stt-model', vadModel: '/missing/vad-model', ttsExecutable: '/missing/tts', ttsModel: '/missing/tts-model', ttsVoices: '/missing/voices' },
    startWakeSidecar: () => ({ ok: false, reason: 'not-needed-in-regression' }), stopWakeSidecar: () => {}, getWakeState: () => 'UNAVAILABLE',
    voiceSessionId: 'heavy-field-test', audioSessionId: 'heavy-field-audio', tenantId: 'primary', userId: 'operator',
    ambientContext,
    log: () => {}, sendToRenderer: (channel: string, payload: any) => rendererEvents.push({ channel, payload }),
    httpPost: async (path: string, body: any) => {
      posted.push({ path, body });
      if (path === '/api/conversation/turn') return { ok: true, status: 200, json: { data: { groundedResponsePacket: { packetId: 'packet-1', narrationPlan: [{ cueId: 'trace-cue', text: 'trace only' }], renderPlan: [] }, conversationResult: { missionId: 'mission-1', disposition: 'ANSWERED' } } } };
      if (path === '/api/evaluate') return { ok: true, status: 200, json: { data: { decisionId: 'decision-1', executiveSummary: evaluated, answerEvidence: { sources: [] } } } };
      if (path === '/api/guardrails/verify-spoken') return { ok: true, status: 200, json: { data: { safeToAssert: true, unsupportedClaims: [] } } };
      return { ok: false, status: 404, json: {} };
    },
  });
  const liveTurn = await live.governedTurn.submit({ transcript: { text: transcript, utteranceId: 'utterance-1' }, context: {}, missionId: null });
  assert.equal(liveTurn.ok, true);
  assert.equal(liveTurn.packet.narrationPlan[0].text, evaluated, 'the audible packet must contain the governed evaluated answer');
  assert.deepEqual(posted.slice(0, 2).map((entry) => entry.path).sort(), ['/api/conversation/turn', '/api/evaluate']);
  assert.equal(posted.find((entry) => entry.path === '/api/evaluate')?.body.structuredInputs.retrievalPolicy, 'optional');
  const isolatedConversationId = posted.find((entry) => entry.path === '/api/evaluate')?.body.conversationId;
  assert.equal(isolatedConversationId, 'heavy-field-test:isolated:utterance-1', 'an unverified voice turn must not inherit session context');
  assert.equal(posted.find((entry) => entry.path === '/api/conversation/turn')?.body.conversationId, isolatedConversationId);
  assert.equal(posted.find((entry) => entry.path === '/api/evaluate')?.body.sessionId, isolatedConversationId);
  assert.equal(ambientContext.stats({ scopeId: 'heavy-field-test' }).buffered, 0, 'unverified speech must not enter inherited context');

  posted.length = 0;
  rendererEvents.length = 0;
  // [WP6] the orchestrator's accepted session-routing decision carries accepted:true (a verified
  // SPEAKER now requires it — see isVerifiedSpeaker in desktop/packaged-speech-live-runners.mjs).
  const verifiedContext = { speaker: { accepted: true, enrolled: true, similarity: 1, reason: 'enrolled_addressed_speaker' } };
  await live.governedTurn.submit({ transcript: { text: 'the alpha meeting is reviewing wholesale terms', utteranceId: 'utterance-2' }, context: verifiedContext, missionId: null });
  await live.governedTurn.submit({ transcript: { text: 'summarize the alpha meeting', utteranceId: 'utterance-3' }, context: verifiedContext, missionId: null });
  const verifiedPosts = posted.filter((entry) => entry.path === '/api/evaluate');
  assert.equal(verifiedPosts.length, 2);
  assert.ok(verifiedPosts.every((entry) => entry.body.conversationId === 'heavy-field-test' && entry.body.sessionId === 'heavy-field-test'), 'verified turns must remain in their explicit meeting scope');
  const inherited = rendererEvents.find((entry) => entry.channel === 'solomon:voice:ambient-context');
  assert.match(String(inherited?.payload.fragments?.[0]?.text || ''), /alpha meeting/, 'verified follow-up may inherit only its meeting context');
  assert.equal(rendererEvents.find((entry) => entry.channel === 'solomon:voice:answer-ready')?.payload.answerText, evaluated);
  assert.equal(isKnownWhisperHallucination('İzlediğiniz için teşekkürler.'), true);
  assert.equal(isKnownWhisperHallucination('Tell me why videos say thanks for watching'), false);

  __resetSpatialGodotCompatibilityCircuit();
  assert.equal(spatialGodotCompatibilityAvailability('tenant-a', 1_000).available, true);
  recordSpatialGodotCompatibilityFailure('tenant-a', 1_000);
  const suppressed = spatialGodotCompatibilityAvailability('tenant-a', 1_001);
  assert.equal(suppressed.available, false, 'a failed compatibility render must open the circuit');
  assert.ok(suppressed.retryAfterMs > 0 && suppressed.retryAfterMs <= 10 * 60_000);
  assert.equal(spatialGodotCompatibilityAvailability('tenant-b', 1_001).available, true, 'the circuit must be tenant-scoped');
  assert.equal(spatialGodotCompatibilityAvailability('tenant-a', 1_000 + 10 * 60_000).available, true, 'the circuit must recover after its cooldown');

  const uploadPanel = readFileSync(join(process.cwd(), 'app/src/components/UploadPanel.tsx'), 'utf8');
  assert.match(uploadPanel, /const onCatalogChangeRef = useRef\(onCatalogChange\)/);
  assert.match(uploadPanel, /const syncFiles = useCallback[\s\S]*?\}, \[tenantId\]\);/);
  assert.doesNotMatch(uploadPanel, /const syncFiles = useCallback[\s\S]*?\}, \[onCatalogChange, tenantId\]\);/);

  const orbAnswer = readFileSync(join(process.cwd(), 'app/src/dashboard/components/DecisionConsoleOrbAnswer.tsx'), 'utf8');
  const orbStore = readFileSync(join(process.cwd(), 'app/src/dashboard/orbModeStore.ts'), 'utf8');
  const appSource = readFileSync(join(process.cwd(), 'app/src/App.tsx'), 'utf8');
  assert.match(orbStore, /answerVisibility: SolomonAnswerVisibility = 'hidden'/, 'answer text must default to hidden for the voice-first surface');
  assert.match(orbAnswer, /answerVisibility === 'hidden'/, 'the orb must suppress the answer overlay until explicitly requested');
  assert.match(appSource, /setAnswerVisibility\('hidden'\)/, 'voice and typed turns must keep free text off the ambient world surface');
  assert.match(orbAnswer, /data-answer-text="requested"/, 'explicitly requested answer text must render inside the evidence square');
  const evidenceStage = readFileSync(join(process.cwd(), 'app/src/dashboard/components/EvidenceStage.tsx'), 'utf8');
  assert.doesNotMatch(evidenceStage, /<p style=\{answerLine\}>\{answer\}<\/p>/, 'the evidence stage must not dump the full answer by default');
  assert.doesNotMatch(evidenceStage, /<p style=\{showroomAnswer\}>\{answer\}<\/p>/, 'the showroom must not dump the full answer by default');
  assert.match(evidenceStage, /data-evidence-inspection="requested"/, 'supporting passages must be available through explicit inspection');
  assert.match(evidenceStage, /Open article/, 'an inspected source must expose its canonical article');

  console.log('HEAVY FIELD FAILURE REGRESSIONS: PASS (single governed sourced voice answer, research, STT filtering, Godot circuit, upload polling, voice-first evidence inspection)');
} finally {
  // logging.ts opens its file stream asynchronously during module import. Give the
  // descriptor time to open before removing the isolated runtime tree; otherwise
  // Node reports a late ENOENT after every assertion has already passed.
  await new Promise((resolve) => setTimeout(resolve, 75));
  rmSync(runtimeRoot, { recursive: true, force: true });
}
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
