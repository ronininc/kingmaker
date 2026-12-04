#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — the per-run CREDIT LEDGER (+ preview origin-isolation) that
// the first appforge/leadengine extraction left behind, native in Solomon's spine. Each block mirrors a named
// Python test so the semantics are provably the ones the standalone apps shipped:
//   test_run_refund.py            → empty/failed run = 'error' + refund EXACTLY once (recovery can't double it)
//   test_runs_atomic_credit.py    → two concurrent debits on one credit: exactly one wins, balance never < 0
//   test_runs_credit.py           → idempotent create (same key = same run, no 2nd debit); different key charges
//   test_runner_pending_limit.py  → per-subscriber + global backlog caps; releasing frees capacity
//   test_runner_recovery.py       → restart: running → error + refund, queued → resubmitted
//   test_runner_rollback.py       → a GENUINELY failing commit still terminalizes the run as 'error' (+ refund)
//   test_build_eviction.py        → finished artifacts evicted oldest-first beyond the cap; rows kept, marked
//   test_throttle_eviction.py     → the rate limiter's key map is LRU-bounded; hot keys survive
//   test_preview_sandbox.py       → opaque-origin sandbox on the API origin; dedicated origin + scoped token
// Plus: ledgered forge build end to end (provenance record, artifact hash, hash-chained credit events);
// the Lead Engine ledgered run (same ledger, product 'leadengine'); and the ledger behind the REAL
// /api/apps/appforge/build route over HTTP in both SOLOMON_APPS_CREDIT_LEDGER states — including the
// atomic one-credit race between two accounts of one tenant, fought over real concurrent HTTP requests.
// Hermetic: ':memory:' / tmp-file SQLite, injected Stage-1 generator, no network, no model.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ledgerRuntimeRoot = mkdtempSync(join(tmpdir(), 'appforge-run-ledger-http-'));
process.env.SOLOMON_RUNTIME_ROOT = ledgerRuntimeRoot;
process.env.SOLOMON_DATA_DIR = join(ledgerRuntimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(ledgerRuntimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(ledgerRuntimeRoot, 'secure');
delete process.env.SOLOMON_APPS_CREDIT_LEDGER;

async function main(): Promise<void> {
  const L = await import('../../server/src/apps/appforge/run-ledger.js') as any;
  const { runLedgeredBuild } = await import('../../server/src/apps/appforge/forge-orchestrator.js') as any;
  const P = await import('../../server/src/apps/appforge/preview-sandbox.js') as any;
  const { RunLedger, PendingRunLimitError, InsufficientCreditError, SlidingWindowThrottle } = L;
  let checks = 0;
  const ok = (c: unknown, m: string): void => { assert.ok(c, m); checks++; };
  const throwsKind = (fn: () => unknown, kind: any, m: string): any => {
    try { fn(); } catch (e) { assert.ok(e instanceof kind, `${m} (got ${(e as Error)?.name})`); checks++; return e; }
    assert.fail(`${m}: did not throw`);
  };
  const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 1, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE' });
  let tick = Date.parse('2026-08-20T12:00:00Z');
  const clock = () => new Date((tick += 1000));
  const mem = (opts: Record<string, unknown> = {}) => new RunLedger({ dbPath: ':memory:', now: clock, ...opts });

  // ── test_run_refund: terminal failure → 'error' + exactly-once refund ────────────────────────────────
  {
    const ledger = mem();
    ledger.grantCredits('buyer', 1);
    const { run } = ledger.reserve({ subscriberId: 'buyer', prompt: 'a booking app' });
    ok(ledger.balance('buyer') === 0 && run.creditDebited, 'the one purchased credit is debited at reservation');
    ledger.markRunning(run.id);
    const failed = ledger.fail(run.id, 'No candidates found');
    ok(failed.status === 'error' && failed.creditRefunded && ledger.balance('buyer') === 1, 'an empty/failed run is error AND refunded');
    ok(!failed.artifactRef, 'no artifact is recorded for a failed run');
    ledger.fail(run.id, 'retry'); ledger.reconcile();
    ok(ledger.balance('buyer') === 1, 'a second terminalize / restart recovery never refunds twice');
    ok(ledger.events('buyer').filter((e: any) => e.kind === 'refund').length === 1, 'exactly one refund event in the ledger');
  }
  // Pipeline exception through the LEDGERED BUILD path → error + refund + rethrow.
  {
    const ledger = mem();
    ledger.grantCredits('buyer', 1);
    const boom = { name: 'agent', generate: async () => { throw new Error('unused'); } };
    const deploy = { name: 'coolify', deploy: async () => { throw new Error('transient storage failure'); } };
    let thrown = '';
    try { await runLedgeredBuild({ ledger, subscriberId: 'buyer', prompt: 'a CRM', plan: downGen, codegenAgent: boom, deploy }); }
    catch (e) { thrown = (e as Error).message; }
    const [run] = ledger.list('buyer');
    ok(thrown === 'transient storage failure' && run.status === 'error' && /failed/i.test(run.message), 'an exception after the debit terminalizes the run as error and propagates');
    ok(ledger.balance('buyer') === 1 && run.creditRefunded && ledger.provenance(run.id) === null, 'the exception-failed build refunded its credit and recorded NO provenance');
  }

  // ── test_runs_atomic_credit: two concurrent debits on one credit (two real connections, one file) ─────
  {
    const dir = mkdtempSync(join(tmpdir(), 'run-ledger-race-'));
    try {
      const file = join(dir, 'race.db');
      const a = new RunLedger({ dbPath: file, now: clock });
      const b = new RunLedger({ dbPath: file, now: clock });
      a.grantCredits('s1', 1);
      ok(a.balance('s1') === 1 && b.balance('s1') === 1, 'both connections observe the single credit (the race window)');
      const outcomes = [a, b].map((l) => { try { l.reserve({ subscriberId: 's1', prompt: 'x' }); return true; } catch (e) { if (e instanceof InsufficientCreditError) return false; throw e; } });
      ok(outcomes.filter(Boolean).length === 1 && outcomes.filter((x) => !x).length === 1, 'exactly one reservation is funded by one credit');
      ok(a.balance('s1') === 0 && b.list('s1').length === 1, 'balance is 0, never negative; the refused reservation left no run row');
      throwsKind(() => a.reserve({ subscriberId: 's1', prompt: 'x' }), InsufficientCreditError, 'a reservation at 0 credits is refused (402 purchase_required)');
      ok(a.balance('s1') === 0, 'a refused debit never drives the balance negative');
      a.grantCredits('admin1', 0, { admin: true });
      a.reserve({ subscriberId: 'admin1', prompt: 'x' }); a.reserve({ subscriberId: 'admin1', prompt: 'y' });
      ok(a.balance('admin1') === 0 && a.list('admin1').every((r: any) => !r.creditDebited), 'admin is unlimited: no credit consumed');
      a.close(); b.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // ── test_runs_credit: idempotent create ───────────────────────────────────────────────────────────────
  {
    const ledger = mem();
    ledger.grantCredits('buyer', 2);
    const r1 = ledger.reserve({ subscriberId: 'buyer', prompt: 'a menu app', idempotencyKey: 'idem-key-abc-123' });
    const r2 = ledger.reserve({ subscriberId: 'buyer', prompt: 'a menu app', idempotencyKey: 'idem-key-abc-123' });
    ok(r2.reused && r2.run.id === r1.run.id && ledger.balance('buyer') === 1 && ledger.list('buyer').length === 1, 'a same-key retry returns the ORIGINAL run: no 2nd debit, no duplicate row');
    const r3 = ledger.reserve({ subscriberId: 'buyer', prompt: 'a menu app', idempotencyKey: 'idem-key-different' });
    ok(!r3.reused && r3.run.id !== r1.run.id && ledger.balance('buyer') === 0 && ledger.list('buyer').length === 2, 'a DIFFERENT key is a distinct, charged action');
    const other = mem(); other.grantCredits('x', 1); other.grantCredits('y', 1);
    const kx = other.reserve({ subscriberId: 'x', prompt: 'p', idempotencyKey: 'shared' });
    const ky = other.reserve({ subscriberId: 'y', prompt: 'p', idempotencyKey: 'shared' });
    ok(kx.run.id !== ky.run.id && !ky.reused, 'idempotency keys are scoped per subscriber (no cross-tenant replay)');
    // Ledgered build with the same key: second call neither rebuilds nor recharges.
    const bl = mem(); bl.grantCredits('buyer', 3);
    const first = await runLedgeredBuild({ ledger: bl, subscriberId: 'buyer', prompt: 'a CRM with contacts', plan: downGen, idempotencyKey: 'k1' });
    const again = await runLedgeredBuild({ ledger: bl, subscriberId: 'buyer', prompt: 'a CRM with contacts', plan: downGen, idempotencyKey: 'k1' });
    ok(again.reused && again.result === null && again.run.id === first.run.id && bl.balance('buyer') === 2, 'a retried paid build returns the original run without rebuilding or recharging');
  }

  // ── test_runner_pending_limit ────────────────────────────────────────────────────────────────────────
  {
    const ledger = mem({ maxPendingPerSubscriber: 2, maxPendingTotal: 100 });
    ledger.grantCredits('sub-A', 10); ledger.grantCredits('sub-B', 10);
    ledger.reserve({ subscriberId: 'sub-A', prompt: '1' }); ledger.reserve({ subscriberId: 'sub-A', prompt: '2' });
    const e = throwsKind(() => ledger.reserve({ subscriberId: 'sub-A', prompt: '3' }), PendingRunLimitError, 'the 3rd in-flight run for one subscriber is rejected, not queued');
    ok(e.scope === 'subscriber' && ledger.balance('sub-A') === 8 && ledger.list('sub-A').length === 2, 'the rejected submission kept NO credit and left NO orphan row (429 too_many_pending_runs)');
    ledger.reserve({ subscriberId: 'sub-B', prompt: '4' });
    ok(ledger.list('sub-B').length === 1, "another subscriber is unaffected by one subscriber's saturation");
    const g = mem({ maxPendingPerSubscriber: 100, maxPendingTotal: 2 });
    ['a', 'b', 'c'].forEach((s) => g.grantCredits(s, 1));
    g.reserve({ subscriberId: 'a', prompt: '1' }); g.reserve({ subscriberId: 'b', prompt: '2' });
    ok(throwsKind(() => g.reserve({ subscriberId: 'c', prompt: '3' }), PendingRunLimitError, 'the global backlog is capped').scope === 'global' && g.balance('c') === 1, 'global rejection charges nothing');
    const one = mem({ maxPendingPerSubscriber: 1 });
    one.grantCredits('sub-A', 5);
    const { run } = one.reserve({ subscriberId: 'sub-A', prompt: '1' });
    throwsKind(() => one.reserve({ subscriberId: 'sub-A', prompt: '2' }), PendingRunLimitError, 'at cap');
    one.markRunning(run.id); one.commit(run.id, { appName: 'A', provenance: { planSource: 'heuristic', planProviderLane: 'x', codegenEngine: 'builtin', baas: '', fileCount: 0, artifactSha256: '', artifactBytes: 0, publicUrl: null, steps: [] } });
    ok(one.reserve({ subscriberId: 'sub-A', prompt: '2' }).run.status === 'queued', 'a finished run releases its slot, so the next submission is accepted');
    const durable = mem({ maxPendingPerSubscriber: 1 });
    durable.grantCredits('s', 2); durable.reserve({ subscriberId: 's', prompt: 'x' });
    ok(durable.pendingCounts('s').subscriber === 1, 'the pending backlog is counted from DURABLE rows (a restart cannot reset it)');
  }

  // ── test_runner_recovery ─────────────────────────────────────────────────────────────────────────────
  {
    const ledger = mem({ maxPendingPerSubscriber: 10 });
    ledger.grantCredits('s', 3);
    const q = ledger.reserve({ subscriberId: 's', prompt: 'queued' }).run;
    const r = ledger.reserve({ subscriberId: 's', prompt: 'running' }).run;
    ledger.markRunning(r.id);
    const rec = ledger.reconcile();
    ok(rec.interrupted.length === 1 && rec.interrupted[0] === r.id && ledger.get(r.id).status === 'error' && /restart/.test(ledger.get(r.id).message), "an interrupted 'running' run is terminalized");
    ok(ledger.balance('s') === 2 && ledger.get(r.id).creditRefunded, 'and its credit refunded');
    ok(rec.resubmit.length === 1 && rec.resubmit[0].runId === q.id && rec.resubmit[0].subscriberId === 's', "a never-started 'queued' run is handed back for resubmission (run id + subscriber)");
    ledger.reconcile();
    ok(ledger.balance('s') === 2, 'reconcile is idempotent (no second refund)');
  }

  // ── test_runner_rollback: a GENUINELY failing commit still reaches 'error' ────────────────────────────
  {
    const ledger = mem();
    ledger.grantCredits('s1', 1);
    const { run } = ledger.reserve({ subscriberId: 's1', prompt: 'landscaping' });
    ledger.markRunning(run.id);
    // A real SQLite constraint failure inside the commit transaction: a provenance row already exists for
    // this run id, so the INSERT raises and the whole commit (status flip included) rolls back.
    ledger.__db.prepare('INSERT INTO provenance (run_id, record_json, record_sha256) VALUES (?,?,?)').run(run.id, '{}', 'x');
    let commitError = '';
    try { ledger.commit(run.id, { appName: 'A', provenance: { planSource: 'heuristic', planProviderLane: 'x', codegenEngine: 'builtin', baas: '', fileCount: 1, artifactSha256: 'a', artifactBytes: 1, publicUrl: null, steps: [] } }); }
    catch (e) { commitError = (e as Error).message; }
    ok(/UNIQUE|constraint/i.test(commitError) && ledger.get(run.id).status === 'running', 'the failed commit rolled back atomically (no half-done row)');
    ledger.fail(run.id, commitError);
    ok(ledger.get(run.id).status === 'error' && /failed/i.test(ledger.get(run.id).message) && ledger.balance('s1') === 1, "after the failed commit the run is still marked 'error' and refunded");
    const sane = mem(); sane.grantCredits('s', 1);
    const out = await runLedgeredBuild({ ledger: sane, subscriberId: 's', prompt: 'a booking app', plan: downGen });
    ok(out.run.status === 'done' && sane.balance('s') === 0 && !out.run.creditRefunded, 'guardrail: the happy path reaches done and keeps the charge');
  }

  // ── Provenance + audit chain on a real ledgered build ────────────────────────────────────────────────
  {
    const store = new Map<string, Uint8Array>();
    const artifacts = { put: (id: string, zip: Uint8Array) => { store.set(`mem:${id}`, zip); return `mem:${id}`; }, delete: (ref: string) => { store.delete(ref); } };
    const ledger = mem({ evictArtifact: (r: any) => r.artifactRef && artifacts.delete(r.artifactRef) });
    ledger.grantCredits('buyer', 2);
    const out = await runLedgeredBuild({ ledger, subscriberId: 'buyer', prompt: 'a CRM with contacts and deals', plan: downGen, artifacts });
    const prov = out.provenance;
    ok(prov && prov.runId === out.run.id && prov.subscriberId === 'buyer' && prov.product === 'appforge', 'every committed run carries a provenance record bound to its run + subscriber');
    ok(prov.promptSha256 === createHash('sha256').update('a CRM with contacts and deals').digest('hex'), 'provenance binds the prompt by hash (not the raw prompt)');
    ok(prov.planSource === 'heuristic' && prov.planProviderLane === 'LOCAL_PROVIDER_UNAVAILABLE' && prov.codegenEngine === 'builtin' && prov.baas === '', 'provenance states what ACTUALLY produced the build (lane, engine, backend)');
    ok(prov.artifactSha256 === createHash('sha256').update(out.result.zip).digest('hex') && prov.artifactBytes === out.result.zip.length && prov.fileCount === out.result.files.length, 'provenance pins the exact artifact bytes');
    ok(store.has(out.run.artifactRef) && ledger.verifyProvenance(out.run.id), 'the artifact is stored and the provenance record verifies');
    ledger.__db.prepare("UPDATE provenance SET record_json = replace(record_json, 'builtin', 'openhands') WHERE run_id=?").run(out.run.id);
    ok(!ledger.verifyProvenance(out.run.id), 'a tampered provenance record is detected');
    ok(ledger.verifyEventChain() === null && ledger.events('buyer').map((e: any) => e.kind).join(',') === 'grant,debit,commit', 'credit movements are an intact hash chain (grant → debit → commit)');
    ledger.__db.prepare("UPDATE ledger_events SET delta = 5 WHERE kind='debit'").run();
    ok(ledger.verifyEventChain() !== null, 'a rewritten credit event breaks the chain');
  }

  // ── test_build_eviction: oldest-first beyond the cap, rows kept ──────────────────────────────────────
  {
    const evictedRefs: string[] = [];
    const ledger = mem({ maxFinishedPerSubscriber: 1000, maxFinishedTotal: 1000, maxPendingPerSubscriber: 10, evictArtifact: (r: any) => evictedRefs.push(r.artifactRef) });
    ledger.grantCredits('sub-flood', 3);
    const ids: string[] = [];
    for (const name of ['old', 'mid', 'new']) {
      const out = await runLedgeredBuild({ ledger, subscriberId: 'sub-flood', prompt: `a ${name} app`, plan: downGen, artifacts: { put: (id: string) => `disk:${id}`, delete: () => {} } });
      ids.push(out.run.id);
    }
    const tight = new RunLedger({ dbPath: ':memory:' });
    ok(tight.caps.finishedPerSubscriber === 20 && tight.caps.pendingPerSubscriber === 3, 'defaults mirror the Python (20 retained / 3 pending per subscriber)');
    (ledger as any).caps.finishedPerSubscriber = 2;
    const evicted = ledger.evictFinished();
    const [old, mid, nu] = ids.map((id) => ledger.get(id));
    ok(evicted.length === 1 && evicted[0] === ids[0] && evictedRefs[0] === `disk:${ids[0]}`, 'only the OLDEST finished build is evicted, and its artifact deleted via the seam');
    ok(old.evicted && old.stage === 'evicted' && old.artifactRef === null && old.status === 'done', 'the evicted row is KEPT (history honest), paths nulled, marked evicted');
    ok(!mid.evicted && !nu.evicted && mid.artifactRef && nu.artifactRef, 'the two newest builds are retained with their artifacts');
    ok(ledger.evictFinished().length === 0, 'the sweep is idempotent');
  }

  // ── test_throttle_eviction ───────────────────────────────────────────────────────────────────────────
  {
    const t = new SlidingWindowThrottle(50);
    let all = true;
    for (let i = 0; i < 200; i++) all = t.allow(`ip-${i}`, 5, 60) && all;
    ok(all && t.size <= 50, `the limiter map is LRU-bounded (${t.size} ≤ 50; pre-fix 200)`);
    const lru = new SlidingWindowThrottle(3);
    for (const k of ['a', 'b', 'c']) lru.allow(k, 5, 60);
    lru.allow('a', 5, 60); lru.allow('d', 5, 60);
    ok(!lru.has('b') && lru.has('a') && lru.has('d'), 'the least-recently-used bucket is evicted; hot keys survive');
    let now = 0;
    const w = new SlidingWindowThrottle(10, () => now);
    const burst = [1, 2, 3, 4].map(() => w.allow('k', 3, 60));
    now = 61;
    ok(burst.join() === 'true,true,true,false' && w.allow('k', 3, 60), 'sliding window: blocks past the limit, reopens after the window');
  }

  // ── test_preview_sandbox: origin isolation for the untrusted generated preview ───────────────────────
  {
    const api = P.previewSecurityHeaders({ requestHost: 'api.example.com', previewBaseUrl: '' });
    ok(api['Content-Security-Policy'].includes('sandbox') && !api['Content-Security-Policy'].includes('allow-same-origin') && api['Content-Security-Policy'].includes('allow-scripts') && api['X-Content-Type-Options'] === 'nosniff', 'API origin: opaque-origin sandbox (allow-scripts, NEVER allow-same-origin) + nosniff');
    ok(!Object.keys(api).some((k) => k.toLowerCase() === 'set-cookie'), 'no cookie is (re)issued on the preview');
    const dedicated = P.previewSecurityHeaders({ requestHost: 'preview.example.com', previewBaseUrl: 'https://preview.example.com' });
    ok(!dedicated['Content-Security-Policy'].includes('sandbox') && dedicated['Content-Security-Policy'].includes("frame-ancestors 'none'"), 'dedicated preview origin: no opaque sandbox (storage works) but still anti-clickjack');
    const wrongHost = P.previewSecurityHeaders({ requestHost: 'api.example.com', previewBaseUrl: 'https://preview.example.com' });
    ok(wrongHost['Content-Security-Policy'].includes('sandbox'), 'defence in depth: the API origin stays opaque even when a preview origin is configured');
    const secret = 'server-secret-0123456789abcdef';
    const tok = P.issuePreviewToken('build-1', 'sub-1', secret, { nowMs: 1_000_000 });
    ok(P.verifyPreviewToken(tok, 'build-1', secret, { nowMs: 1_060_000 }) === 'sub-1', 'a fresh build-scoped token authorizes its owner');
    ok(P.verifyPreviewToken(tok, 'build-2', secret, { nowMs: 1_060_000 }) === null, 'a token minted for one build does not open another');
    ok(P.verifyPreviewToken(tok, 'build-1', secret, { nowMs: 1_000_000 + 121_000 }) === null, 'the token expires after its short TTL');
    ok(P.verifyPreviewToken(tok, 'build-1', 'another-secret-0123456789') === null, 'a token signed with another secret is rejected');
    const [body, sig] = tok.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), bid: 'build-2' })).toString('base64url');
    ok(P.verifyPreviewToken(`${forged}.${sig}`, 'build-2', secret, { nowMs: 1_060_000 }) === null, 'a re-scoped (tampered) claim fails the signature');
    ok(P.verifyPreviewToken(null, 'build-1', secret) === null, 'no token → no preview (401 path)');
    assert.throws(() => P.issuePreviewToken('b', 's', 'short')); checks++;
  }

  // ── lookup / ensureAdmin / onReserved (the route-facing additions) ──────────────────────────────────
  {
    const ledger = mem();
    ledger.grantCredits('t', 2);
    const r = ledger.reserve({ subscriberId: 't', prompt: 'p', idempotencyKey: 'key-lookup-1' });
    ok(ledger.lookup('t', 'key-lookup-1')?.id === r.run.id && ledger.lookup('other', 'key-lookup-1') === null && ledger.lookup('t', null) === null, 'lookup finds a run by (subscriber, key) only — keys never cross subscribers');
    ok(ledger.lookup('t', 'key-lookup-1', 'p')?.id === r.run.id, 'lookup with the SAME request returns the run');
    let lookupReuse = '';
    try { ledger.lookup('t', 'key-lookup-1', 'a different prompt'); } catch (e) { lookupReuse = (e as { code?: string }).code ?? ''; }
    ok(lookupReuse === 'IDEMPOTENCY_KEY_REUSED', 'lookup with a DIFFERENT request under the same key throws IDEMPOTENCY_KEY_REUSED (never hands back another request\'s run)');
    const balanceBefore = ledger.balance('t');
    let reserveReuse: any = null;
    try { ledger.reserve({ subscriberId: 't', prompt: 'a different prompt', idempotencyKey: 'key-lookup-1' }); } catch (e) { reserveReuse = e; }
    ok(reserveReuse?.code === 'IDEMPOTENCY_KEY_REUSED' && reserveReuse.runId === r.run.id && ledger.balance('t') === balanceBefore && ledger.list('t').length === 1, 'reserve with a reused key and a different request is refused inside the transaction: no debit, no run row');
    ledger.ensureAdmin('op'); ledger.ensureAdmin('op');
    ledger.reserve({ subscriberId: 'op', prompt: 'x' });
    ok(ledger.balance('op') === 0 && ledger.events('op').map((e: any) => e.kind).join(',') === 'reserve_admin', 'ensureAdmin is idempotent and makes the subscriber unmetered (recorded as reserve_admin)');
    const seen: string[] = [];
    const out = await runLedgeredBuild({ ledger, subscriberId: 't', prompt: 'a notes app', plan: downGen, onReserved: (run: any) => seen.push(run.id) });
    ok(seen.length === 1 && seen[0] === out.run.id, 'onReserved reports the run id right after the debit, before the build runs');
  }

  // ── Lead Engine ledgered run (same ledger shape, product 'leadengine') ────────────────────────────────
  {
    const { runLedgeredLeadRun } = await import('../../server/src/apps/leadengine/ledgered-run.js') as any;
    const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js') as any;
    const ledger = new RunLedger({ dbPath: ':memory:', now: clock, product: 'leadengine' });
    ledger.grantCredits('tenant:x', 3);
    const lead = new LeadRecord({ businessName: 'Acme Plumbing', moneyScore: 71, tier: 'A' });
    const produced = async () => ({ leads: [lead], coverageNotes: ['n1'], industry: 'home-services', xlsxPath: null, csvPath: null, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '' });
    const pipeline = { yourBusiness: 'plumber', target: 'homeowners', area: 'Phoenix' };
    const stored = new Map<string, Uint8Array>();
    const artifacts = { put: (id: string, b: Uint8Array) => { stored.set(`csv:${id}`, b); return `csv:${id}`; }, delete: (ref: string) => { stored.delete(ref); } };
    const done = await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: produced, artifacts, idempotencyKey: 'lead-key-1', distressListSha256: 'd'.repeat(64) });
    ok(done.run.status === 'done' && ledger.balance('tenant:x') === 2 && done.provenance.product === 'leadengine' && done.provenance.artifactSha256 === createHash('sha256').update(done.csv).digest('hex') && stored.has(done.run.artifactRef), 'a produced lead set is debited, committed with provenance pinning the CSV, and stored');
    ok(done.provenance.detail.distressListSha256 === 'd'.repeat(64) && done.provenance.detail.leadCount === 1 && ledger.verifyProvenance(done.run.id), 'lead-run provenance binds the distress list hash and the lead count (tamper-evident)');
    const again = await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: async () => { throw new Error('must not re-run'); }, idempotencyKey: 'lead-key-1', distressListSha256: 'd'.repeat(64) });
    ok(again.reused && again.run.id === done.run.id && ledger.balance('tenant:x') === 2, 'a same-key retry (the same request) returns the original run without re-running or re-charging');
    let leadReuse = '';
    try { await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline: { ...pipeline, area: 'Mesa' }, runPipelineImpl: async () => { throw new Error('must not run'); }, idempotencyKey: 'lead-key-1', distressListSha256: 'd'.repeat(64) }); } catch (e) { leadReuse = (e as { code?: string }).code ?? ''; }
    let listReuse = '';
    try { await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: async () => { throw new Error('must not run'); }, idempotencyKey: 'lead-key-1', distressListSha256: 'e'.repeat(64) }); } catch (e) { listReuse = (e as { code?: string }).code ?? ''; }
    ok(leadReuse === 'IDEMPOTENCY_KEY_REUSED' && listReuse === 'IDEMPOTENCY_KEY_REUSED' && ledger.balance('tenant:x') === 2, 'the same key with a different area, or a different distress list, is refused IDEMPOTENCY_KEY_REUSED (nothing run or charged)');
    const blocked = await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: async () => ({ ...(await produced()), leads: [], blocked: true, blockReason: 'FCRA hard block' }) });
    const emptyRun = await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: async () => ({ ...(await produced()), leads: [], acquisitionFailed: true, acquisitionFailureReason: 'no candidates' }) });
    ok(blocked.refunded && blocked.run.status === 'error' && emptyRun.refunded && emptyRun.provenance === null && ledger.balance('tenant:x') === 2, 'an FCRA block and an empty acquisition are errors with the credit refunded (no deliverable, no provenance)');
    let thrown = '';
    try { await runLedgeredLeadRun({ ledger, subscriberId: 'tenant:x', pipeline, runPipelineImpl: async () => { throw new Error('overpass down'); } }); } catch (e) { thrown = (e as Error).message; }
    ok(thrown === 'overpass down' && ledger.balance('tenant:x') === 2 && ledger.events('tenant:x').filter((e: any) => e.kind === 'refund').length === 3 && ledger.verifyEventChain() === null, 'a thrown pipeline is refunded exactly once and rethrown; three refunds, intact chain');
  }

  // ── The ledger behind the REAL route, over HTTP, in both flag states ──────────────────────────────────
  {
    const requireFromServer = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
    const express = requireFromServer('express');
    const apps = await import('../../server/src/routes/apps.js') as any;
    const sessions: Record<string, unknown> = {
      a1: { account: { id: 'acct-1', role: 'OPERATOR', defaultTenantId: 'tenant-r' } },
      a2: { account: { id: 'acct-2', role: 'OPERATOR', defaultTenantId: 'tenant-r' } },
    };
    const httpApp = express();
    httpApp.use('/api/apps', (req: any, _res: any, next: any) => { const s = sessions[String(req.headers['x-test-session'] ?? '')]; if (s) req.solomonAuthSession = s; next(); }, express.json(), apps.appsRouter);
    const server = httpApp.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/apps/appforge/build`;
    const build = async (session: string, prompt: string) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session': session }, body: JSON.stringify({ prompt }) }); return { status: r.status, json: await r.json() as any }; };
    apps.__setAppsRouteSeamsForTests({ buildPlan: downGen });
    try {
      const off = await build('a1', 'a menu app');
      const dbFile = join(ledgerRuntimeRoot, 'data', 'sqlite', 'apps', 'appforge-run-ledger.db');
      ok(off.status === 200 && off.json.credits.ledgerEnabled === false && !existsSync(dbFile), 'HTTP, flag OFF: the build is served, credits are declared not charged, and no ledger file exists');
      process.env.SOLOMON_APPS_CREDIT_LEDGER = '1';
      const routeLedger = apps.appsCreditLedger('appforge');
      routeLedger.grantCredits('tenant:tenant-r', 1);
      // Two accounts of ONE tenant (different in-flight principals) race for the tenant's single credit.
      const [x, y] = await Promise.all([build('a1', 'a CRM'), build('a2', 'a CRM')]);
      const statuses = [x.status, y.status].sort();
      ok(JSON.stringify(statuses) === JSON.stringify([200, 402]) && routeLedger.balance('tenant:tenant-r') === 0, `HTTP, flag ON: two concurrent requests on one credit → exactly one build (200) and one 402; balance 0, never negative (${statuses.join('/')})`);
      const winner = x.status === 200 ? x : y;
      const runs = routeLedger.list('tenant:tenant-r');
      ok(runs.length === 1 && runs[0].id === winner.json.runId && runs[0].status === 'done' && routeLedger.verifyProvenance(winner.json.runId) && existsSync(dbFile), 'HTTP, flag ON: exactly one durable run row (done, provenance verifies) and the refused request left no orphan row');
    } finally {
      delete process.env.SOLOMON_APPS_CREDIT_LEDGER;
      apps.__setAppsRouteSeamsForTests(null);
      apps.__appsCreditLedgerForTests.reset();
      server.close();
    }
  }

  console.log(`APPFORGE RUN LEDGER PASS · ${checks} checks · atomic debit, exactly-once refund, idempotent reserve, durable pending caps, restart recovery, rollback-safe commit, oldest-first eviction, provenance + hash-chained credit events, LRU throttle, preview origin isolation, lookup/admin/onReserved, Lead Engine ledgered run, and the route's ledger over HTTP in both flag states (incl. a concurrent one-credit race)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
