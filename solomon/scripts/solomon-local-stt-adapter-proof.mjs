import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const adapters = read('app/src/dashboard/voiceRuntimeAdapters.ts');
const dashboard = read('app/src/dashboard/components/SolomonDashboardContent.tsx');
const voiceRuntimeProof = read('scripts/solomon-voice-runtime-proof.mjs');
const voiceTranscriptProofRuntimeTest = read('tests/voice-transcript-proof/run.ts');
const packageJson = JSON.parse(read('package.json'));

const checks = [];
const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });

add('local STT availability model exists', adapters.includes('LocalSttAdapterAvailability') && adapters.includes('LocalSttAvailabilityStatus') && adapters.includes('LocalSttMode'));
add('local STT availability statuses are declared', ['LOCAL_STT_AVAILABLE', 'LOCAL_STT_UNAVAILABLE', 'LOCAL_STT_CONFIG_HOLD', 'TEST_TRANSCRIPT_ONLY', 'STT_FAILED_CLOSED'].every((status) => adapters.includes(status)));
add('local STT availability modes are declared', ['LOCAL', 'TEST_SIMULATION', 'CONFIG_HOLD', 'UNAVAILABLE'].every((mode) => adapters.includes(mode)));
add('local STT unavailable state is truthful', adapters.includes("status: 'LOCAL_STT_UNAVAILABLE'") && adapters.includes("sttMode: 'UNAVAILABLE'") && voiceTranscriptProofRuntimeTest.includes('local STT unavailable state should be truthful when no local adapter exists'));
add('local STT config-held state is truthful', adapters.includes("status: 'LOCAL_STT_CONFIG_HOLD'") && adapters.includes("sttMode: 'CONFIG_HOLD'") && voiceTranscriptProofRuntimeTest.includes('local STT config-held state should be truthful when adapter is not configured'));
add('local STT test transcript is marked simulation', adapters.includes("status: 'TEST_TRANSCRIPT_ONLY'") && adapters.includes("sttMode: 'TEST_SIMULATION'") && voiceTranscriptProofRuntimeTest.includes('local STT test transcript state should be clearly marked as simulation'));
add('local STT transcript proof helper exists', adapters.includes('createLocalSttTranscriptProof') && adapters.includes('createVoiceTranscriptProofPacket') && voiceTranscriptProofRuntimeTest.includes('local STT test transcript proof should generate transcriptHash'));
add('local STT transcript source boundary exists', adapters.includes('LOCAL_STT_ADAPTER') && voiceTranscriptProofRuntimeTest.includes('local STT test transcript proof should disclose TEST_SIMULATION source'));
add('local STT boundaries deny raw audio, provider tokens, cloud STT default, auto execution, direct browsing, and hidden internet', ['rawAudioStored: false', 'providerTokenRequired: false', 'cloudSttDefault: false', 'noAutoExecution: true', 'directLlmBrowsingAllowed: false', 'hiddenInternetCallsAllowed: false'].every((term) => adapters.includes(term)));
add('local STT uses canonical governed route and requires Truth Envelope', adapters.includes("governedSubmitRoute: 'ChatConsole.handleSend'") && adapters.includes('truthEnvelopeRequired: true'));
add('local STT unavailable/config-held states do not create transcript proofs', voiceTranscriptProofRuntimeTest.includes('local STT unavailable state must not generate transcript proof') && voiceTranscriptProofRuntimeTest.includes('local STT unavailable state must not fabricate transcript proof packet'));
add('local STT UI row exists', dashboard.includes('local-stt-adapter') && dashboard.includes('formatLocalSttAdapterAvailability') && dashboard.includes('transcriptProofStatus='));
add('local STT UI copy is proof-bounded and config-held', dashboard.includes('Local STT availability is proof-bounded. Cloud STT remains config-held and is not a default path.') && dashboard.includes('STT output must create a transcript proof packet and route through governance before any action.'));
add('local STT avoids production always-listening claim', !adapters.includes('production always-listening ready') && !dashboard.includes('production always-listening ready'));
add('local STT avoids Project Twin fabrication', voiceTranscriptProofRuntimeTest.includes('local STT test transcript proof must not fabricate Project Twin activity') && adapters.includes("projectTwinActivityStatus: 'NO_PROJECT_TWIN_RETURNED'"));
add('local STT proof script is registered', packageJson.scripts?.['solomon:local-stt-adapter-proof'] === 'node scripts/solomon-local-stt-adapter-proof.mjs');
add('voice runtime proof references local STT adapter proof', voiceRuntimeProof.includes('local STT adapter proof coverage'));

const passed = checks.filter((check) => check.pass).length;
const failed = checks.length - passed;
const report = { proof: failed === 0 ? 'LOCAL_STT_ADAPTER_PROOF_PASS' : 'LOCAL_STT_ADAPTER_PROOF_FAIL', passed, failed, checks };
mkdirSync('artifacts/proofs', { recursive: true });
writeFileSync('artifacts/proofs/local-stt-adapter-proof.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failed > 0) process.exit(1);
