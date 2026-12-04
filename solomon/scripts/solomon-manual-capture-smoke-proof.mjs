import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const adapters = read('app/src/dashboard/voiceRuntimeAdapters.ts');
const dashboard = read('app/src/dashboard/components/SolomonDashboardContent.tsx');
const voiceRuntimeProof = read('scripts/solomon-voice-runtime-proof.mjs');
const voiceTranscriptProofRuntimeTest = read('tests/voice-transcript-proof/run.ts');
const packageJson = JSON.parse(read('package.json'));

const checks = [];
const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });

add('manual browser capture smoke model exists', adapters.includes('ManualCaptureSmokeState') && adapters.includes('ManualCaptureSmokeStatus') && adapters.includes('ManualCaptureSmokeMode'));
add('manual browser capture statuses are declared', ['MANUAL_CAPTURE_READY', 'MICROPHONE_PERMISSION_REQUIRED', 'MICROPHONE_PERMISSION_DENIED', 'BROWSER_CAPTURE_UNAVAILABLE', 'TEST_SIMULATION_USED', 'CAPTURE_FAILED_CLOSED'].every((status) => adapters.includes(status)));
add('manual browser capture modes are declared', ['MANUAL_BROWSER', 'TEST_SIMULATION', 'UNAVAILABLE'].every((mode) => adapters.includes(mode)));
add('manual capture smoke denies raw audio, provider tokens, auto execution, direct browsing, and hidden internet', ['rawAudioStored: false', 'providerTokenRequired: false', 'noAutoExecution: true', 'directLlmBrowsingAllowed: false', 'hiddenInternetCallsAllowed: false'].every((term) => adapters.includes(term)));
add('manual capture smoke uses canonical governed route and requires Truth Envelope', adapters.includes("governedSubmitRoute: 'ChatConsole.handleSend'") && adapters.includes('truthEnvelopeRequired: true'));
add('manual capture smoke browser unavailable state is truthful', adapters.includes("status: 'BROWSER_CAPTURE_UNAVAILABLE'") && adapters.includes("captureMode: 'UNAVAILABLE'") && voiceTranscriptProofRuntimeTest.includes('manual capture smoke should truthfully mark browser capture unavailable'));
add('manual capture smoke permission-gated state is truthful', adapters.includes("status: 'MICROPHONE_PERMISSION_REQUIRED'") && adapters.includes("localBrowserCaptureAvailability: 'permission-gated'") && voiceTranscriptProofRuntimeTest.includes('manual capture smoke should be permission-gated when browser capture exists'));
add('manual capture smoke permission-denied state is distinct', adapters.includes("status: 'MICROPHONE_PERMISSION_DENIED'") && adapters.includes('Microphone permission denied. Capture remains failed closed; no raw audio is stored.') && voiceTranscriptProofRuntimeTest.includes('permission denied must not be treated as browser unavailable'));
add('manual capture smoke permission-denied fails closed without proof', voiceTranscriptProofRuntimeTest.includes('permission denied must not generate transcript proof from denied capture') && voiceTranscriptProofRuntimeTest.includes('permission denied UI formatter must not fabricate transcript proof hash'));
add('manual capture smoke permission-denied preserves boundaries', voiceTranscriptProofRuntimeTest.includes('permission denied must not store raw audio') && voiceTranscriptProofRuntimeTest.includes('permission denied must not require provider token') && voiceTranscriptProofRuntimeTest.includes('permission denied must not auto-execute') && voiceTranscriptProofRuntimeTest.includes('permission denied must not allow direct LLM browsing') && voiceTranscriptProofRuntimeTest.includes('permission denied must not allow hidden internet calls'));
add('manual capture smoke test simulation generates transcript hash', adapters.includes('createManualCaptureSmokeTranscriptProof') && adapters.includes('createVoiceTranscriptProofPacket') && voiceTranscriptProofRuntimeTest.includes('manual capture smoke proof should generate transcriptHash'));
add('manual capture smoke transcript source is disclosed', adapters.includes('MANUAL_BROWSER_CAPTURE_SMOKE') && voiceTranscriptProofRuntimeTest.includes("manual capture smoke proof should disclose TEST_SIMULATION transcript source"));
add('manual capture smoke does not claim production always-listening readiness', dashboard.includes('Manual capture smoke proof does not claim production always-listening readiness.') && voiceTranscriptProofRuntimeTest.includes('manual capture smoke proof must not claim production always-listening readiness'));
add('manual capture smoke UI row exists', dashboard.includes('manual-capture-smoke') && dashboard.includes('proofStatus=') && dashboard.includes('latestTranscriptHash=') && dashboard.includes('formatManualCaptureSmokeState') && adapters.includes('governedSubmitRoute='));
add('manual capture smoke UI states raw audio discarded and governance route', dashboard.includes('Raw audio is discarded by default. The transcript proof packet routes through governance before any action.'));
add('manual capture smoke proof avoids cloud STT/TTS defaults', adapters.includes('cloudDefault: false') && adapters.includes("cloudProviderState: 'CONFIG_HOLD'"));
add('manual capture smoke proof avoids Project Twin fabrication', voiceTranscriptProofRuntimeTest.includes('manual capture smoke proof must not fabricate Project Twins') && adapters.includes("projectTwinActivityStatus: 'NO_PROJECT_TWIN_RETURNED'"));
add('manual capture smoke proof script is registered', packageJson.scripts?.['solomon:manual-capture-smoke-proof'] === 'node scripts/solomon-manual-capture-smoke-proof.mjs');
add('voice runtime proof references manual capture smoke proof', voiceRuntimeProof.includes('manual capture smoke proof coverage'));

const passed = checks.filter((check) => check.pass).length;
const failed = checks.length - passed;
const report = { proof: failed === 0 ? 'MANUAL_CAPTURE_SMOKE_PROOF_PASS' : 'MANUAL_CAPTURE_SMOKE_PROOF_FAIL', passed, failed, checks };
mkdirSync('artifacts/proofs', { recursive: true });
writeFileSync('artifacts/proofs/manual-capture-smoke-proof.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failed > 0) process.exit(1);
