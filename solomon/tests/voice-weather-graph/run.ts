import assert from 'node:assert/strict';
import { fetchLiveWeather, isLiveWeatherRequest } from '../../server/src/runtime/live-weather-engine.js';
import { processGovernedVoiceWorkflow } from '../../server/src/runtime/governed-voice-workflow.js';
import { classifyLearnedVoiceIntent, learnedVoiceIntentValidation } from '../../server/src/runtime/learned-voice-intent.js';
import { buildAnswerEvidence } from '../../server/src/intelligence/answer-evidence.js';
import { verifyAnswerGrounding } from '../../server/src/guardrails/answer-grounding.js';
import { buildLiveSpeechRunners } from '../../desktop/packaged-speech-live-runners.mjs';

async function main() {
  for (const text of ["what's the weather like today", 'with the weather is like today.', 'show me the current temperature', '¿Cómo está el clima hoy?', 'Dime el pronóstico de hoy']) {
    assert.equal(isLiveWeatherRequest(text), true, text);
    const route = processGovernedVoiceWorkflow({ tenantId:'primary', userId:'test', transcript:text, mode:'voice' });
    assert.equal(route.workflowRoute, 'question', `${text} must route to question/live weather`);
    assert.equal(route.confirmationRequired, false);
  }
  const fakeFetch = async () => new Response(JSON.stringify({
    current:{ time:'2026-07-27T15:00', temperature_2m:104, apparent_temperature:108, relative_humidity_2m:18, precipitation:0, weather_code:0, wind_speed_10m:8 },
    daily:{ temperature_2m_max:[108], temperature_2m_min:[84], precipitation_probability_max:[0] },
  }), { status:200, headers:{ 'content-type':'application/json' } });
  // Location agnostic: an unqualified "weather today" is THIS DEVICE's weather — pinned here to a fixed
  // device home so the proof is the same on every install (never a hardcoded city).
  const deviceHome = () => ({ label: 'Accra', lat: 5.55, lng: -0.2167, timezone: 'Africa/Accra', locale: 'en-GH', countryCode: 'GH', source: 'timezone' as const, needsAsk: false, resolvedAt: new Date().toISOString() });
  const result = await fetchLiveWeather('weather today', fakeFetch as typeof fetch, { home: deviceHome });
  assert.match(result.answer, /Accra.*104°F.*high is 108°.*low is 84°/);
  assert.match(result.source.url, /^https:\/\/api\.open-meteo\.com/);
  assert.ok(result.source.relevantPassage.includes('observation'));
  assert.equal(result.report.kind, 'live-weather');
  assert.equal(result.report.areas.length, 5);
  const spanish = await fetchLiveWeather('¿Cómo está el clima hoy?', fakeFetch as typeof fetch, { home: deviceHome });
  assert.match(spanish.answer, /^En Accra, está a 104°F y despejado/);

  // One weather-turn graph: acquired source -> authoritative AnswerEvidence ->
  // spoken rail. The proof must survive its transformation into the shape the
  // desktop consumes; merely having a source in the weather engine is not enough.
  const answerEvidence = buildAnswerEvidence({
    query: "what's the weather like today",
    retrievalSources: [result.source],
    internetUsed: true,
    answerText: result.answer,
  });
  assert.equal(answerEvidence.sources[0]?.state, 'ONLINE_PROVEN');
  assert.match(answerEvidence.sources[0]?.excerpt ?? '', /104°F; feels 108°F; clear; high 108°F; low 84°F; precipitation probability 0%; wind 8 mph/);
  assert.equal(verifyAnswerGrounding(result.answer, answerEvidence.sources).verdict, 'GROUNDED');

  const packet = {
    packetId: 'weather-packet',
    renderPlan: [{ commitId: 'weather-commit', sequenceIndex: 0, nodes: [{ nodeId: 'weather-source', kind: 'source', label: result.source.title, accessibleText: result.source.relevantPassage }], edges: [] }],
    narrationPlan: [{ cueId: 'weather-cue', sequenceIndex: 0, text: result.answer, requiresCommitIds: ['weather-commit'], highlight: { nodeIds: ['weather-source'], edgeIds: [], sourceIds: ['weather-source'], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
  };
  const calls: string[] = [];
  let railSourceCount = 0;
  let displayContract: any = null;
  const runners = buildLiveSpeechRunners({
    paths: { sttExecutable:'', sttModel:'', vadModel:'', ttsExecutable:'', ttsModel:'', ttsVoices:'' },
    startWakeSidecar: () => ({ ok:true }), stopWakeSidecar: () => {}, getWakeState: () => 'ARMED',
    sendToRenderer: (channel: string, payload: any) => {
      calls.push(channel);
      if (channel === 'solomon:voice:answer-ready') {
        assert.equal(payload.liveWeatherReport?.kind, 'live-weather');
        assert.equal(payload.renderContract?.surfaceKind, 'live-weather');
      }
    },
    awaitDisplayCommit: async (contract: any) => { displayContract = contract; return { ok:true, renderer:'test-visible-surface' }; },
    conversationId:'weather-conversation', voiceSessionId:'weather-voice', audioSessionId:'weather-audio', tenantId:'primary', userId:'test',
    httpPost: async (path: string, body: any) => {
      calls.push(path);
      if (path === '/api/conversation/turn') return { ok:true, status:200, json:{ data:{
        groundedResponsePacket: packet, answerSource:'answer-lane', solomonResponse:result.answer,
        answerEvidence, liveWeatherReport:result.report, conversationResult:{ disposition:'ACCEPTED', missionId:'weather-mission' },
      } } };
      if (path === '/api/guardrails/verify-spoken') {
        railSourceCount = body.sources.length;
        return { ok:true, status:200, json:{ data:{ safeToAssert: verifyAnswerGrounding(body.text, body.sources).verdict === 'GROUNDED' } } };
      }
      if (path === '/api/grounded-godot/render') return { ok:true, status:200, json:{ data:{ renderer:'app-canvas', acks:[{ commitId:'weather-commit' }] } } };
      throw new Error(`unexpected path ${path}`);
    },
  } as any);
  const governed = await runners.governedTurn.submit({ transcript:{ text:"what's the weather like today", utteranceId:'weather-utt' }, context:{}, missionId:'weather-mission' });
  assert.equal(governed.ok, true, JSON.stringify(governed));
  assert.equal(railSourceCount, 1, 'weather proof must reach the spoken rail');
  assert.ok(calls.includes('solomon:voice:answer-ready'), 'the live evidence surface must receive the answer and proof');
  const rendered = await runners.render.commit({ packet, missionId:'weather-mission', responseId:'weather-packet' });
  assert.equal(rendered.ok, true);
  assert.deepEqual(displayContract?.evidenceNodeIds, ['weather-source']);
  assert.equal(displayContract?.surfaceKind, 'live-weather');
  assert.ok(!calls.includes('/api/evaluate'), 'the answer lane must not run a second general evaluation');

  // Every engine reports through the same receipt handshake, including a
  // non-mutating engine answer that produced no source cards or artifact. This
  // used to wait for an impossible EvidenceStage receipt and never speak.
  const enginePacket = {
    packetId: 'engine-result-packet',
    renderPlan: [{ commitId: 'engine-result-commit', sequenceIndex: 0, nodes: [{ nodeId: 'codegen-result', kind: 'artifact', label: 'CodeGen result', accessibleText: 'Build analysis complete' }], edges: [] }],
    narrationPlan: [{ cueId: 'engine-result-cue', sequenceIndex: 0, text: 'The build analysis is ready.', requiresCommitIds: ['engine-result-commit'], highlight: { nodeIds: ['codegen-result'], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
  };
  let enginePresentation: any = null;
  let engineDisplayContract: any = null;
  const engineRunners = buildLiveSpeechRunners({
    paths: { sttExecutable:'', sttModel:'', vadModel:'', ttsExecutable:'', ttsModel:'', ttsVoices:'' },
    startWakeSidecar: () => ({ ok:true }), stopWakeSidecar: () => {}, getWakeState: () => 'ARMED',
    sendToRenderer: (channel: string, payload: any) => { if (channel === 'solomon:voice:answer-ready') enginePresentation = payload; },
    awaitDisplayCommit: async (contract: any) => { engineDisplayContract = contract; return { ok:true, renderer:'test-visible-engine-surface' }; },
    conversationId:'engine-conversation', voiceSessionId:'engine-voice', audioSessionId:'engine-audio', tenantId:'primary', userId:'test',
    httpPost: async (path: string) => {
      if (path === '/api/conversation/turn') return { ok:true, status:200, json:{ data:{
        groundedResponsePacket:enginePacket, answerSource:'route-engine', solomonResponse:'The build analysis is ready.',
        answerEvidence:{ sources:[] }, workflowRoute:'codegen', dispatchExecuted:false,
        conversationResult:{ disposition:'ACCEPTED', missionId:'engine-mission' },
      } } };
      if (path === '/api/guardrails/verify-spoken') return { ok:true, status:200, json:{ data:{ safeToAssert:true } } };
      if (path === '/api/grounded-godot/render') return { ok:true, status:200, json:{ data:{ renderer:'app-canvas', acks:[{ commitId:'engine-result-commit' }] } } };
      throw new Error(`unexpected engine path ${path}`);
    },
  } as any);
  const engineGoverned = await engineRunners.governedTurn.submit({ transcript:{ text:'analyze this website build', utteranceId:'engine-utt' }, context:{}, missionId:'engine-mission' });
  assert.equal(engineGoverned.ok, true, JSON.stringify(engineGoverned));
  assert.equal(enginePresentation?.renderContract?.surfaceKind, 'engine-result');
  assert.equal(enginePresentation?.activeSurfaceKind, 'codegen-preview');
  const engineRendered = await engineRunners.render.commit({ packet:enginePacket, missionId:'engine-mission', responseId:'engine-result-packet' });
  assert.equal(engineRendered.ok, true);
  assert.equal(engineDisplayContract?.surfaceKind, 'engine-result');
  assert.deepEqual(engineDisplayContract?.evidenceNodeIds, ['codegen-result']);

  const validation = learnedVoiceIntentValidation();
  assert.ok(validation.validationReceipt, JSON.stringify(validation));
  assert.equal(classifyLearnedVoiceIntent('produce an ad demonstrating your capabilities')?.route, 'showcase');
  console.log(`VOICE WEATHER GRAPH PASS · ML heldout ${validation.correct}/${validation.total} · weather and engine results → one visible manipulatable display ack → speech-ready`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
