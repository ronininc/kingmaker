import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { signReleaseAttestation, verifyReleaseAttestation } from '../../scripts/lib/solomon-release-attestation.mjs';

const root = process.cwd();
const sourceCommit = 'a'.repeat(40);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privateKeyBase64 = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64');
const publicKeyBase64 = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString('base64');
const windowsPayload = {
  schemaVersion: 1,
  kind: 'SOLOMON_PLATFORM_RELEASE_ATTESTATION',
  platform: 'windows',
  status: 'WINDOWS_SIGNED_RELEASE_VERIFIED',
  sourceCommit,
  artifactName: 'Solomon-Setup.exe',
  artifactSha256: 'b'.repeat(64),
  artifactBytes: 1024,
  createdAt: '2026-07-22T00:00:00.000Z',
  signed: true,
  signatureVerified: true,
  timestampVerified: true,
  verificationMethod: 'Get-AuthenticodeSignature',
  signerIdentityDigest: 'e'.repeat(64),
  timestampIdentityDigest: 'f'.repeat(64),
};
const windows = signReleaseAttestation(windowsPayload, privateKeyBase64);
assert.equal(verifyReleaseAttestation(windows, publicKeyBase64, { platform: 'windows', sourceCommit }).verified, true);
console.log('PASS RSB-01 Windows release claims require a valid Ed25519 attestation bound to the exact source commit');

const tampered = { ...windows, artifactSha256: 'c'.repeat(64) };
const tamperedResult = verifyReleaseAttestation(tampered, publicKeyBase64, { platform: 'windows', sourceCommit });
assert.equal(tamperedResult.verified, false);
assert.ok(tamperedResult.blockers.includes('RELEASE_ATTESTATION_SIGNATURE_INVALID'));
const wrongCommit = verifyReleaseAttestation(windows, publicKeyBase64, { platform: 'windows', sourceCommit: 'd'.repeat(40) });
assert.equal(wrongCommit.verified, false);
assert.ok(wrongCommit.blockers.includes('PLATFORM_ATTESTATION_COMMIT_MISMATCH'));
console.log('PASS RSB-02 artifact or commit tampering invalidates release readiness instead of accepting self-asserted JSON');

const mac = signReleaseAttestation({
  ...windowsPayload,
  platform: 'mac',
  status: 'MAC_SIGNED_NOTARIZED_RELEASE_VERIFIED',
  artifactName: 'Solomon.dmg',
  verificationMethod: 'codesign+spctl+stapler',
  notarized: true,
  notarizationVerified: true,
  gatekeeperVerified: true,
  stapledTicketVerified: true,
  gatekeeperProofDigest: '1'.repeat(64),
  notarizationProofId: '2'.repeat(64),
}, privateKeyBase64);
assert.equal(verifyReleaseAttestation(mac, publicKeyBase64, { platform: 'mac', sourceCommit }).verified, true);
const unstapled = signReleaseAttestation({ ...mac, stapledTicketVerified: false, attestationSignature: undefined }, privateKeyBase64);
const unstapledResult = verifyReleaseAttestation(unstapled, publicKeyBase64, { platform: 'mac', sourceCommit });
assert.equal(unstapledResult.verified, false);
assert.ok(unstapledResult.blockers.includes('MAC_PLATFORM_TRUST_NOT_VERIFIED'));
console.log('PASS RSB-03 macOS readiness requires Developer ID, Gatekeeper, notarization, and stapled-ticket proof together');

const wrapper = fs.readFileSync(path.join(root, 'desktop', 'run-electron-builder.mjs'), 'utf8');
const windowsWorkflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'solomon-windows-release-update.yml'), 'utf8');
const macWorkflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'solomon-macos-build.yml'), 'utf8');
assert.ok(wrapper.includes("SOLOMON_SKIP_NSIS_SIGN: releaseSigningRequired ? 'false' : 'true'"));
assert.ok(wrapper.includes('signAndEditExecutable: releaseSigningRequired'));
assert.ok(wrapper.includes('identity: releaseSigningRequired ? undefined : null'));
assert.ok(wrapper.includes('notarize: releaseSigningRequired'));
assert.ok(windowsWorkflow.includes('SOLOMON_RELEASE_SIGNING: required'));
assert.ok(windowsWorkflow.includes('Verify signed and timestamped Windows release'));
assert.ok(macWorkflow.includes('Verify signed and notarized macOS release'));
assert.ok(macWorkflow.includes('Notarize and staple public macOS disk image'));
assert.ok(macWorkflow.includes('--notarization-record .test-runtime/proofs/mac-dmg-notarization.json'));
console.log('PASS RSB-04 public workflows enable mandatory signing while the explicit local-test lane remains unsigned');

const invalidMode = spawnSync(process.execPath, ['desktop/run-electron-builder.mjs', '--win', 'dir'], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, SOLOMON_RELEASE_SIGNING: 'maybe' },
});
assert.notEqual(invalidMode.status, 0);
assert.match(`${invalidMode.stdout}\n${invalidMode.stderr}`, /must be local-unsigned or required/);
const missingCredentials = spawnSync(process.execPath, ['desktop/run-electron-builder.mjs', '--win', 'dir'], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, SOLOMON_RELEASE_SIGNING: 'required', CSC_LINK: '', WIN_CSC_LINK: '', CSC_KEY_PASSWORD: '', WIN_CSC_KEY_PASSWORD: '' },
});
assert.notEqual(missingCredentials.status, 0);
assert.match(`${missingCredentials.stdout}\n${missingCredentials.stderr}`, /Required Windows release signing credentials are missing/);
console.log('PASS RSB-05 invalid signing modes and missing required credentials fail before packaging or cleaning artifacts');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'solomon-release-signing-'));
const missingArtifact = spawnSync(process.execPath, [
  'scripts/solomon-verify-platform-release.mjs',
  '--platform', 'windows',
  '--artifact', path.join(tempRoot, 'missing.exe'),
  '--out', path.join(tempRoot, 'proof.json'),
], { cwd: root, encoding: 'utf8' });
assert.notEqual(missingArtifact.status, 0);
assert.match(`${missingArtifact.stdout}\n${missingArtifact.stderr}`, /PLATFORM_RELEASE_ARTIFACT_MISSING/);
console.log('PASS RSB-06 a missing artifact cannot produce a platform release attestation');

const actualCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
const windowsProofPath = path.join(tempRoot, 'windows.json');
const macProofPath = path.join(tempRoot, 'mac.json');
const readinessPath = path.join(tempRoot, 'readiness.json');
fs.writeFileSync(windowsProofPath, JSON.stringify(signReleaseAttestation({ ...windowsPayload, sourceCommit: actualCommit }, privateKeyBase64)));
fs.writeFileSync(macProofPath, JSON.stringify(signReleaseAttestation({
  ...windowsPayload,
  sourceCommit: actualCommit,
  platform: 'mac',
  status: 'MAC_SIGNED_NOTARIZED_RELEASE_VERIFIED',
  artifactName: 'Solomon.dmg',
  verificationMethod: 'codesign+spctl+stapler',
  notarized: true,
  notarizationVerified: true,
  gatekeeperVerified: true,
  stapledTicketVerified: true,
  gatekeeperProofDigest: '1'.repeat(64),
  notarizationProofId: '2'.repeat(64),
}, privateKeyBase64)));
const readinessEnv = {
  ...process.env,
  SOLOMON_WINDOWS_SIGNED_RELEASE_PROOF_PATH: windowsProofPath,
  SOLOMON_MAC_SIGNED_RELEASE_PROOF_PATH: macProofPath,
  SOLOMON_RELEASE_ATTESTATION_PUBLIC_KEY_BASE64: publicKeyBase64,
  SOLOMON_SIGNING_READINESS_REPORT_PATH: readinessPath,
};
const validReadiness = spawnSync(process.execPath, ['scripts/solomon-signing-readiness-proof.mjs', '--require-signed-release'], {
  cwd: root, encoding: 'utf8', env: readinessEnv,
});
assert.equal(validReadiness.status, 0, `${validReadiness.stdout}\n${validReadiness.stderr}`);
assert.equal(JSON.parse(fs.readFileSync(readinessPath, 'utf8')).signedReleaseReady, true);
const forgedWindows = JSON.parse(fs.readFileSync(windowsProofPath, 'utf8'));
forgedWindows.artifactBytes += 1;
fs.writeFileSync(windowsProofPath, JSON.stringify(forgedWindows));
const forgedReadiness = spawnSync(process.execPath, ['scripts/solomon-signing-readiness-proof.mjs', '--require-signed-release'], {
  cwd: root, encoding: 'utf8', env: readinessEnv,
});
assert.notEqual(forgedReadiness.status, 0);
assert.match(forgedReadiness.stdout, /SIGNED_RELEASE_BLOCKED/);
console.log('PASS RSB-07 readiness accepts two valid same-commit attestations and rejects a forged replacement');

const proofPath = path.join(root, '.test-runtime', 'proofs', 'release-signing-boundary-proof.json');
fs.mkdirSync(path.dirname(proofPath), { recursive: true });
fs.writeFileSync(proofPath, `${JSON.stringify({
  status: 'RELEASE_SIGNING_BOUNDARY_IMPLEMENTATION_PASS',
  passed: 7,
  failClosedSigningMode: true,
  cryptographicPlatformAttestations: true,
  selfAssertedJsonRejected: true,
  liveSignedWindowsArtifactVerified: false,
  liveSignedNotarizedMacArtifactVerified: false,
  disclosure: 'This proves signing-mode enforcement and attestation verification. It does not claim that current Windows or macOS release artifacts have been signed or notarized.',
}, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ status: 'RELEASE_SIGNING_BOUNDARY_IMPLEMENTATION_PASS', passed: 7, signedReleaseReady: false }));
