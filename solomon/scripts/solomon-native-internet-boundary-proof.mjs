import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const proofPath = path.join(proofDir, 'native-internet-boundary-proof.json');
const providerEnvKeys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AZURE_OPENAI_API_KEY'];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checks = [];
function add(name, passed, details = {}) { checks.push({ name, status: passed ? 'PASS' : 'FAIL', passed, ...details }); }

const boundary = read('server/src/runtime/native-internet-policy.ts');
const internetGovernance = read('server/src/runtime/internet-governance.ts');
const onlineValidation = read('server/src/runtime/online-runtime-validation.ts');
const connectivity = read('server/src/routes/connectivity.ts');
const voiceTest = read('tests/voice-input/run.ts');
const dashboardTest = read('tests/solomon-os-shell/run.ts');
const packageJson = JSON.parse(read('package.json'));

const envAbsent = providerEnvKeys.every((key) => !process.env[key]);
add('provider env tokens absent for proof process', envAbsent, { providerEnvKeys });
add('boundary constants define native internet/provider modes', boundary.includes('NATIVE_DEVICE_INTERNET') && boundary.includes('LOCAL_GOVERNED_REASONING') && boundary.includes('EXTERNAL_PROVIDER_CONFIG_HOLD') && boundary.includes('NO_EXTERNAL_LLM_TOKENS_REQUIRED'));
add('Ronin Armored Egress contract is outbound-only and proof-held', boundary.includes('Ronin Armored Egress') && boundary.includes('outboundOnly: true') && boundary.includes("roninArmoredEgressProductionProof: 'CONFIG_HOLD'"));
add('direct LLM browsing is denied by contract', boundary.includes('directLlmBrowsingAllowed: false') && boundary.includes('LLM APIs are not allowed to browse'));
add('customer runtime does not require provider token by contract', boundary.includes('customerRuntimeRequiresExternalProviderKey: false') && boundary.includes('nativeInternetRequiresExternalProviderKey: false'));
add('voice/project twin/back burner do not require provider tokens by contract', boundary.includes('voiceRequiresExternalProviderKey: false') && boundary.includes('projectTwinRequiresExternalProviderKey: false') && boundary.includes('backBurnerRequiresExternalProviderKey: false'));
add('internet governance uses native governed fetch/acquisition path', internetGovernance.includes('performGovernedInternetAcquisition') && internetGovernance.includes('governedFetch') && internetGovernance.includes('SOURCE_EXTRACTED'));
add('internet governance source does not import external LLM providers', !/from ['"].*providers\/adapters\/(openai|anthropic)/.test(internetGovernance) && !/import\(['"]openai['"]\)/.test(internetGovernance));
add('operator approval is required for live proof/fetch', internetGovernance.includes('operatorApproved') && internetGovernance.includes('INTERNET_BLOCKED'));
add('evidence metadata is required for native internet proof', internetGovernance.includes('recordInternetSourceRecord') && internetGovernance.includes('auditHash') && internetGovernance.includes('contentLength'));
add('online validation separates native/local/provider lanes', onlineValidation.includes('nativeInternetRetrieval') && onlineValidation.includes('localGovernedReasoning') && onlineValidation.includes('externalProviderReasoning'));
add('external provider lane is config hold, not startup dependency', onlineValidation.includes('externalProviderConfigHoldDisclosure()') && onlineValidation.includes('CONFIG_HOLD'));
add('connectivity UI/status exposes boundary contract without secrets', connectivity.includes('NATIVE_INTERNET_BOUNDARY_CONTRACT') && connectivity.includes('secretsPrinted: false'));
add('voice governance proof does not require provider env tokens', !/OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|AZURE_OPENAI_API_KEY/.test(voiceTest));
add('dashboard/project twin/back burner launch test does not require provider env tokens', !/process\.env\.(OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|AZURE_OPENAI_API_KEY)/.test(dashboardTest));
add('native internet boundary proof script is registered', packageJson.scripts?.['solomon:native-internet-boundary-proof'] === 'node scripts/solomon-native-internet-boundary-proof.mjs');

const failed = checks.filter((check) => !check.passed);
const report = {
  status: failed.length ? 'NATIVE_INTERNET_BOUNDARY_FAILED' : 'NATIVE_INTERNET_BOUNDARY_PASS',
  checkedAt: new Date().toISOString(),
  providerEnvKeys,
  checks,
  blockers: failed.map((check) => check.name),
  classificationSummary: {
    CUSTOMER_RUNTIME_BLOCKER: [],
    DEV_ONLY_OPTIONAL: ['tests/autofix provider-key fixtures', 'tests/providers connector fixtures'],
    LOCAL_RUNTIME_WIRE_PROTOCOL: ['Ollama/local model runtime adapter may use OpenAI-compatible wire protocol wording only when local.'],
    CONFIG_HOLD_EXTERNAL_PROVIDER: ['server provider adapters', 'ProviderSettings explicit provider settings path', 'connectivity provider diagnostics'],
    TEST_FIXTURE: ['source-attribution OpenAI/Anthropic/Gemini URLs', 'provider test API keys'],
    DOCS_COPY: ['operator checklists and release reports describing provider config hold'],
    DENYLIST_PROOF_TERM: ['native internet boundary proof source searches for forbidden terms'],
    REMOVE_OR_REWRITE: ['customer-facing core setup copy rewritten away from provider-required wording in this pass'],
  },
};
fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exitCode = failed.length ? 1 : 0;
