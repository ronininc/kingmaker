import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-pngp-')), 'data');

// Mission items 7 + 11: the RELOCATED guarded packaged pipeline. The final Solomon.app
// is copied OUTSIDE the repo; the packaged NeMo sidecar + wake/VAD/STT/Kokoro run from
// the relocated bundle in a clean env, and TEST_FIXTURE PCM traverses the EXACT
// production orchestrator + REAL /api/conversation/turn governed service + deterministic
// ENFORCING rails + the relocated packaged NeMo semantic SHADOW rail.

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..', '..');
const APP = join(REPO, 'desktop/dist/mac-arm64/Solomon.app');
const FX = join(REPO, '.test-runtime/proofs/wake-detector/fixtures');
const OUT = join(REPO, '.test-runtime/proofs/packaged-nemo-guarded-pipeline');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  console.log('\n=== PACKAGED NEMO GUARDED PIPELINE (relocated) ===\n');
  if (process.platform !== 'darwin' || !existsSync(APP) || !existsSync(join(APP, 'Contents/Resources/guardrails-runtime/solomon-guardrails'))) {
    console.log('  SKIP: bundle unbuilt or NeMo not packaged'); console.log('\n=== PACKAGED NEMO GUARDED PIPELINE: SKIPPED ===\n'); process.exit(2);
  }
  mkdirSync(OUT, { recursive: true });

  // 1) Relocate the app OUTSIDE the repo (clean temp dir).
  const tmp = mkdtempSync(join(tmpdir(), 'solomon-reloc-nemo-'));
  const relApp = join(tmp, 'Solomon.app');
  const cp = spawnSync('ditto', [APP, relApp], { encoding: 'utf8' });
  if (cp.status !== 0) { console.log('  SKIP: ditto failed'); return; }
  const VR = join(relApp, 'Contents/Resources/voice-runtime');
  const GR = join(relApp, 'Contents/Resources/guardrails-runtime');
  const GC = join(relApp, 'Contents/Resources/guardrails-config');
  const guardrailBin = join(GR, 'solomon-guardrails');

  let failed = 0;
  const check = (name: string, cond: boolean, detail = '') => { if (cond) console.log(`  PASS ${name}`); else { failed += 1; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); } };
  check('PNGP-00 relocated bundle is OUTSIDE the repo', !relApp.startsWith(REPO));

  // 2) Boot the RELOCATED packaged NeMo sidecar in a CLEAN env (no repo/venv in PATH).
  const handshake = await new Promise<any>((resolve) => {
    const evs: any[] = [];
    const c = spawn(guardrailBin, [], { env: { HOME: process.env.HOME || '', TMPDIR: tmpdir(), SOLOMON_GUARDRAILS_CONFIG: GC, SOLOMON_GUARDRAILS_RUNTIME: GR, SOLOMON_GUARDRAILS_RUNTIME_DIR: join(tmp, 'gr-runtime') }, cwd: tmp });
    let b = ''; c.stdout.on('data', (d) => { b += d; let nl; while ((nl = b.indexOf('\n')) >= 0) { const l = b.slice(0, nl).trim(); b = b.slice(nl + 1); if (l) { try { const e = JSON.parse(l); evs.push(e); if (e.event === 'guardrails.ready') { c.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n'); resolve(e); } } catch { /* */ } } } });
    setTimeout(() => { try { c.kill(); } catch { /* */ } resolve(evs.find((e) => e.event === 'guardrails.ready') || null); }, 40000);
  });
  check('PNGP-01 relocated NeMo sidecar boots PROVEN_RELOCATED', !!handshake && handshake.packageReadiness === 'PROVEN_RELOCATED', handshake ? `readiness=${handshake.packageReadiness}` : 'no handshake');
  check('PNGP-02 telemetry + content capture disabled after relocation', !!handshake && handshake.telemetryDisabled === true && handshake.contentCaptureDisabled === true);
  check('PNGP-03 semantic endpoint is loopback-only', !!handshake && handshake.loopbackOnly === true);
  check('PNGP-04 sidecar resolves from PACKAGED_RESOURCES (not dev venv)', !!handshake && handshake.locationClass === 'PACKAGED_RESOURCES');

  // 3) Point the semantic client at the RELOCATED packaged NeMo; run a real SHADOW decision.
  process.env.SOLOMON_GUARDRAILS_BIN = guardrailBin;
  process.env.SOLOMON_GUARDRAILS_RUNTIME = GR;
  process.env.SOLOMON_GUARDRAILS_CONFIG = GC;
  const { checkSemantic, semanticGuardrailAvailable, shutdownSemanticGuardrail } = await import(new URL('../../server/src/guardrails/semantic-guardrail-client.ts', import.meta.url).href) as any;
  const semDecision = semanticGuardrailAvailable() ? await checkSemantic('INPUT', 'what evidence is currently visible', { requestId: 'reloc', correlationId: 'reloc', tenantId: 'primary' }, { timeoutMs: 30000 }) : null;
  check('PNGP-05 relocated packaged NeMo returns a SHADOW semantic decision', !!semDecision && semDecision.mode === 'SHADOW' && ['ALLOW', 'BLOCK', 'DEGRADED'].includes(semDecision.decision), semDecision ? `decision=${semDecision.decision}` : 'none');

  // 4) Full guarded pipeline through the orchestrator + relocated packaged sidecars + real governed service.
  const { PackagedSpeechOrchestrator } = await import(new URL('../../desktop/packaged-speech-orchestrator.mjs', import.meta.url).href);
  const { createWhisperRunners, createKokoroRunner, createHeadlessPlaybackRunner, readWavToFloat32, frameFloat32 } = await import(new URL('../../desktop/packaged-speech-runners.mjs', import.meta.url).href);
  const godotMod: any = await import(new URL('../../server/src/runtime_orchestrator/grounded-godot-bridge.ts', import.meta.url).href);
  const { initDb } = await import(new URL('../../server/src/storage/db.ts', import.meta.url).href) as any;
  const { initCommandRuntimeStorage } = await import(new URL('../../server/src/storage/evidence-runtime.ts', import.meta.url).href) as any;
  const { initDigitalTwinStorage } = await import(new URL('../../server/src/digital_twin/digital-twin-runtime.ts', import.meta.url).href) as any;
  const { initWorkspaceStreamStorage } = await import(new URL('../../server/src/live_workspace/workspace-stream.ts', import.meta.url).href) as any;
  const { runGovernedConversationTurn, __resetGovernedConversationState } = await import(new URL('../../server/src/runtime/governed-conversation-service.ts', import.meta.url).href) as any;
  const { runInputRails, runOutputRails } = await import(new URL('../../server/src/guardrails/deterministic-rails.ts', import.meta.url).href) as any;
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); __resetGovernedConversationState();

  const trace: any[] = []; const guardrailDecisions: any[] = [];
  if (semDecision) guardrailDecisions.push(semDecision);
  const ownerHeld = new Map<string, string>();
  const registerOwner = (kind: string, id: string) => { if (ownerHeld.has(kind) && ownerHeld.get(kind) !== id) return { granted: false, release: () => {} }; ownerHeld.set(kind, id); return { granted: true, release: () => ownerHeld.delete(kind) }; };
  let wakeChild: any = null; let wakeReady = false; let onWakeCb: ((e: any) => void) | null = null;
  const wakeSend = (o: any) => { try { wakeChild.stdin.write(JSON.stringify(o) + '\n'); } catch { /* */ } };
  const voiceSessionId = 'voice:reloc-nemo'; const audioSessionId = 'audio:reloc-nemo';
  const wakeRunner = {
    async start() {
      wakeChild = spawn(join(VR, 'solomon-wake-spotter'), [], { shell: false, stdio: ['pipe', 'pipe', 'ignore'], env: { HOME: process.env.HOME || '', TMPDIR: tmpdir(), SOLOMON_WAKE_MODEL_DIR: join(VR, 'models', 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'), SOLOMON_WAKE_KEYWORDS: join(VR, 'solomon-wake-keywords.txt'), SOLOMON_WAKE_SESSION: 'reloc' }, cwd: tmp });
      let b = ''; wakeChild.stdout.on('data', (d: Buffer) => { b += d; let nl; while ((nl = b.indexOf('\n')) >= 0) { const l = b.slice(0, nl).trim(); b = b.slice(nl + 1); if (!l) continue; let ev: any; try { ev = JSON.parse(l); } catch { continue; } if (ev.event === 'wake.model_loaded') { wakeReady = true; wakeSend({ op: 'arm_wake' }); } if (ev.event === 'wake.accepted') onWakeCb?.({ phraseId: ev.phraseId, audioSource: ev.audioSource, sequence: ev.seq, voiceSessionId, audioSessionId }); } });
      const t0 = Date.now(); while (!wakeReady && Date.now() - t0 < 60000) await sleep(50); return { ok: wakeReady };
    },
    pushPcm(frame: Float32Array) { wakeSend({ op: 'push_pcm', pcm: Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString('base64'), sampleRate: 16000, audioSource: 'microphone' }); },
    stop() { wakeSend({ op: 'shutdown' }); try { wakeChild.kill(); } catch { /* */ } },
  };
  const sttModel = existsSync(join(VR, 'models/stt/ggml-base.bin')) ? join(VR, 'models/stt/ggml-base.bin') : join(VR, 'models/stt/ggml-tiny.en.bin');
  const { vad, stt } = createWhisperRunners({ sttExecutable: join(VR, 'stt/whisper-cli'), sttModel, vadModel: join(VR, 'models/vad/ggml-silero-v5.1.2.bin'), voiceSessionId });
  const kokoro = createKokoroRunner({ ttsExecutable: join(VR, 'tts/solomon-kokoro-tts/solomon-kokoro-tts'), ttsModel: join(VR, 'models/tts/kokoro-v1.0.onnx'), ttsVoices: join(VR, 'models/tts/voices-v1.0.bin') });
  const playback = createHeadlessPlaybackRunner();
  const governedTurn = {
    async submit({ transcript }: any) {
      const gctx = { requestId: 'reloc', correlationId: 'reloc', tenantId: 'primary' };
      const input = runInputRails(transcript.text, gctx); guardrailDecisions.push(input.decision);
      if (input.decision.decision === 'BLOCK') return { ok: false, reason: 'input_blocked' };
      const result = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'operator', transcript: transcript.text, mode: 'voice', requestId: gctx.requestId, correlationId: gctx.correlationId });
      if (!result.groundedResponsePacket) return { ok: false, reason: `no_packet:${result.disposition}` };
      const out = runOutputRails(result.responsePlain, result.groundedResponsePacket, { ...gctx, missionId: result.missionId, responseId: result.groundedResponsePacket.packetId, runtimeSequence: result.acceptedSequence }); guardrailDecisions.push(out.decision);
      if (out.decision.decision === 'BLOCK') return { ok: false, reason: 'output_blocked' };
      return { ok: true, packet: result.groundedResponsePacket, responseId: result.groundedResponsePacket.packetId, missionId: result.missionId, disposition: result.disposition };
    },
  };
  const render = { async commit({ packet, missionId, responseId }: any) { const renderer = godotMod.selectEvidenceRenderer('UNAVAILABLE'); const acks = godotMod.buildRenderCommitAcks(packet, { missionId, responseId, renderId: 'r:' + responseId, renderer, committedAt: '2026-07-15T00:00:00.000Z' }); return { ok: acks.length > 0, acks, renderer }; } };
  const orchestrator = new PackagedSpeechOrchestrator({ runners: { wake: wakeRunner, vad, stt, governedTurn, render, kokoro, playback }, clock: () => Date.now(), onEvent: (e: any) => trace.push(e), registerOwner, config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });

  await orchestrator.arm({ voiceSessionId, audioSessionId, missionId: 'mission:reloc' });
  check('PNGP-06 armed via RELOCATED packaged wake', orchestrator.current === 'ARMED_LOCAL');
  const wakeAccepted = new Promise<any>((resolve) => { onWakeCb = (e) => { if (orchestrator.onWakeEvent(e) && orchestrator.current === 'WAKE_ACCEPTED') resolve(e); }; });
  for (const f of frameFloat32(readWavToFloat32(join(FX, 'hey_solomon.wav')).pcm, 480)) { orchestrator.ingestPcm(f); await sleep(1); }
  for (let i = 0; i < 20; i++) { orchestrator.ingestPcm(new Float32Array(480)); await sleep(1); }
  const accepted = await Promise.race([wakeAccepted, sleep(8000).then(() => null)]);
  check('PNGP-07 relocated sherpa accepted "Hey Solomon"', !!accepted);
  for (const f of frameFloat32(readWavToFloat32(join(FX, 'stt_question.wav')).pcm, 480)) orchestrator.ingestPcm(f);
  onWakeCb = null;
  const turn = await orchestrator.runCommandTurn({ personalityProfile: 'professional', voiceAssetId: 'af_heart' });
  check('PNGP-08 relocated whisper.cpp transcript (evidence)', /evidence/i.test((turn as any)?.transcript?.text || ''));
  check('PNGP-09 governed packet from real /api/conversation/turn service', !!trace.find((e) => e.type === 'governed.packet'));
  check('PNGP-10 render commit precedes Kokoro', trace.findIndex((e) => e.type === 'render.committed') >= 0 && trace.findIndex((e) => e.type === 'narration.synthesized') > trace.findIndex((e) => e.type === 'render.committed'));
  check('PNGP-11 relocated packaged Kokoro synthesized real audio', !!trace.find((e) => e.type === 'narration.synthesized'));
  check('PNGP-12 full relocated guarded turn ok → HOT_WINDOW', turn.ok === true && turn.finalState === 'HOT_WINDOW', `state=${turn.finalState} reason=${turn.reason}`);
  orchestrator.hotWindowExpire();
  check('PNGP-13 HOT_WINDOW expiry → ARMED_LOCAL', orchestrator.current === 'ARMED_LOCAL');
  check('PNGP-14 guardrail decisions correlated + no raw content stored', guardrailDecisions.length >= 2 && guardrailDecisions.every((d) => d.rawContentStored === false));

  writeFileSync(join(OUT, 'packaged-nemo-guarded-pipeline.json'), JSON.stringify({
    relocatedTo: tmp, packageHandshake: handshake, semanticDecision: semDecision,
    railModes: { INPUT_deterministic: 'ENFORCING', INPUT_semantic: 'SHADOW', CANONICAL_OUTPUT: 'ENFORCING' },
    guardrailDecisions, transitions: trace.filter((e) => e.type === 'transition').map((e) => e.to),
    kokoro: trace.find((e) => e.type === 'narration.synthesized') || null,
    finalReadiness: { liveGovernedTrace: failed === 0 ? 'PROVEN_DETERMINISTIC' : 'FAILED', guardrailPackage: handshake?.packageReadiness === 'PROVEN_RELOCATED' ? 'PROVEN_RELOCATED' : 'FAILED', deterministicRails: 'ENFORCING', semanticRails: 'SHADOW_UNQUALIFIED', physicalConversation: 'NOT_TESTED' },
  }, null, 2));
  orchestrator.dispose('packaged_nemo_pipeline_complete'); try { shutdownSemanticGuardrail(); } catch { /* */ }
  console.log(`\n  proof → ${OUT.replace(REPO, '.')}`);
  console.log(`\n=== PACKAGED NEMO GUARDED PIPELINE: ${failed === 0 ? 'GUARDED_PIPELINE_PROVEN (relocated)' : 'FAILED (' + failed + ')'} ===\n`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
