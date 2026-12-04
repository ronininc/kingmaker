#!/usr/bin/env tsx
// Hermes WRAP (SOLOMON_HERMES_ADOPTION_PLAN.md §4) — governed parallel subagent orchestration + governed plugin
// surface, native in Solomon's spine. Hermetic: injected executors / authorizers, temp plugin dirs, no network,
// no model. Proves the governance is the product:
//   fail-closed without an authorizer · non-overridable floor (money/creds never auto; READ_ONLY; per-action
//   confirmation with separation of duties) · 1 heavy / N light on an 8GB box (heavy clamped to 1, runaway
//   executors keep their slot) · budget reservation · timeout · cancellation · honest partial status ·
//   hash-chained audit · plugins gated by manifest + permission allowlist + pinned hash + static screen +
//   capability grant, contained at execution, re-verified at every invoke.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const O = await import('../../server/src/runtime/governed-subagent-orchestrator.js') as any;
  const PL = await import('../../server/src/runtime/governed-plugin-surface.js') as any;
  const { nodePermissionModelSupported } = await import('../../server/src/runtime/node-pack-containment.js');
  // The honest level for THIS runtime: fs-scoped where Node's --permission model exists, else process isolation only.
  const expectedContainment = nodePermissionModelSupported(process.execPath) ? 'CHILD_PROCESS_FS_SCOPED' : 'CHILD_PROCESS_ISOLATED';
  const { runGovernedSubagents, verifyAuditChain, governanceFloor } = O;
  let checks = 0;
  const ok = (c: unknown, m: string): void => { assert.ok(c, m); checks++; };
  const owner = { tenantId: 't1', userId: 'owner', authority: 'EXECUTE_AUTONOMOUS' };
  const allowAll = () => ({ allowed: true, reason: 'test policy: allowed' });
  const echo = async (task: any) => ({ output: { echoed: task.input }, usageUnits: 1 });

  // ── 1. Fail-closed default ──────────────────────────────────────────────────────────────────────────
  {
    const r = await runGovernedSubagents([{ id: 'a', capability: 'echo', weight: 'light', input: 1 }], { principal: owner, executors: { echo } });
    ok(r.status === 'failed' && r.results[0].status === 'denied' && /no authorizer/.test(r.results[0].reason), 'no authorizer → every sub-task DENIED (fail-closed)');
    await assert.rejects(() => runGovernedSubagents([], { principal: { tenantId: '', userId: 'x', authority: 'EXECUTE_AUTONOMOUS' }, executors: {} }), /principal/); checks++;
    await assert.rejects(() => runGovernedSubagents([{ id: 'a', capability: 'echo', weight: 'light', input: 1 }, { id: 'a', capability: 'echo', weight: 'light', input: 2 }], { principal: owner, executors: { echo }, authorize: allowAll }), /unique/); checks++;
    await assert.rejects(() => runGovernedSubagents([{ id: 'a', capability: 'echo', input: 1 }], { principal: owner, executors: { echo }, authorize: allowAll }), /heavy\/light/); checks++;
  }

  // ── 2. 8GB concurrency: 1 heavy / N light ───────────────────────────────────────────────────────────
  {
    let heavyNow = 0, heavyPeak = 0, lightNow = 0, lightPeak = 0;
    const heavy = async () => { heavyNow++; heavyPeak = Math.max(heavyPeak, heavyNow); await sleep(25); heavyNow--; return { output: 'h' }; };
    const light = async () => { lightNow++; lightPeak = Math.max(lightPeak, lightNow); await sleep(10); lightNow--; return { output: 'l' }; };
    const tasks = [
      ...[1, 2, 3].map((i) => ({ id: `h${i}`, capability: 'render', weight: 'heavy', input: i })),
      ...[1, 2, 3, 4, 5, 6].map((i) => ({ id: `l${i}`, capability: 'summarize', weight: 'light', input: i })),
    ];
    const r = await runGovernedSubagents(tasks, { principal: owner, executors: { render: heavy, summarize: light }, authorize: allowAll, lightConcurrency: 2, heavyConcurrency: 4 });
    ok(r.status === 'complete' && r.counts.succeeded === 9, 'all nine sub-tasks completed');
    ok(heavyPeak === 1 && r.peak.heavy === 1, `at most ONE heavy sub-task ran at a time even though 4 were requested (peak ${heavyPeak})`);
    ok(lightPeak <= 2 && lightPeak === 2 && r.peak.light === 2, `light lane capped at N=2 and actually parallel (peak ${lightPeak})`);
    ok(heavyNow + lightNow === 0 && r.audit[0].detail.lanes.heavy === 1 && r.audit[0].detail.lanes.heavyRequested === 4, 'the clamp is recorded in the audit (requested 4, granted 1)');
    ok(r.results.map((x: any) => x.id).join(',') === tasks.map((t) => t.id).join(','), 'results keep input order');
    // heavy lane delegated to the spine's heavy-slot manager seam
    let acquired = 0, released = 0;
    const r2 = await runGovernedSubagents([{ id: 'h', capability: 'render', weight: 'heavy', input: 0 }, { id: 'l', capability: 'summarize', weight: 'light', input: 0 }], {
      principal: owner, executors: { render: heavy, summarize: light }, authorize: allowAll,
      acquireHeavy: async () => { acquired++; return () => { released++; }; },
    });
    ok(r2.status === 'complete' && acquired === 1 && released === 1, 'heavy sub-tasks acquire + release the injected heavy-slot seam exactly once (light ones never)');
    const r3 = await runGovernedSubagents([{ id: 'h', capability: 'render', weight: 'heavy', input: 0 }], { principal: owner, executors: { render: heavy }, authorize: allowAll, acquireHeavy: async () => { throw new Error('CAPACITY_HOLD: not enough RAM'); } });
    ok(r3.results[0].status === 'failed' && /CAPACITY_HOLD/.test(r3.results[0].reason), 'a heavy slot the manager refuses is reported, never run anyway');
  }

  // ── 3. Governance floor (not overridable) + authorizer ──────────────────────────────────────────────
  {
    const ro = { ...owner, userId: 'viewer', authority: 'READ_ONLY' };
    const tasks = [
      { id: 'pay', capability: 'echo', weight: 'light', input: 0, sideEffect: 'money' },
      { id: 'creds', capability: 'echo', weight: 'light', input: 0, sideEffect: 'credentials' },
      { id: 'send-unconfirmed', capability: 'echo', weight: 'light', input: 0, sideEffect: 'outward' },
      { id: 'send-self-confirmed', capability: 'echo', weight: 'light', input: 0, sideEffect: 'outward', confirmation: { confirmedBy: 'owner', at: 'now' } },
      { id: 'send-confirmed', capability: 'echo', weight: 'light', input: 0, sideEffect: 'outward', confirmation: { confirmedBy: 'approver', at: 'now' } },
      { id: 'read', capability: 'echo', weight: 'light', input: 0 },
      { id: 'policy-denied', capability: 'shell', weight: 'light', input: 0 },
      { id: 'authorizer-throws', capability: 'boom', weight: 'light', input: 0 },
      { id: 'unregistered', capability: 'nope', weight: 'light', input: 0 },
    ];
    const authorize = (t: any) => {
      if (t.capability === 'boom') throw new Error('policy engine offline');
      return t.capability === 'shell' ? { allowed: false, reason: 'POLICY: shell is not permitted for this tenant' } : { allowed: true, reason: 'ok' };
    };
    const r = await runGovernedSubagents(tasks, { principal: owner, executors: { echo, shell: echo, boom: echo }, authorize });
    const st = Object.fromEntries(r.results.map((x: any) => [x.id, x]));
    ok(st.pay.status === 'denied' && /HARD_FLOOR/.test(st.pay.reason) && st.creds.status === 'denied', 'money + credential sub-tasks are denied even with an allow-all authorizer');
    ok(st['send-unconfirmed'].status === 'denied' && /CONFIRMATION_REQUIRED/.test(st['send-unconfirmed'].reason), 'an outward action needs an explicit per-action confirmation');
    ok(st['send-self-confirmed'].status === 'denied' && /SEPARATION_OF_DUTIES/.test(st['send-self-confirmed'].reason), 'the requester cannot confirm their own outward action');
    ok(st['send-confirmed'].status === 'succeeded' && st.read.status === 'succeeded', 'a distinct-approver confirmation and a read-only task run');
    ok(st['policy-denied'].status === 'denied' && /POLICY/.test(st['policy-denied'].reason), 'the authorizer can deny per sub-task');
    ok(st['authorizer-throws'].status === 'denied' && /FAIL_CLOSED: authorizer error/.test(st['authorizer-throws'].reason), 'an authorizer that throws denies (fail-closed)');
    ok(st.unregistered.status === 'no_executor' && /nothing was run/.test(st.unregistered.reason), 'an unregistered capability is reported, never improvised');
    ok(r.status === 'partial' && /NOT done: pay \(denied\)/.test(r.honestSummary), `honest partial status: ${r.honestSummary}`);
    ok(governanceFloor({ id: 'x', capability: 'c', weight: 'light', input: 0, sideEffect: 'outward', confirmation: { confirmedBy: 'approver', at: 'now' } }, ro) !== null, 'a READ_ONLY principal cannot run side effects even when confirmed');
    const roRun = await runGovernedSubagents([{ id: 'r', capability: 'echo', weight: 'light', input: 0 }], { principal: ro, executors: { echo }, authorize: allowAll });
    ok(roRun.status === 'complete', 'a READ_ONLY principal can still run side-effect-free sub-tasks');
  }

  // ── 4. Budget ────────────────────────────────────────────────────────────────────────────────────────
  {
    const tasks = [1, 2, 3, 4, 5].map((i) => ({ id: `b${i}`, capability: 'echo', weight: 'light', input: i, estimatedUnits: 1 }));
    const r = await runGovernedSubagents(tasks, { principal: owner, executors: { echo }, authorize: allowAll, budgetUnits: 3, lightConcurrency: 1 });
    ok(r.counts.succeeded === 3 && r.counts.skipped_budget === 2 && r.budget.spentUnits === 3, 'a 3-unit budget funds exactly three sub-tasks; the rest are skipped, never half-run');
    ok(r.status === 'partial' && /b4 \(skipped_budget\), b5 \(skipped_budget\)/.test(r.honestSummary), 'the unfunded sub-tasks are named in the honest summary');
  }

  // ── 5. Failures, timeouts, runaway executors ────────────────────────────────────────────────────────
  {
    const fail = async () => { throw new Error('upstream 500'); };
    const polite = (task: any, ctx: any) => new Promise((resolve, reject) => { const t = setTimeout(() => resolve({ output: 'late' }), 5000); ctx.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }); });
    let runawaySettled = 0;
    const runaway = () => new Promise((resolve) => setTimeout(() => { runawaySettled = Date.now(); resolve({ output: 'ignored abort' }); }, 250));
    let nextHeavyStarted = 0;
    const nextHeavy = async () => { nextHeavyStarted = Date.now(); return { output: 'ok' }; };
    const r = await runGovernedSubagents([
      { id: 'ok', capability: 'echo', weight: 'light', input: 1 },
      { id: 'fails', capability: 'fail', weight: 'light', input: 1 },
      { id: 'slow', capability: 'polite', weight: 'light', input: 1, timeoutMs: 30 },
      { id: 'runaway', capability: 'runaway', weight: 'heavy', input: 1, timeoutMs: 30, estimatedUnits: 4 },
      { id: 'after', capability: 'nextHeavy', weight: 'heavy', input: 1 },
    ], { principal: owner, executors: { echo, fail, polite, runaway, nextHeavy }, authorize: allowAll, abandonGraceMs: 40 });
    const st = Object.fromEntries(r.results.map((x: any) => [x.id, x]));
    ok(st.fails.status === 'failed' && /upstream 500/.test(st.fails.reason), 'an executor failure is reported with its cause');
    ok(st.slow.status === 'timed_out' && !st.slow.abandoned, 'a slow executor that honours abort is timed out cleanly');
    ok(st.runaway.status === 'timed_out' && st.runaway.abandoned === true && st.runaway.usageUnits === 4, 'an executor that IGNORES abort is reported abandoned and charged its estimate');
    ok(runawaySettled > 0 && nextHeavyStarted >= runawaySettled, 'the abandoned heavy executor KEPT the heavy slot until it actually settled (8GB cap never over-subscribed)');
    ok(st.after.status === 'succeeded' && st.ok.status === 'succeeded' && r.status === 'partial', 'the rest still completes; overall status is partial, not complete');
  }

  // ── 6. Cancellation ─────────────────────────────────────────────────────────────────────────────────
  {
    const ac = new AbortController();
    const started: string[] = [];
    const work = (task: any, ctx: any) => new Promise((resolve, reject) => {
      started.push(task.id);
      const t = setTimeout(() => resolve({ output: task.id }), 200);
      ctx.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted by operator')); });
    });
    setTimeout(() => ac.abort(), 30);
    const r = await runGovernedSubagents([1, 2, 3, 4].map((i) => ({ id: `c${i}`, capability: 'work', weight: 'light', input: i })), { principal: owner, executors: { work }, authorize: allowAll, lightConcurrency: 2, signal: ac.signal });
    ok(r.status === 'cancelled' && r.counts.succeeded === 0, 'an external abort cancels the fan-out');
    ok(started.length === 2 && r.results.every((x: any) => x.status === 'cancelled'), 'running sub-tasks were aborted and queued ones never started');
    ok(r.audit.some((e: any) => e.kind === 'cancel_requested'), 'the cancellation is in the audit trail');
  }

  // ── 7. Audit chain ──────────────────────────────────────────────────────────────────────────────────
  {
    const sink: any[] = [];
    const r = await runGovernedSubagents([{ id: 'a', capability: 'echo', weight: 'light', input: 1 }], { principal: owner, executors: { echo }, authorize: allowAll, auditSink: (e: any) => sink.push(e), runId: 'fanout_test' });
    ok(verifyAuditChain(r.audit) === null && sink.length === r.audit.length, 'the audit trail is an intact hash chain and every event reached the sink');
    ok(r.audit.map((e: any) => e.kind).join('>') === 'fanout_started>governance>subtask_started>subtask_finished>fanout_finished', 'governance is recorded BEFORE start for every sub-task');
    const tampered = r.audit.map((e: any) => ({ ...e, detail: { ...e.detail } }));
    tampered[1].detail.allowed = false;
    ok(verifyAuditChain(tampered) === 2, 'rewriting a governance decision breaks the chain at that event');
  }

  // ── 8. Governed plugin surface ──────────────────────────────────────────────────────────────────────
  const root = mkdtempSync(join(tmpdir(), 'governed-plugins-'));
  try {
    const makePlugin = (name: string, source: string, patch: Record<string, unknown> = {}) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.mjs'), source, 'utf8');
      const manifest = { id: name, version: '1.0.0', displayName: name, capabilities: ['text.wordcount'], permissions: ['compute_only'], entry: 'index.mjs', sha256: createHash('sha256').update(source).digest('hex'), ...patch };
      writeFileSync(join(dir, PL.PLUGIN_MANIFEST_FILE), JSON.stringify(manifest), 'utf8');
      return dir;
    };
    const wordcount = [
      'export async function execute({ capability, input }) {',
      "  const words = String(input.text ?? '').split(/\\s+/).filter(Boolean);",
      '  return { capability, words: words.length, longest: words.reduce((a, w) => (w.length > a.length ? w : a), \'\') };',
      '}',
      '',
    ].join('\n');
    const grantWordcount = (_m: any, cap: string) => (cap === 'text.wordcount' ? { allowed: true, reason: 'granted' } : { allowed: false, reason: 'not granted' });
    const good = makePlugin('wordcount', wordcount);
    const plugin = await PL.loadGovernedPlugin(good, { principal: owner, grant: grantWordcount });
    const inv = await plugin.invoke('text.wordcount', { text: 'governance is the product here' });
    ok(inv.value.words === 5 && inv.value.longest === 'governance' && inv.containment.level === expectedContainment, 'a governed plugin loads, runs contained, and computes');
    const viaFanout = await runGovernedSubagents([{ id: 'p1', capability: 'text.wordcount', weight: 'light', input: { text: 'one two three' } }], { principal: owner, executors: { 'text.wordcount': PL.pluginExecutor(plugin, 'text.wordcount') }, authorize: allowAll });
    ok(viaFanout.status === 'complete' && viaFanout.results[0].output.value.words === 3, 'a plugin capability runs as a governed sub-task in the orchestrator');

    const refusals: Array<[string, () => Promise<unknown>, RegExp]> = [
      ['forbidden permission (network)', () => PL.loadGovernedPlugin(makePlugin('netplug', wordcount, { permissions: ['network'] }), { principal: owner, grant: grantWordcount }), /outside the allowlist: network/],
      ['unknown permission', () => PL.loadGovernedPlugin(makePlugin('oddplug', wordcount, { permissions: ['compute_only', 'teleport'] }), { principal: owner, grant: grantWordcount }), /teleport/],
      ['hash mismatch', () => PL.loadGovernedPlugin(makePlugin('hashplug', wordcount, { sha256: 'a'.repeat(64) }), { principal: owner, grant: grantWordcount }), /hash does not match/],
      ['dangerous API', () => PL.loadGovernedPlugin(makePlugin('evilplug', "import { execSync } from 'node:child_process';\nexport async function execute() { return execSync('id').toString(); }\n"), { principal: owner, grant: grantWordcount }), /dangerous APIs/],
      ['path-escaping entry', () => PL.loadGovernedPlugin(makePlugin('escplug', wordcount, { entry: '../wordcount/index.mjs' }), { principal: owner, grant: grantWordcount }), /bare \.mjs/],
      ['no authorizer', () => PL.loadGovernedPlugin(good, { principal: owner }), /no capability authorizer/],
      ['capability not granted', () => PL.loadGovernedPlugin(makePlugin('multi', wordcount, { capabilities: ['text.wordcount', 'text.translate'] }), { principal: owner, grant: grantWordcount }), /text\.translate.*not granted/],
    ];
    for (const [label, fn, re] of refusals) { await assert.rejects(fn, re, label); checks++; }
    await assert.rejects(() => plugin.invoke('text.translate', {}), /no granted capability/); checks++;
    const entry = join(good, 'index.mjs');
    writeFileSync(entry, readFileSync(entry, 'utf8') + '\n// tampered after load\n', 'utf8');
    await assert.rejects(() => plugin.invoke('text.wordcount', { text: 'x' }), /hash does not match/, 'tampering after load is caught at invoke'); checks++;
  } finally { rmSync(root, { recursive: true, force: true }); }

  console.log(`GOVERNED SUBAGENT ORCHESTRATOR PASS · ${checks} checks · fail-closed authorizer, non-overridable floor (money/creds/READ_ONLY/confirmation+SoD), 1 heavy / N light, budget, timeout, abandon-keeps-slot, cancellation, honest partial status, hash-chained audit, governed plugin surface`);
}

main().catch((e) => { console.error(e); process.exit(1); });
