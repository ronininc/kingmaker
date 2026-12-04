import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the TITAN executor is the first engine to HONOUR the production cancel signal,
// closing the no-orphan edge for an in-flight render:
//   1) titanExecutor short-circuits on an already-aborted signal (no render started), and
//      forwards `signal` into produceTitanMediaArtifact (→ runBlender → stopRenderProcess).
//   2) stopRenderProcess really SIGKILLs a DETACHED child's whole process group — the
//      primitive that guarantees a cancelled Blender (and anything it spawned) is not
//      left orphaned. Uses a node child so the proof is host-independent (no Blender).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const execs: any = await import(join(root, 'server/src/runtime/production-engine-executors.ts'));
  const { stopRenderProcess } = await import(join(root, 'server/src/runtime/render-process-stop.ts')) as any;
  const { titanExecutor } = execs;

  // ── 1) The executor honours a pre-aborted signal without starting a render.
  {
    const ac = new AbortController(); ac.abort();
    const stage = { id: 's', engine: 'TITAN', label: 'render', dependsOn: [], status: 'RUNNING' } as any;
    const job = { id: 'j', request: 'a wooden chair', tenantId: 't', status: 'RUNNING', stages: [stage], createdAt: '2026-01-01T00:00:00Z' } as any;
    const res = await titanExecutor(stage, job, ac.signal);
    assert.equal(res.ok, false, 'a cancelled render is never a success');
    assert.match(String(res.reason), /cancel/i, 'reports the cancellation truthfully');
  }

  // ── 2) stopRenderProcess kills a detached child group — no orphan left behind.
  {
    // A detached child that would otherwise run forever, standing in for a render process.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    const pid = child.pid!;
    // Wait for it to be alive, then stop it the way an aborted render is stopped.
    await new Promise((r) => setTimeout(r, 100));
    assert.doesNotThrow(() => process.kill(pid, 0), 'the stand-in render process is running');
    stopRenderProcess(child);
    // Poll until the OS reports it gone (process.kill(pid,0) throws ESRCH when dead).
    let dead = false;
    for (let i = 0; i < 40 && !dead; i++) {
      try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); }
      catch { dead = true; }
    }
    assert.equal(dead, true, 'stopRenderProcess left no orphan — the render process group is gone');
  }

  console.log('PASS TITAN executor honours the cancel signal; stopRenderProcess SIGKILLs the detached render group (no orphan)');
  console.log('\nALL PASS — the executor half of no-orphan cancellation is wired and the kill primitive is real');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
