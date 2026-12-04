import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves execution cancellation in the production spine (S03/T03): a BOUNDED stop that
// launches no new stages after cancel, marks unstarted work CANCELLED (never SKIPPED),
// records a stage cancelled mid-flight as CANCELLED (never FAILED), and NEVER rewrites a
// stage that genuinely completed — a confirmed effect is retained, nothing reads as done.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'server/src/runtime/production-jobs.ts'));
  const { runProductionJob, buildNotification } = mod;

  type Stage = { id: string; engine: string; label: string; dependsOn: string[]; status: string; enhancedBy?: string[] };
  const job = (stages: Stage[]): any => ({ id: 'j1', request: 'r', tenantId: 't', status: 'QUEUED', stages, createdAt: '2026-01-01T00:00:00Z' });
  const stage = (id: string, dependsOn: string[] = []): Stage => ({ id, engine: 'CODEGEN', label: id, dependsOn, status: 'PENDING' });
  const clock = () => '2026-01-01T00:00:01Z';

  // ── A) Cancel while QUEUED → nothing runs; every stage CANCELLED; executor never called.
  {
    const ac = new AbortController(); ac.abort();
    let calls = 0;
    const executors = { CODEGEN: async () => { calls++; return { ok: true, artifact: 'x' }; }, TITAN: async () => ({ ok: false }), FABRICATION: async () => ({ ok: false }) } as any;
    const settled = await runProductionJob(job([stage('s1'), stage('s2', ['s1'])]), executors, clock, undefined, undefined, undefined, ac.signal);
    assert.equal(settled.status, 'CANCELLED');
    assert.equal(calls, 0, 'no engine runs when cancelled before start');
    assert.deepEqual(settled.stages.map((s: Stage) => s.status), ['CANCELLED', 'CANCELLED']);
    assert.match(buildNotification(settled).headline, /cancelled/i);
  }

  // ── B) Cancel DURING stage 1 → s1 completes (artifact retained), s2 never starts and is
  //       CANCELLED (not SKIPPED), job CANCELLED. This is the bounded stop + no-false-anything.
  {
    const ac = new AbortController();
    let s2ran = false;
    const executors = {
      CODEGEN: async (st: Stage) => {
        if (st.id === 's1') { ac.abort(); return { ok: true, artifact: 'art1' }; } // operator cancels while s1 runs
        s2ran = true; return { ok: true, artifact: 'art2' };
      }, TITAN: async () => ({ ok: false }), FABRICATION: async () => ({ ok: false }),
    } as any;
    const settled = await runProductionJob(job([stage('s1'), stage('s2', ['s1'])]), executors, clock, undefined, undefined, undefined, ac.signal);
    assert.equal(settled.status, 'CANCELLED');
    const s1 = settled.stages.find((s: Stage) => s.id === 's1');
    const s2 = settled.stages.find((s: Stage) => s.id === 's2');
    assert.equal(s1.status, 'COMPLETE', 'a stage that finished keeps COMPLETE under cancel');
    assert.equal(s1.artifact, 'art1', 'its real artifact is retained, not discarded');
    assert.equal(s2ran, false, 'no new stage launches after cancel (bounded stop)');
    assert.equal(s2.status, 'CANCELLED', 'unstarted downstream is CANCELLED, not SKIPPED');
    assert.notEqual(s2.status, 'SKIPPED');
  }

  // ── C) Stage running when cancel fired and did NOT complete → CANCELLED, not FAILED.
  {
    const ac = new AbortController();
    const executors = {
      CODEGEN: async () => { ac.abort(); return { ok: false, reason: 'stopped on cancel' }; },
      TITAN: async () => ({ ok: false }), FABRICATION: async () => ({ ok: false }),
    } as any;
    const settled = await runProductionJob(job([stage('s1')]), executors, clock, undefined, undefined, undefined, ac.signal);
    const s1 = settled.stages[0];
    assert.equal(s1.status, 'CANCELLED', 'an unsuccessful running stage under cancel is CANCELLED');
    assert.notEqual(s1.status, 'FAILED', 'cancellation is not an engine failure');
    assert.equal(settled.status, 'CANCELLED');
  }

  // ── D) Control: no cancel → the job completes normally (no regression).
  {
    const executors = { CODEGEN: async (st: Stage) => ({ ok: true, artifact: `a:${st.id}` }), TITAN: async () => ({ ok: false }), FABRICATION: async () => ({ ok: false }) } as any;
    const settled = await runProductionJob(job([stage('s1'), stage('s2', ['s1'])]), executors, clock);
    assert.equal(settled.status, 'COMPLETE');
    assert.deepEqual(settled.stages.map((s: Stage) => s.status), ['COMPLETE', 'COMPLETE']);
  }

  console.log('PASS production spine cancellation — bounded stop, unstarted→CANCELLED, mid-flight→CANCELLED, completed retained, no-cancel→COMPLETE');
  console.log('\nALL PASS — execution cancellation never fabricates or discards a confirmed effect');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
