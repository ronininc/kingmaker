import { spawnSync } from 'node:child_process';

const r = spawnSync('npm', ['run', 'test:codegen-flagship-functional'], { stdio: 'inherit' });

// `r.status` is null when the child is terminated by a signal (SIGKILL under an
// OOM, SIGTERM from a CI timeout) and when the spawn itself fails. The previous
// `process.exit(r.status || 0)` coerced that null to 0, so a suite killed before
// it could run a single assertion reported PASS. Every non-clean outcome now
// exits non-zero and names which one it was.
if (r.error) {
  console.error(`CODEGEN_FLAGSHIP_FUNCTIONAL_PROOF FAIL: could not spawn the suite: ${r.error.message}`);
  process.exit(1);
}
if (r.signal) {
  console.error(`CODEGEN_FLAGSHIP_FUNCTIONAL_PROOF FAIL: suite terminated by signal ${r.signal}; no result was produced`);
  process.exit(1);
}
if (typeof r.status !== 'number') {
  console.error('CODEGEN_FLAGSHIP_FUNCTIONAL_PROOF FAIL: suite produced no exit status');
  process.exit(1);
}
if (r.status !== 0) {
  console.error(`CODEGEN_FLAGSHIP_FUNCTIONAL_PROOF FAIL: suite exited ${r.status}`);
  process.exit(r.status);
}

console.log('CODEGEN_FLAGSHIP_FUNCTIONAL_PROOF PASS');
