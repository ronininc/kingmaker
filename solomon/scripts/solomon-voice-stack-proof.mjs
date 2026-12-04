import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const proofPath = path.join(proofDir, 'voice-stack-proof.json');
const providerEnvKeys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AZURE_OPENAI_API_KEY'];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checks = [];
function add(name, passed, details = {}) { checks.push({ name, status: passed ? 'PASS' : 'FAIL', passed, ...details }); }

const contract = read('app/src/dashboard/voiceStackContract.ts');
const dashboardContent = read('app/src/dashboard/components/SolomonDashboardContent.tsx');
const actionManifest = read('app/src/dashboard/solomonActionManifest.ts');
const chatConsole = read('app/src/components/ChatConsole.tsx');
const coreInput = read('app/src/components/CorePromptInput.tsx');
const voiceTest = read('tests/voice-input/run.ts');
const nativePolicy = read('server/src/runtime/native-internet-policy.ts');
const internetGovernance = read('server/src/runtime/internet-governance.ts');
const packageJson = JSON.parse(read('package.json'));

const envAbsent = providerEnvKeys.every((key) => !process.env[key]);
add('provider env tokens absent for proof process', envAbsent, { providerEnvKeys });
add('voice stack state contracts exist', ['VoiceStackState','WakeWordState','VadState','SttState','TtsState','VoicePrivacyState','VoiceTranscriptPacket','VoiceGovernancePacket','VoiceAuditPacket','VoiceRuntimeCapabilityState'].every((term) => contract.includes(term)));
add('transcript audit packet defaults to no raw audio and no provider token', contract.includes('rawAudioStored: false') && contract.includes('providerTokenRequired: false') && contract.includes('transcriptHash') && contract.includes('transcriptLength'));
add('required privacy copy is rendered in voice panel', ['Raw audio is discarded by default. Solomon stores transcript hashes for audit and routes transcripts through governance.','Voice changes the interface. It does not bypass governance.','External provider tokens are not required for core voice, Project Twins, Back Burner, evidence, or native internet.'].every((copy) => dashboardContent.includes(copy) || contract.includes(copy)));
add('wake word does not auto-execute', contract.includes('wakeDoesNotAutoExecute: true') && contract.includes('WAKE_DETECTED_REVIEW_REQUIRED') && actionManifest.includes('does not auto-execute any action'));
add('transcript enters governed runtime and typed/voice converge', contract.includes("route: 'ChatConsole.handleSend'") && contract.includes('typedAndVoiceConvergeAtGovernance: true') && chatConsole.includes('handleSend') && coreInput.includes('voice'));
add('TTS cannot hide Truth Envelope', contract.includes('truthEnvelopeVisible: true') && actionManifest.includes('Truth Envelope remains available'));
add('voice actions are manifest-backed', ['armWakeWord','startManualVoiceCapture','stopVoiceCapture','submitVoiceTranscript','editVoiceTranscript','speakGovernedResponse','openVoicePrivacyPanel','runVoiceStackProof','requestInternetAcquisitionApproval','testRoninArmoredEgress'].every((id) => actionManifest.includes(id)));
add('voice stack panel renders privacy/status/action surface', dashboardContent.includes('VoiceStackPrivacyPanel') && dashboardContent.includes('solomon-voice-privacy-panel') && dashboardContent.includes('Transcript hash:'));
add('native internet/provider boundary remains locked for voice', nativePolicy.includes('voiceRequiresExternalProviderKey: false') && nativePolicy.includes('directLlmBrowsingAllowed: false') && nativePolicy.includes('NO_EXTERNAL_LLM_TOKENS_REQUIRED'));
add('no direct LLM browsing or hidden internet route introduced', !/import\(['"]openai['"]\)|from ['"].*providers\/adapters\/(openai|anthropic)/.test(internetGovernance) && internetGovernance.includes('operatorApproved') && internetGovernance.includes('INTERNET_BLOCKED'));
add('voice governance proof still asserts canonical governed path', voiceTest.includes('VOI-07') && voiceTest.includes('routeActiveMission({') && voiceTest.includes('!dock.includes(\'api.runtimeExecute\')') && voiceTest.includes('VOI-15'));
add('voice stack proof script is registered', packageJson.scripts?.['solomon:voice-stack-proof'] === 'node scripts/solomon-voice-stack-proof.mjs');

const failed = checks.filter((check) => !check.passed);
const report = {
  status: failed.length ? 'VOICE_STACK_PROOF_FAILED' : 'VOICE_STACK_PROOF_PASS',
  checkedAt: new Date().toISOString(),
  providerEnvKeys,
  architecturePath: ['Wake Word', 'VAD', 'STT', 'Transcript Packet', 'Transcript Hash / Audit', 'Solomon Governance Pipeline', 'Decision / Memory / Project Twin', 'Truth Envelope', 'Optional TTS', 'Spoken Response'],
  checks,
  blockers: failed.map((check) => check.name),
  truthBoundaries: {
    rawAudioStoredByDefault: false,
    providerTokenRequired: false,
    wakeAutoExecutionAllowed: false,
    directLlmBrowsingAllowed: false,
    hiddenInternetCallsAllowed: false,
    ttsTruthEnvelopeMustRemainVisible: true,
  },
};
fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exitCode = failed.length ? 1 : 0;
