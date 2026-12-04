#!/usr/bin/env tsx
// FIRST-RUN SEAL-KEY NOTICE — the sealing-key backup notice (where runtime-seal.key lives, back it up)
// used to appear ONLY in `npm run setup` output. It is now part of the first-run status the UI already
// reads (/api/onboarding/status → sealKeyNotice), shown until the owner acknowledges it once, from the
// same text source (sealed-storage firstRunSealKeyNotice). Each probe is a fresh process on a scratch
// runtime + secure root (a "restart"), so persistence of the acknowledgement is real. Hermetic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const TSX = join(REPO, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs');

let passed = 0;
function pass(name: string): void { passed += 1; console.log(`  ok ${passed} - ${name}`); }

const scratch = mkdtempSync(join(tmpdir(), 'frsk-'));
try {
  const probe = join(scratch, 'probe.mts');
  writeFileSync(probe, `
    const { initDb } = await import(${JSON.stringify(join(REPO, 'server', 'src', 'storage', 'db.ts'))});
    const sealed = await import(${JSON.stringify(join(REPO, 'server', 'src', 'storage', 'sealed-storage.ts'))});
    const fr = await import(${JSON.stringify(join(REPO, 'server', 'src', 'storage', 'first-run.ts'))});
    const onboarding = await import(${JSON.stringify(join(REPO, 'server', 'src', 'routes', 'onboarding.ts'))});
    initDb();
    const phase = process.argv[2];
    const out = {};
    if (phase === 'seal') sealed.storeSealedSecret({ scope: 'connector:frsk', secretType: 'login', clearText: 'frsk-secret' });
    if (phase === 'ack') out.ack = fr.acknowledgeSealKeyNotice();
    out.state = fr.getSealKeyNoticeState();
    out.api = (await onboarding.buildFirstRunStatusForMerchant()).sealKeyNotice;
    out.creating = sealed.firstRunSealKeyNotice(out.state.keyFile, 'creating');
    out.created = sealed.firstRunSealKeyNotice(out.state.keyFile, 'created');
    console.log('FRSK ' + JSON.stringify(out));
    process.exit(0);
  `);
  const baseEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, SOLOMON_RUNTIME_ROOT: join(scratch, 'rt'), SOLOMON_SECURE_ROOT: join(scratch, 'secure'), SOLOMON_MODE: 'local', HOME: join(scratch, 'home'), NODE_ENV: 'test', ...extra };
    for (const k of ['SOLOMON_DATA_DIR', 'SOLOMON_RUNTIME_DATA_DIR', 'SOLOMON_PACKAGED_RUNTIME', 'SOLOMON_ENV_PATH', ...(extra.SOLOMON_SEALING_KEY ? [] : ['SOLOMON_SEALING_KEY'])]) delete env[k];
    return env;
  };
  mkdirSync(join(scratch, 'rt'), { recursive: true });
  const run = (phase: string, extra: Record<string, string> = {}): any => {
    const r = spawnSync(process.execPath, ['--experimental-sqlite', TSX, probe, phase], { cwd: join(scratch, 'rt'), env: baseEnv(extra), encoding: 'utf8', timeout: 180_000 });
    const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('FRSK '));
    assert.ok(line, `probe ${phase} ran (exit ${r.status}): ${(r.stderr ?? '').slice(-1200)}`);
    return JSON.parse(line!.slice(5));
  };

  // 1. Fresh device: no key yet → the first-run API carries the notice, in the setup wording.
  const fresh = run('read');
  assert.equal(fresh.state.show, true, JSON.stringify(fresh.state));
  assert.match(fresh.state.keyFile, /[\\/]secure[\\/]keys[\\/]runtime-seal\.key$/);
  assert.equal(fresh.state.text, fresh.creating, 'the UI text IS firstRunSealKeyNotice (one source of truth)');
  assert.deepEqual(fresh.api, fresh.state, '/api/onboarding/status exposes it as sealKeyNotice');
  pass('fresh device: /api/onboarding/status → sealKeyNotice.show with firstRunSealKeyNotice text naming runtime-seal.key');

  // 2. The first seal creates the key; the notice stays until acknowledged, now saying it was created.
  const sealedOnce = run('seal');
  assert.equal(sealedOnce.state.show, true);
  assert.equal(sealedOnce.state.text, sealedOnce.created);
  assert.match(sealedOnce.state.text, /created this device's sealing key at .*runtime-seal\.key/);
  assert.match(sealedOnce.state.text, /Back that file up/);
  pass('after the key is minted the notice persists (not acknowledged yet), in the "created" wording of the same source');

  // 3. A restart does not dismiss it; only the owner's acknowledgement does, once, and it survives restarts.
  assert.equal(run('read').state.show, true, 'a restart alone never hides the notice');
  const acked = run('ack');
  assert.equal(acked.ack.show, false); assert.ok(acked.ack.acknowledgedAt);
  const after = run('read');
  assert.equal(after.state.show, false, 'acknowledged → gone after restart');
  assert.equal(after.api.show, false);
  assert.equal(after.state.acknowledgedAt, acked.ack.acknowledgedAt);
  pass('acknowledged once → hidden on every later status read, across restarts');

  // 4. An operator-provided SOLOMON_SEALING_KEY needs no notice (they own the key).
  const own = run('read', { SOLOMON_SEALING_KEY: 'ab'.repeat(32), SOLOMON_SECURE_ROOT: join(scratch, 'secure-own') });
  assert.equal(own.state.show, false); assert.equal(own.state.text, null);
  pass('operator-provided SOLOMON_SEALING_KEY → no notice');

  // 5. Wiring: the ack route is owner-authenticated; the UI renders the SERVER text and acknowledges it.
  const route = readFileSync(join(REPO, 'server', 'src', 'routes', 'onboarding.ts'), 'utf8');
  const authAt = route.indexOf("onboardingRouter.use(authSessionMiddleware, requireRoles(['ROOT']))");
  const ackAt = route.indexOf("onboardingRouter.post('/seal-key-notice/ack'");
  assert.ok(authAt > 0 && ackAt > authAt, 'the acknowledgement is behind the ROOT session like install/accept-terms');
  const api = readFileSync(join(REPO, 'app', 'src', 'lib', 'api.ts'), 'utf8');
  assert.match(api, /acknowledgeSealKeyNotice\(\)[\s\S]{0,200}\/onboarding\/seal-key-notice\/ack[\s\S]{0,80}method: 'POST'/);
  const fre = readFileSync(join(REPO, 'app', 'src', 'components', 'FirstRunExperience.tsx'), 'utf8');
  const render = fre.slice(fre.indexOf('const renderSealKeyNotice'), fre.indexOf('const recognizeWithInput'));
  assert.match(render, /status\.sealKeyNotice\?\.show && status\.sealKeyNotice\.text/);
  assert.match(render, /\{status\.sealKeyNotice\.text\}/, 'renders the server-provided text');
  assert.match(render, /onClick=\{handleAcknowledgeSealKeyNotice\}/);
  assert.match(fre, /const handleAcknowledgeSealKeyNotice[\s\S]{0,200}api\.acknowledgeSealKeyNotice\(\)/);
  const shell = fre.slice(fre.indexOf('data-scroll-region="first-run-content"'));
  assert.ok(shell.indexOf('{renderSealKeyNotice()}') > 0 && shell.indexOf('{renderSealKeyNotice()}') < shell.indexOf("renderInstallStep()"), 'shown above every first-run step');
  assert.ok(!/runtime-seal\.key|Back that file up/.test(fre), 'the UI holds no second copy of the notice text');
  pass('route is ROOT-gated; FirstRunExperience renders the server text above every step and posts the acknowledgement');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`FIRST_RUN_SEAL_KEY_NOTICE PASS · ${passed} checks`);
