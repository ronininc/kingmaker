import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { verifyReleaseAttestation } from './lib/solomon-release-attestation.mjs';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const configuredReportPath = String(process.env.SOLOMON_SIGNING_READINESS_REPORT_PATH ?? '').trim();
const reportPath = configuredReportPath ? path.resolve(configuredReportPath) : path.join(proofDir, 'signing-readiness-proof.json');
const requireSignedRelease = process.argv.includes('--require-signed-release');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function hasAll(values) {
  return values.every((value) => typeof value === 'string' && value.trim().length > 0);
}

const packageJson = JSON.parse(read('package.json'));
const macWorkflow = read('.github/workflows/solomon-macos-build.yml');
const windowsWorkflow = read('.github/workflows/solomon-windows-release-update.yml');
const finalReleaseReport = read('scripts/solomon-final-release-report.mjs');
const runElectronBuilder = read('desktop/run-electron-builder.mjs');
const runtimeUpdatePayload = read('server/src/runtime/runtime-update-payload.ts');
const updateSigner = read('server/src/runtime/update-signer.ts');
const windowsProofPath = (process.env.SOLOMON_WINDOWS_SIGNED_RELEASE_PROOF_PATH ?? '').trim();
const macProofPath = (process.env.SOLOMON_MAC_SIGNED_RELEASE_PROOF_PATH ?? '').trim();
const attestationPublicKey = (process.env.SOLOMON_RELEASE_ATTESTATION_PUBLIC_KEY_BASE64 ?? '').trim();
const windowsProof = readJsonIfExists(windowsProofPath);
const macProof = readJsonIfExists(macProofPath);
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

const windowsSigningSecretsPresent = hasAll([
  process.env.WINDOWS_SIGNING_CERTIFICATE_BASE64 ?? process.env.CSC_LINK ?? '',
  process.env.WINDOWS_SIGNING_CERTIFICATE_PASSWORD ?? process.env.CSC_KEY_PASSWORD ?? '',
]);
const macSigningSecretsPresent = hasAll([
  process.env.APPLE_ID ?? '',
  process.env.APPLE_APP_SPECIFIC_PASSWORD ?? '',
  process.env.APPLE_TEAM_ID ?? '',
  process.env.CSC_LINK ?? '',
  process.env.CSC_KEY_PASSWORD ?? '',
]);

const windowsAttestation = verifyReleaseAttestation(windowsProof, attestationPublicKey, { platform: 'windows', sourceCommit });
const macAttestation = verifyReleaseAttestation(macProof, attestationPublicKey, { platform: 'mac', sourceCommit });
const windowsSignatureVerified = windowsAttestation.verified;
const macSignatureVerified = macAttestation.verified;
const macNotarizationVerified = macAttestation.verified && macProof?.notarizationVerified === true;
const signedReleaseReady = windowsSignatureVerified && macSignatureVerified && macNotarizationVerified;

const localUnsignedAllowed = packageJson.build?.win?.signAndEditExecutable === false
  && packageJson.build?.win?.verifyUpdateCodeSignature === false
  && runElectronBuilder.includes("releaseSigningMode === 'required'")
  && runElectronBuilder.includes("SOLOMON_SKIP_NSIS_SIGN: releaseSigningRequired ? 'false' : 'true'");
const releaseSigningModeImplemented = runElectronBuilder.includes('Required Windows release signing credentials are missing')
  && runElectronBuilder.includes('Required macOS signing/notarization credentials are missing')
  && runElectronBuilder.includes('signAndEditExecutable: releaseSigningRequired')
  && runElectronBuilder.includes('notarize: releaseSigningRequired');
const windowsWorkflowFailClosed = windowsWorkflow.includes('SOLOMON_RELEASE_SIGNING: required')
  && windowsWorkflow.includes('Verify signed and timestamped Windows release')
  && windowsWorkflow.includes('windows-signed-release-attestation.json');
const macWorkflowTruthful = macWorkflow.includes("'required' || 'local-unsigned'")
  && macWorkflow.includes('Verify signed and notarized macOS release')
  && macWorkflow.includes('mac-signed-release-attestation.json')
  && macWorkflow.includes('publicNotarizedMacReleaseReady: signed && notarized');
const releaseReportTruthful = finalReleaseReport.includes('macSigned && macNotarized')
  && finalReleaseReport.includes('publicNotarizedMacReleaseReady');
const runtimeUpdateHashGatePresent = runtimeUpdatePayload.includes('Runtime update payload hash does not match the signed manifest.');
const governedUpdateSigningPresent = updateSigner.includes('getUpdateSigningSecret')
  && updateSigner.includes('verifySignature');

const blockers = [
  signedReleaseReady ? null : 'SIGNED_RELEASE_READY_FALSE',
  windowsSignatureVerified ? null : 'WINDOWS_SIGNATURE_PROOF_MISSING',
  macSignatureVerified ? null : 'MAC_SIGNATURE_PROOF_MISSING',
  macNotarizationVerified ? null : 'MAC_NOTARIZATION_PROOF_MISSING',
  attestationPublicKey ? null : 'RELEASE_ATTESTATION_PUBLIC_KEY_MISSING',
  localUnsignedAllowed ? null : 'LOCAL_UNSIGNED_TEST_MODE_NOT_EXPLICIT',
  releaseSigningModeImplemented ? null : 'RELEASE_SIGNING_FAIL_CLOSED_MODE_MISSING',
  windowsWorkflowFailClosed ? null : 'WINDOWS_RELEASE_WORKFLOW_SIGNING_GUARD_MISSING',
  macWorkflowTruthful ? null : 'MAC_WORKFLOW_SIGNING_TRUTH_GUARD_MISSING',
  releaseReportTruthful ? null : 'FINAL_RELEASE_SIGNED_CLAIM_GUARD_MISSING',
  runtimeUpdateHashGatePresent ? null : 'RUNTIME_UPDATE_HASH_GATE_MISSING',
  governedUpdateSigningPresent ? null : 'GOVERNED_UPDATE_SIGNER_MISSING',
].filter(Boolean);

const report = {
  status: signedReleaseReady ? 'SIGNED_RELEASE_READY' : 'UNSIGNED_LOCAL_TEST',
  ok: true,
  signedReleaseReady,
  localUnsignedTestAllowed: localUnsignedAllowed,
  windowsSigningSecretsPresent,
  macSigningSecretsPresent,
  windowsSignatureVerified,
  macSignatureVerified,
  macNotarizationVerified,
  releaseSigningModeImplemented,
  windowsWorkflowFailClosed,
  attestationPublicKeyConfigured: Boolean(attestationPublicKey),
  sourceCommit,
  windowsProofPath: windowsProofPath || null,
  macProofPath: macProofPath || null,
  windowsAttestationBlockers: windowsAttestation.blockers,
  macAttestationBlockers: macAttestation.blockers,
  reportPath,
  blockers,
  operatorInstructions: [
    'For Windows flagship release: configure a real code-signing certificate secret and verify the installer signature with signtool before promotion.',
    'For macOS flagship release: configure APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID, CSC_LINK, and CSC_KEY_PASSWORD, then verify codesign and notarization output.',
    'Download the platform attestations produced by the Windows and macOS release workflows for this exact commit.',
    'Set SOLOMON_WINDOWS_SIGNED_RELEASE_PROOF_PATH, SOLOMON_MAC_SIGNED_RELEASE_PROOF_PATH, and SOLOMON_RELEASE_ATTESTATION_PUBLIC_KEY_BASE64; readiness verifies both Ed25519 attestations and their commit binding.',
    'Unsigned local artifacts may be used only for local test validation, not as signed customer flagship releases.',
  ],
  inspected: {
    windowsSignAndEditExecutable: packageJson.build?.win?.signAndEditExecutable ?? null,
    windowsVerifyUpdateCodeSignature: packageJson.build?.win?.verifyUpdateCodeSignature ?? null,
    localUnsignedAllowed,
    releaseSigningModeImplemented,
    windowsWorkflowFailClosed,
    macWorkflowTruthful,
    releaseReportTruthful,
    runtimeUpdateHashGatePresent,
    governedUpdateSigningPresent,
  },
};

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

if (requireSignedRelease && !signedReleaseReady) {
  console.log(`SIGNED_RELEASE_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`${report.status}: ${reportPath}`);
