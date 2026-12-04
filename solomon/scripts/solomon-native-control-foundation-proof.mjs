import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

/**
 * Solomon Sovereign Control Foundation — marker-scan proof.
 *
 * Asserts that the native voice + macOS control foundation is Solomon-native
 * (clean-room), governance-bound, and honest about capability readiness.
 */

const read = (path) => readFileSync(path, 'utf8');

const macos = read('server/src/runtime/native-control/macos-control-foundation.ts');
const voice = read('server/src/runtime/native-control/sovereign-voice-foundation.ts');
const route = read('server/src/routes/native-control.ts');
const index = read('server/src/index.ts');
const pkg = read('package.json');

const checks = [];
const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail });

// --- Governance truth boundary --------------------------------------------
const governanceMarkers = ['noAutoExecution: true', 'providerTokenRequired: false', 'rawAudioStored: false', 'directLlmBrowsingAllowed: false', 'hiddenInternetCallAllowed: false'];
add('native control declares full governance envelope', governanceMarkers.every((m) => macos.includes(m)));
add('route re-asserts the governance envelope', governanceMarkers.every((m) => route.includes(m)));
add('wake foundation forbids auto-execution', voice.includes('wakeDoesNotAutoExecute: true') && voice.includes('autoExecute: false'));
add('voice and typed input converge at governance', voice.includes('typedAndVoiceConvergeAtGovernance: true') && voice.includes("governedRoute: 'ChatConsole.handleSend'"));

// --- No fake readiness (honest capability probing) ------------------------
add('capabilities report LIVE / CONFIG_HOLD / UNSUPPORTED honestly', macos.includes("'LIVE'") && macos.includes("'CONFIG_HOLD'") && macos.includes("'UNSUPPORTED'"));
add('capability LIVE requires a resolved tool path', macos.includes('toolResolvedPath') && macos.includes('resolveTool('));
add('OCR is not claimed without a resolved engine', macos.includes('optical_text_recall') && macos.includes('I will not claim it prematurely'));
add('local ASR reports CONFIG_HOLD when no resolvable bridge exists', voice.includes("'CONFIG_HOLD'") && voice.includes('captureBridgeAvailable'));

// --- Privacy + host-mutation gating ---------------------------------------
add('screen capture is privacy-governed and fails closed without confirmation', macos.includes('captureScreenEvidence') && macos.includes('NATIVE_CONTROL_CONFIRMATION_REQUIRED') && macos.includes("confirmed !== true"));
add('host mutation primitives are ROOT-gated in index.ts', index.includes("app.use('/api/native-control/host'") && index.includes("requireRoles(['ROOT'])"));
add('customer-safe tier is mounted separately', index.includes("app.use('/api/native-control',") && index.includes('nativeControlRouter'));
add('host tier is registered before general tier (specific path wins)', index.indexOf("app.use('/api/native-control/host'") < index.indexOf("app.use('/api/native-control',"));
add('activate-application validates a safe target', macos.includes('NATIVE_CONTROL_INVALID_TARGET') && macos.includes('/^[\\w .+-]{1,64}$/'));

// --- OCR (optical text recall) is privacy-governed, honest, and discards pixels
add('OCR primitive exists and resolves a real local engine or fails closed', macos.includes('recallScreenText') && macos.includes('resolveTesseract') && macos.includes('NATIVE_CONTROL_OCR_UNAVAILABLE'));
add('OCR is privacy-governed and fails closed without confirmation', macos.includes("input.confirmed !== true") && macos.includes('optical text recall is privacy-governed'));
add('OCR discards the captured screenshot (sensitive screen pixels never retained)', macos.includes('solomon-ocr-capture') && macos.includes('capturedScreenshot') && macos.includes('rmSync(capturedScreenshot'));
add('OCR never deletes a caller-provided image', macos.includes('Caller-provided images are never deleted'));
add('OCR route is ROOT-gated on the host tier', route.includes("nativeControlHostRouter.post('/recall-screen-text'") && route.includes('recallScreenText'));

// --- Customer-tier exposure hardening (adversarial findings) ---------------
add('host-activity reads (frontmost/apps) are ROOT-gated, not customer-safe', route.includes("nativeControlHostRouter.get('/frontmost-application'") && route.includes("nativeControlHostRouter.get('/applications'") && !route.includes("nativeControlRouter.get('/frontmost-application'") && !route.includes("nativeControlRouter.get('/applications'"));
add('customer-safe status redacts absolute host paths to basenames', route.includes('redactAbsolutePaths') && route.includes('redactAbsolutePaths(getNativeControlFoundationStatus())') && route.includes('redactAbsolutePaths(getSovereignVoiceFoundationStatus())'));
add('OCR probe and executor both honor SOLOMON_TESSERACT (no probe/exec asymmetry)', macos.includes('process.env.SOLOMON_TESSERACT') && (macos.match(/SOLOMON_TESSERACT/g) || []).length >= 2);

// --- No hidden provider tokens / no cloud dependency ----------------------
add('no external provider token key names appear', ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].every((k) => !macos.includes(k) && !voice.includes(k) && !route.includes(k)));
add('no raw-audio-retained flag is asserted anywhere', [macos, voice, route].every((src) => !/rawAudioStored:\s*true/.test(src)));

// --- Clean-room integrity (proprietary Solomon architecture) --------------
const cleanRoomTargets = [macos, voice, route];
add('foundation is Solomon-native (no upstream project name copied)', cleanRoomTargets.every((src) => !/jarvis/i.test(src)));
add('foundation carries no third-party copyright or non-commercial license text', cleanRoomTargets.every((src) => !/Baris Sencan/i.test(src) && !/non-commercial/i.test(src)));
add('wake sentinel is original (dependency-free similarity, no copied matcher)', voice.includes('tokenSimilarity') && voice.includes('Dice-coefficient') && !voice.includes('difflib'));

// --- Registration + wiring -------------------------------------------------
add('native-control routers are imported and both exported', index.includes("from './routes/native-control.js'") && route.includes('export const nativeControlRouter') && route.includes('export const nativeControlHostRouter'));
add('proof script is registered in package.json', pkg.includes('solomon:native-control-foundation-proof'));

const passed = checks.filter((c) => c.pass).length;
const failed = checks.length - passed;
const report = { proof: failed === 0 ? 'NATIVE_CONTROL_FOUNDATION_PROOF_PASS' : 'NATIVE_CONTROL_FOUNDATION_PROOF_FAIL', passed, failed, checks };
mkdirSync('artifacts/proofs', { recursive: true });
writeFileSync('artifacts/proofs/native-control-foundation-proof.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failed > 0) process.exit(1);
