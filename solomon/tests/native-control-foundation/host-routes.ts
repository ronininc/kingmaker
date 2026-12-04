#!/usr/bin/env tsx
// NATIVE-CONTROL HOST ROUTES — Linux-runnable proofs for the ROOT host tier (press/type/focus/scroll and
// recall-screen-text) with a FAKE runner at the OS boundary (osascript/pbcopy/pbpaste/tesseract are
// interpreted by tests/control-surface-mac/fake-ax-world.mjs; nothing touches a real Mac):
//   1. without SOLOMON_NATIVE_CONTROL_HOST_ENABLED=1 every host mutation is 409 host_mutation_disabled
//      and the runner is never reached;
//   2. recall-screen-text refuses an imagePath outside the evidence dir with 400;
//   3. with the flag: no approval -> 403; a mismatched approval -> 403; a broker-minted approval bound to
//      native.<op> + argsHash({op,args}) runs EXACTLY once; replaying it -> 403; no broker -> 503;
//   4. a focused secure field is refused and nothing is pasted;
//   5. every call leaves a ledger row (an ATTEMPT row before a mutation runs) and the tenant chain verifies;
//   6. with the ledger down, an APPROVED mutation is refused 503 audit_unavailable and nothing runs.
// The darwin-only live primitives stay in run.ts, which honestly SKIPs off macOS.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, '../..');
  const runtime = mkdtempSync(join(tmpdir(), 'native-host-'));
  process.env.SOLOMON_RUNTIME_ROOT = runtime;
  process.env.SOLOMON_DATA_DIR = join(runtime, 'data');
  delete process.env.SOLOMON_NATIVE_CONTROL_HOST_ENABLED;

  const worldPath = join(runtime, 'world.json');
  const logPath = join(runtime, 'world.log');
  writeFileSync(logPath, '');
  writeFileSync(worldPath, JSON.stringify({
    front: { name: 'Mail', pid: 501, window: 'New Message' },
    clipboard: 'owner clipboard',
    elements: [
      { role: 'AXButton', title: 'Send Later' },
      { role: 'AXButton', title: 'Send' },
      { role: 'AXTextField', title: 'Subject', focused: true },
    ],
  }));
  const { runFakeTool } = await import(join(root, 'tests/control-surface-mac/fake-ax-world.mjs'));
  const runs: Array<{ cmd: string; args: string[] }> = [];
  const foundation = await import(join(root, 'server/src/runtime/native-control/macos-control-foundation.ts'));
  foundation.setNativeControlRunnerForTests({
    platform: 'darwin',
    run: (cmd: string, args: string[], opts: { input?: string | Buffer; encoding?: 'utf8' | 'buffer' }) => {
      runs.push({ cmd, args });
      assert.ok(!args.some((a) => /do shell script/i.test(a)), 'no AppleScript ever shells out');
      const res = runFakeTool(cmd, args, opts.input ? String(opts.input) : '', worldPath, logPath);
      return { status: res.code, stdout: opts.encoding === 'buffer' ? Buffer.from(res.stdout) : res.stdout, stderr: res.stderr };
    },
  });
  const world = () => JSON.parse(readFileSync(worldPath, 'utf8'));
  const setWorld = (mut: (w: any) => void) => { const w = world(); mut(w); writeFileSync(worldPath, JSON.stringify(w)); };
  const pressRuns = () => runs.filter((r) => r.cmd === 'osascript' && r.args.some((a) => a.includes('solomon-ax:press'))).length;

  const { initDb } = await import(join(root, 'server/src/storage/db.ts'));
  const { createTenant } = await import(join(root, 'server/src/storage/tenants.ts'));
  initDb();
  try { createTenant('primary', 'Primary'); } catch { /* exists */ }
  const contracts = await import(join(root, 'server/src/runtime/control-surface/contracts.ts'));
  const fakes = await import(join(root, 'tests/control-surface-mac/fake-authority.ts'));
  contracts.resetControlSurfaceForTests();
  const { broker } = fakes.registerFakeAuthority();

  const { default: express } = await import(join(root, 'server/node_modules/express/index.js')) as any;
  const routes = await import(join(root, 'server/src/routes/native-control.ts'));
  const app = express(); app.use(express.json());
  app.use('/api/native-control/host', (_req: any, res: any, next: any) => {
    res.locals.authSession = { sessionId: 's', sessionToken: 't', expiresAt: '', account: { id: 'owner-1', role: 'ROOT', defaultTenantId: 'primary', accountStatus: 'ACTIVE' } };
    next();
  }, routes.nativeControlHostRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/native-control/host`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  let passed = 0;
  const ok = (label: string) => { passed += 1; console.log(`PASS ${label}`); };

  try {
    // ── 1. flag off -> 409, runner never reached ──
    for (const [path, body] of [
      ['/accessibility/press', { label: 'Send', confirmed: true }],
      ['/accessibility/type', { text: 'hi', confirmed: true }],
      ['/accessibility/focus', { label: 'Subject', confirmed: true }],
      ['/accessibility/scroll', { direction: 'down', amount: 1, confirmed: true }],
    ] as const) {
      const r = await post(path, body);
      assert.equal(r.status, 409, `${path} without the host flag (got ${r.status} ${JSON.stringify(r.body).slice(0, 160)})`);
      assert.equal(r.body.error, 'host_mutation_disabled');
    }
    assert.equal(runs.length, 0, 'the OS was never touched with the host flag off');
    ok('without SOLOMON_NATIVE_CONTROL_HOST_ENABLED every host mutation is 409 and nothing runs');

    // ── 2. recall-screen-text: imagePath outside the evidence dir -> 400 ──
    for (const imagePath of ['/etc/hosts', join(runtime, 'data', 'evidence-screenshots', '..', 'secret.png')]) {
      const r = await post('/recall-screen-text', { imagePath, confirmed: true });
      assert.equal(r.status, 400, `imagePath ${imagePath} (got ${r.status})`);
      assert.equal(r.body.error, 'image_outside_evidence_dir');
    }
    ok('recall-screen-text refuses an imagePath outside the evidence dir (incl. .. traversal) with 400');

    // ── 3. approvals ──
    process.env.SOLOMON_NATIVE_CONTROL_HOST_ENABLED = '1';
    const pressArgs = { label: 'Send', role: '' };
    const none = await post('/accessibility/press', { ...pressArgs, confirmed: true });
    assert.equal(none.status, 403, JSON.stringify(none.body));
    const wrong = broker!.mint('primary', { toolId: 'native.press', args: { op: 'press', args: { label: 'Send Later', role: '' } } });
    const mismatched = await post('/accessibility/press', { ...pressArgs, approvalId: wrong });
    assert.equal(mismatched.status, 403, 'an approval minted for different args is refused');
    assert.equal(pressRuns(), 0, 'no press without a matching approval');
    ok('no approval -> 403 and a mismatched approval -> 403, nothing pressed');

    const hash = routes.nativeHostArgsHash('press', pressArgs);
    assert.equal(hash, contracts.argsHashOf({ toolId: 'native.press', args: { op: 'press', args: pressArgs } }));
    const approvalId = broker!.mint('primary', { toolId: 'native.press', args: { op: 'press', args: pressArgs } });
    const good = await post('/accessibility/press', { ...pressArgs, approvalId });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.equal(pressRuns(), 1, 'exactly one press ran');
    assert.deepEqual(world().pressed, ['Send'], 'the exact "Send" was pressed, not "Send Later"');
    const replay = await post('/accessibility/press', { ...pressArgs, approvalId });
    assert.equal(replay.status, 403, 'a replayed approval is refused');
    assert.equal(pressRuns(), 1, 'still exactly one press');
    ok('a broker-minted approval runs exactly once; a replay -> 403');

    contracts.resetControlSurfaceForTests();
    fakes.registerFakeAuthority({ broker: false });
    const noBroker = await post('/accessibility/press', { ...pressArgs, approvalId: 'apr_x' });
    assert.equal(noBroker.status, 503, 'no broker -> fail closed 503');
    contracts.resetControlSurfaceForTests();
    const again = fakes.registerFakeAuthority().broker!;
    ok('no broker registered -> 503');

    // ── 4. secure-field refusal ──
    setWorld((w) => { w.elements = [{ role: 'AXSecureTextField', title: 'Password', focused: true }]; });
    const typeArgs = { text: 'hunter2' };
    const typeApproval = again.mint('primary', { toolId: 'native.type', args: { op: 'type', args: typeArgs } });
    const typed = await post('/accessibility/type', { ...typeArgs, approvalId: typeApproval });
    assert.equal(typed.status, 403, JSON.stringify(typed.body));
    assert.match(String(typed.body.data?.error ?? typed.body.error), /PROHIBITED|secure/i);
    assert.equal(world().typed, undefined, 'nothing was pasted into a secure field');
    assert.equal(world().clipboard, 'owner clipboard', 'the clipboard was never overwritten');
    ok('typing into a focused secure field is refused; nothing pasted, clipboard untouched');

    // ── 6. ledger outage: an approved press must NOT run unaudited ("an attempt row or nothing runs") ──
    setWorld((w) => { w.elements = [{ role: 'AXButton', title: 'Send Later' }, { role: 'AXButton', title: 'Send' }]; w.pressed = []; });
    const { getDb } = await import(join(root, 'server/src/storage/db.ts'));
    const pressesBeforeOutage = pressRuns();
    const outageApproval = again.mint('primary', { toolId: 'native.press', args: { op: 'press', args: pressArgs } });
    getDb().exec(`CREATE TRIGGER test_ledger_outage BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT, 'ledger unavailable (test)'); END`);
    let outage: { status: number; body: any };
    try { outage = await post('/accessibility/press', { ...pressArgs, approvalId: outageApproval }); }
    finally { getDb().exec('DROP TRIGGER IF EXISTS test_ledger_outage'); }
    assert.equal(outage.status, 503, `a ledger outage must refuse the mutation (got ${outage.status} ${JSON.stringify(outage.body).slice(0, 200)})`);
    assert.equal(outage.body.error, 'audit_unavailable');
    assert.equal(pressRuns(), pressesBeforeOutage, 'nothing was pressed while the ledger was down');
    assert.deepEqual(world().pressed, [], 'the world records no press');
    ok('a ledger outage refuses an approved host mutation with 503 audit_unavailable; nothing runs unaudited');

    // ── 5. ledger ──
    const { getLedgerForTenant, verifyTenantChain } = await import(join(root, 'server/src/storage/ledger.ts'));
    const rows = (getLedgerForTenant('primary') as any[]).map((r) => (typeof r.requestPayload === 'string' ? JSON.parse(r.requestPayload) : r.requestPayload))
      .filter((p) => p?.kind === 'native_control.host');
    assert.ok(rows.length >= 9, `a ledger row per host call (got ${rows.length})`);
    assert.ok(rows.some((p) => p.op === 'press' && p.approvalId === approvalId), 'the executed press is ledgered with its approval id');
    assert.ok(rows.some((p) => p.op === 'press' && p.approvalId === approvalId && p.phase === 'ATTEMPT'), 'the executed press has an ATTEMPT row written before it ran');
    assert.ok(rows.some((p) => p.op === 'press' && p.approvalId === approvalId && p.phase === 'OUTCOME'), 'the executed press has an OUTCOME row');
    assert.equal(verifyTenantChain('primary').valid, true);
    ok(`${rows.length} native-control ledger rows; verifyTenantChain valid`);
  } finally {
    foundation.setNativeControlRunnerForTests(null);
    await new Promise<void>((r) => server.close(() => r()));
  }
  console.log(`\nNATIVE-CONTROL HOST ROUTES: ${passed}/8 PASS`);
  if (passed !== 8) process.exit(1);
}
main().catch((error) => { console.error(error); process.exit(1); });
