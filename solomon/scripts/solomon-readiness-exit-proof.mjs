import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const proofPath = join(root, '.test-runtime', 'proofs', 'readiness-exit-proof.json');
const forcedBlocker = 'READINESS_EXIT_PROOF_BLOCKER';

function readProof(name) {
  const candidate = join(root, '.test-runtime', 'proofs', name);
  if (!existsSync(candidate)) return null;
  try {
    return JSON.parse(readFileSync(candidate, 'utf8'));
  } catch {
    return null;
  }
}

function runReadiness(args = []) {
  return spawnSync(process.execPath, ['scripts/solomon-readiness.mjs', ...args], {
    cwd: root,
    env: {
      ...process.env,
      SOLOMON_READINESS_FORCE_BLOCKERS: forcedBlocker,
    },
    encoding: 'utf8',
    windowsHide: true,
  });
}

function outputOf(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`;
}

function fail(message, report) {
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify({ status: 'READINESS_EXIT_PROOF_FAILED', message, ...report }, null, 2)}\n`, 'utf8');
  console.error(message);
  process.exit(1);
}

const enforcing = runReadiness();
const enforcingOutput = outputOf(enforcing);
const signingProof = readProof('signing-readiness-proof.json');
const publicSaasProof = readProof('public-saas-readiness-proof.json');
if (enforcing.status === 0) {
  fail('Readiness exited zero while RELEASE_GATE_HOLD was forced.', {
    enforcingStatus: enforcing.status,
    enforcingOutput,
  });
}
if (!enforcingOutput.includes('RELEASE_GATE_HOLD') || !enforcingOutput.includes(forcedBlocker)) {
  fail('Readiness did not report the forced release blocker.', {
    enforcingStatus: enforcing.status,
    enforcingOutput,
  });
}
if (signingProof && signingProof.signedReleaseReady !== true && !enforcingOutput.includes('SIGNED_RELEASE_NOT_READY')) {
  fail('Readiness treated a present-but-failing signing proof as release ready.', {
    enforcingStatus: enforcing.status,
    enforcingOutput,
  });
}
if (publicSaasProof && publicSaasProof.publicSaasReady !== true && !enforcingOutput.includes('PUBLIC_SAAS_NOT_READY')) {
  fail('Readiness treated a present-but-failing public SaaS proof as release ready.', {
    enforcingStatus: enforcing.status,
    enforcingOutput,
  });
}

const reportOnly = runReadiness(['--report-only']);
const reportOnlyOutput = outputOf(reportOnly);
if (reportOnly.status !== 0) {
  fail('Readiness report-only mode did not exit zero.', {
    enforcingStatus: enforcing.status,
    reportOnlyStatus: reportOnly.status,
    reportOnlyOutput,
  });
}
if (!reportOnlyOutput.includes('READINESS_REPORT_ONLY')) {
  fail('Readiness report-only mode did not disclose report-only behavior.', {
    reportOnlyStatus: reportOnly.status,
    reportOnlyOutput,
  });
}

const report = {
  status: 'READINESS_EXIT_PROOF_PASS',
  generatedAt: new Date().toISOString(),
  forcedBlocker,
  enforcingStatus: enforcing.status,
  reportOnlyStatus: reportOnly.status,
  presentSigningFailureHeld: signingProof ? signingProof.signedReleaseReady !== true : null,
  presentPublicSaasFailureHeld: publicSaasProof ? publicSaasProof.publicSaasReady !== true : null,
  disclosure: 'A forced release blocker can only fail readiness unless --report-only is explicitly supplied.',
};

mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify(report, null, 2));
