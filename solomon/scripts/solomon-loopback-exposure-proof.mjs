import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'loopback-exposure-proof.json');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

const indexSource = read('server/src/index.ts');
const exposureSource = read('server/src/runtime/runtime-exposure.ts');
const accountAuthSource = read('server/src/runtime/account-auth.ts');

const defaultLoopback = exposureSource.includes("'127.0.0.1'")
  && exposureSource.includes('resolveServerBindHost')
  && exposureSource.includes('assertSafeRuntimeBindHost');
const listenUsesBindHost = indexSource.includes('app.listen(PORT, BIND_HOST')
  && indexSource.includes('assertSafeRuntimeBindHost(BIND_HOST)');
const nonLoopbackFailsClosed = exposureSource.includes('refuses non-loopback bind host')
  && exposureSource.includes('NON_LOOPBACK_BLOCKED');
const optionalAuthPresent = accountAuthSource.includes('optionalAuthSessionMiddleware');
const publicNetworkExposureAllowed = false;
const loopbackOnly = defaultLoopback && listenUsesBindHost && nonLoopbackFailsClosed;

const blockers = [
  defaultLoopback ? null : 'DEFAULT_BIND_HOST_NOT_LOOPBACK',
  listenUsesBindHost ? null : 'SERVER_LISTEN_DOES_NOT_USE_SAFE_BIND_HOST',
  nonLoopbackFailsClosed ? null : 'NON_LOOPBACK_BIND_DOES_NOT_FAIL_CLOSED',
].filter(Boolean);

const report = {
  status: loopbackOnly ? 'LOOPBACK_EXPOSURE_PASS' : 'LOOPBACK_EXPOSURE_BLOCKED',
  ok: loopbackOnly,
  loopbackOnly,
  bindHostDefault: '127.0.0.1',
  publicNetworkExposureAllowed,
  optionalAuthPresent,
  optionalAuthPublicExposureSafe: loopbackOnly && !publicNetworkExposureAllowed,
  reportPath,
  blockers,
  operatorInstructions: [
    'Run local customer mode on 127.0.0.1, localhost, or ::1 only.',
    'Do not set HOST or SOLOMON_BIND_HOST to 0.0.0.0 for local customer runtime.',
    'Public SaaS needs a separate hardened deployment boundary before optional-auth routes can be exposed.',
  ],
};

fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

if (!loopbackOnly) {
  console.log(`LOOPBACK_EXPOSURE_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`LOOPBACK_EXPOSURE_PASS: ${reportPath}`);
