import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

// Proves the agnostic win-condition engine is a LIVE, invokable capability via POST /api/pursue — it
// frames any goal (buildable · render · money-gated), attaches the render route for a 3D goal, records
// outcomes into the learning ledger, and rejects bad input. Closes the win-condition orphan.
async function main() {
  initMetaGovernanceTestRuntime('pursue-'); // isolate the learning ledger (getSqliteDir)
  await bootstrapMetaGovernanceStorage(); // the route binds the SESSION tenant ('primary'), which must exist
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { default: express } = await import(join(root, 'server/node_modules/express/index.js')) as any;
  const { pursueRouter } = await import(join(root, 'server/src/routes/pursue.ts'));
  // The real mount runs authSessionMiddleware first; since WP1 the router itself requires a ROOT/OPERATOR
  // session and binds the tenant from it (tests/pursue-auth proves the refusals). Here: a ROOT session.
  const rootSession = (_req: any, res: any, next: any) => { res.locals.authSession = { account: { id: 'acct-root', role: 'ROOT', defaultTenantId: 'primary' } }; next(); };
  const app = express(); app.use(express.json()); app.use('/api/pursue', rootSession, pursueRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/pursue';
  const post = async (p: string, b: any) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() as any }; };
  try {
    const build = await post('', { goal: 'build my CRM a booking page' });
    assert.equal(build.status, 200);
    assert.equal(build.body.data.winCondition.type, 'BUILDABLE');
    assert.equal(build.body.data.renderPlan, null, 'non-render goal → no fidelity route');
    assert.ok(Array.isArray(build.body.data.hops), 'decomposed into hops');

    const media = await post('', { goal: 'make a photoreal 3D character from a reference image' });
    assert.ok(media.body.data.renderPlan, 'a render goal returns a fidelity route');
    assert.equal(media.body.data.renderPlan.target, 'PARITY');

    const trade = await post('', { goal: 'make trades on my webull for profit' });
    assert.equal(trade.body.data.gate, 'MONEY_NEVER_AUTO', 'money touches → never auto');

    assert.equal((await post('', { goal: '' })).status, 400);
    assert.equal((await post('/outcome', { type: 'BUILDABLE', won: true })).status, 200);
    assert.equal((await post('/outcome', { type: 'BOGUS' })).status, 400);
    console.log('PASS /api/pursue frames goals (buildable/render/money-gated), records outcomes, rejects bad input');

    // The conductor front door: frame → gate → plan (no engine spawned in the route).
    assert.equal((await post('/conduct', { goal: 'build my CRM a booking page' })).body.data.phase, 'PLANNED', 'conduct plans + gates without running an engine');
    assert.equal((await post('/conduct', { goal: 'make trades on my webull for profit' })).body.data.phase, 'AWAITING_CONFIRM', 'money conduct halts at the gate');
    // execute:true REQUIRES operator context (session user + a conversation) — no fallback is ever guessed.
    assert.equal((await post('/conduct', { goal: 'build my CRM a booking page', execute: true })).status, 400, 'live execution requires tenant/user/conversation context');
    console.log('PASS /api/pursue/conduct routes the one-orchestra loop — plan-only by default, live execute gated on real context, money halts at the gate');

    console.log('\nALL PASS — the win-condition engine is a live, invokable capability (orphan wired to a route)');
  } finally { await new Promise<void>((r) => server.close(() => r())); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
