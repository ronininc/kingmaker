import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The TypeScript implementation test is the canonical UI contract. This proof
// intentionally delegates to it instead of carrying a second, stale inventory
// of retired shell components.
const root = process.cwd();
const runner = path.join(root, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');
const test = path.join(root, 'tests', 'holographic-ui-implementation', 'run.ts');
const result = spawnSync(process.execPath, ['--experimental-sqlite', runner, test], {
  cwd: root,
  env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite' },
  encoding: 'utf8',
  timeout: 180_000,
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

const passed = result.status === 0;
const proofPath = path.join(root, '.test-runtime', 'proofs', 'holographic-ui-implementation-proof.json');
mkdirSync(path.dirname(proofPath), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify({
  schemaVersion: '1.0.0',
  status: passed ? 'HOLOGRAPHIC_UI_IMPLEMENTATION_PROOF_PASS' : 'HOLOGRAPHIC_UI_IMPLEMENTATION_PROOF_FAILED',
  testedAt: new Date().toISOString(),
  canonicalTest: 'tests/holographic-ui-implementation/run.ts',
  exitCode: result.status,
  signal: result.signal ?? null,
  timedOut: result.error?.code === 'ETIMEDOUT',
}, null, 2)}\n`);

if (!passed) {
  console.error(`HOLOGRAPHIC_UI_IMPLEMENTATION_PROOF_FAILED: canonical test exited ${result.status ?? 'without status'}`);
  process.exit(result.status ?? 1);
}
console.log('HOLOGRAPHIC_UI_IMPLEMENTATION_PROOF_PASS');
