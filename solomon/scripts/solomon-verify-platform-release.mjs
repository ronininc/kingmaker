import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { signReleaseAttestation } from './lib/solomon-release-attestation.mjs';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? '').trim() : '';
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { encoding: 'utf8', env });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
  if (result.error || result.status !== 0) throw new Error(`PLATFORM_RELEASE_VERIFICATION_FAILED: ${command}: ${output || result.error?.message || 'unknown error'}`);
  return output;
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const file = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(file, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(file);
  }
  return hash.digest('hex');
}

function sourceCommit() {
  const fromCi = String(process.env.GITHUB_SHA ?? '').trim();
  if (/^[a-f0-9]{40}$/i.test(fromCi)) return fromCi;
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  if (!/^[a-f0-9]{40}$/i.test(commit)) throw new Error('RELEASE_SOURCE_COMMIT_INVALID');
  return commit;
}

const platform = arg('--platform');
const artifactPath = path.resolve(arg('--artifact'));
const appPathValue = arg('--app');
const notarizationRecordValue = arg('--notarization-record');
const outputPath = path.resolve(arg('--out'));
if (!['windows', 'mac'].includes(platform)) throw new Error('PLATFORM_RELEASE_VERIFICATION_REQUIRES_WINDOWS_OR_MAC');
if (!outputPath || !arg('--out')) throw new Error('PLATFORM_RELEASE_PROOF_OUTPUT_REQUIRED');
if (!fs.existsSync(artifactPath) || !fs.statSync(artifactPath).isFile()) throw new Error('PLATFORM_RELEASE_ARTIFACT_MISSING');

const common = {
  schemaVersion: 1,
  kind: 'SOLOMON_PLATFORM_RELEASE_ATTESTATION',
  platform,
  sourceCommit: sourceCommit(),
  artifactName: path.basename(artifactPath),
  artifactSha256: sha256File(artifactPath),
  artifactBytes: fs.statSync(artifactPath).size,
  createdAt: new Date().toISOString(),
  runner: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local-platform',
};

let payload;
if (platform === 'windows') {
  if (process.platform !== 'win32') throw new Error('WINDOWS_RELEASE_VERIFICATION_REQUIRES_WINDOWS');
  const script = [
    "$signature = Get-AuthenticodeSignature -LiteralPath $env:SOLOMON_VERIFY_ARTIFACT_PATH",
    "$result = [ordered]@{ status = $signature.Status.ToString(); thumbprint = $signature.SignerCertificate.Thumbprint; timestampThumbprint = $signature.TimeStamperCertificate.Thumbprint }",
    "$result | ConvertTo-Json -Compress",
  ].join('; ');
  const raw = run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { ...process.env, SOLOMON_VERIFY_ARTIFACT_PATH: artifactPath });
  const signature = JSON.parse(raw.split(/\r?\n/).filter(Boolean).at(-1));
  if (signature.status !== 'Valid' || !signature.thumbprint || !signature.timestampThumbprint) throw new Error('WINDOWS_AUTHENTICODE_OR_TIMESTAMP_INVALID');
  payload = {
    ...common,
    status: 'WINDOWS_SIGNED_RELEASE_VERIFIED',
    signed: true,
    signatureVerified: true,
    timestampVerified: true,
    verificationMethod: 'Get-AuthenticodeSignature',
    signerIdentityDigest: createHash('sha256').update(String(signature.thumbprint)).digest('hex'),
    timestampIdentityDigest: createHash('sha256').update(String(signature.timestampThumbprint)).digest('hex'),
  };
} else {
  if (process.platform !== 'darwin') throw new Error('MAC_RELEASE_VERIFICATION_REQUIRES_MACOS');
  const appPath = path.resolve(appPathValue);
  if (!appPathValue || !fs.existsSync(appPath) || !fs.statSync(appPath).isDirectory()) throw new Error('MAC_RELEASE_APP_BUNDLE_MISSING');
  const notarizationRecordPath = path.resolve(notarizationRecordValue);
  if (!notarizationRecordValue || !fs.existsSync(notarizationRecordPath) || !fs.statSync(notarizationRecordPath).isFile()) {
    throw new Error('MAC_NOTARIZATION_RECORD_MISSING');
  }
  const notarizationRecord = JSON.parse(fs.readFileSync(notarizationRecordPath, 'utf8'));
  if (notarizationRecord.status !== 'Accepted' || typeof notarizationRecord.id !== 'string' || !notarizationRecord.id) {
    throw new Error('MAC_NOTARIZATION_RECORD_INVALID');
  }
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=4', appPath]);
  const signingDetail = run('codesign', ['--display', '--verbose=4', appPath]);
  const gatekeeper = run('spctl', ['--assess', '--type', 'execute', '--verbose=4', appPath]);
  const stapler = run('xcrun', ['stapler', 'validate', artifactPath]);
  if (!/Authority=Developer ID Application:/i.test(signingDetail)) throw new Error('MAC_DEVELOPER_ID_SIGNATURE_INVALID');
  payload = {
    ...common,
    status: 'MAC_SIGNED_NOTARIZED_RELEASE_VERIFIED',
    signed: true,
    signatureVerified: true,
    notarized: true,
    notarizationVerified: true,
    gatekeeperVerified: true,
    stapledTicketVerified: true,
    verificationMethod: 'codesign+spctl+stapler',
    signerIdentityDigest: createHash('sha256').update(signingDetail).digest('hex'),
    gatekeeperProofDigest: createHash('sha256').update(gatekeeper).digest('hex'),
    notarizationProofId: createHash('sha256').update(notarizationRecord.id).digest('hex'),
  };
}

const attestation = signReleaseAttestation(payload, process.env.SOLOMON_RELEASE_ATTESTATION_PRIVATE_KEY_BASE64);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(attestation, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
console.log(`${attestation.status}: ${outputPath}`);
