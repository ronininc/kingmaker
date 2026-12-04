#!/usr/bin/env tsx
// BOOT LOG NOISE — a fresh boot printed ~80 console lines, most of them a subsystem saying "ready"
// (≈25 startup-graph "<x> ready" latency lines, "Tenant created/verified" ×3, "Schema created/verified",
// "available by lazy activation" / "deferred" notes, "guardrail armed"…). They buried the lines an
// operator must act on. Those benign lines are now logger.debug: still written to solomon.log (nothing
// lost), echoed to the console only with SOLOMON_LOG_LEVEL=debug. Warnings, failures, the listening
// line, the posture summary and audit records are untouched. Hermetic: a child process on a scratch root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const TSX = join(REPO, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');

let passed = 0;
function pass(name: string): void { passed += 1; console.log(`  ok ${passed} - ${name}`); }

const scratch = mkdtempSync(join(tmpdir(), 'boot-noise-'));
try {
  const probe = join(scratch, 'probe.mts');
  writeFileSync(probe, `
    const { logger } = await import(${JSON.stringify(join(REPO, 'server', 'src', 'utils', 'logging.ts'))});
    logger.debug('startup-graph', 'probe-benign ready');
    logger.info('server', 'probe-info');
    logger.warn('server', 'probe-warn');
    setTimeout(() => process.exit(0), 200);
  `);
  const run = (tag: string, extra: Record<string, string>) => {
    const env: NodeJS.ProcessEnv = { ...process.env, SOLOMON_RUNTIME_ROOT: join(scratch, tag), HOME: join(scratch, 'home'), ...extra };
    delete env.SOLOMON_DATA_DIR;
    if (!extra.SOLOMON_LOG_LEVEL) delete env.SOLOMON_LOG_LEVEL;
    const r = spawnSync(process.execPath, ['--experimental-sqlite', TSX, probe], { cwd: scratch, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return { stdout: r.stdout, file: readFileSync(join(scratch, tag, 'data', 'logs', 'solomon.log'), 'utf8') };
  };
  const quiet = run('quiet', {});
  assert.ok(!quiet.stdout.includes('probe-benign'), 'a DEBUG line is not echoed to the console by default');
  assert.ok(quiet.stdout.includes('probe-info') && quiet.stdout.includes('probe-warn'), 'INFO/WARN still reach the console');
  assert.match(quiet.file, /"level":"DEBUG","context":"startup-graph","message":"probe-benign ready"/, 'the DEBUG line is still in solomon.log');
  pass('logger.debug → solomon.log always, console only on request');
  const loud = run('loud', { SOLOMON_LOG_LEVEL: 'debug' });
  assert.ok(loud.stdout.includes('probe-benign'), 'SOLOMON_LOG_LEVEL=debug echoes DEBUG to the console');
  pass('SOLOMON_LOG_LEVEL=debug restores the full console boot log');

  const index = readFileSync(join(REPO, 'server', 'src', 'index.ts'), 'utf8');
  const demoted = [
    "logger.debug('startup-graph', `${name} ready`",
    "logger.debug('startup-graph', 'runtime orchestrator available by lazy activation')",
    "logger.debug('startup-graph', 'sovereign knowledge available by lazy activation')",
    "logger.debug('startup-graph', 'engine expertise available by lazy shard activation')",
    "logger.debug('startup-graph', 'dimos MCP catalog deferred to task activation')",
    "logger.debug('startup-graph', 'reasoning model deferred to post-turn background learning')",
    "logger.debug('startup-graph', 'memory-pressure guardrail armed (reactive anti-swap)')",
    "logger.debug('startup-graph', 'contrast queue armed (drains on interactive idle)')",
  ];
  for (const d of demoted) assert.ok(index.includes(d), `demoted: ${d}`);
  assert.ok(readFileSync(join(REPO, 'server', 'src', 'storage', 'db.ts'), 'utf8').includes("logger.debug('db', 'Schema created/verified')"));
  assert.ok(readFileSync(join(REPO, 'server', 'src', 'storage', 'tenants.ts'), 'utf8').includes("logger.debug('tenants', 'Tenant created/verified'"));
  assert.ok(readFileSync(join(REPO, 'server', 'src', 'runtime', 'update-engine.ts'), 'utf8').includes("logger.debug('update-engine', 'Runtime payload update engine initialized'"));
  pass('the benign, repetitive boot lines are logger.debug');

  const kept = [
    "logger.warn('startup-graph', 'memory-pressure guardrail not armed')",
    "logger.warn('startup-graph', 'contrast queue not armed')",
    "logger.warn('startup-graph', 'reasoning model preload skipped (Ollama unavailable)')",
    "logger.warn('startup-graph', 'runtime capacity plan unavailable'",
    "logger.error('startup-graph', 'engine expertise warm-up failed'",
    "logger.warn('server', operatorAuth.message)",
  ];
  for (const k of kept) assert.ok(index.includes(k), `still loud: ${k}`);
  assert.match(index, /logger\.info\('server', `Solomon runtime listening on/);
  assert.match(index, /logger\.info\('server', 'Startup posture summary'/);
  assert.ok(!/logger\.debug\([^)]*(?:fail|unavailable|not armed|skipped|refus)/i.test(index), 'no failure/degradation line was demoted');
  pass('warnings, failures, the listening line and the posture summary stay on the console');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`BOOT_LOG_NOISE PASS · ${passed} checks`);
