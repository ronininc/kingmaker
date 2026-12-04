#!/usr/bin/env tsx
// Proves desktop/knowledge-provision.mjs is HONEST about a PARTIAL library and kills the WHOLE stage group.
//
// (a) honesty — the download stage's okExit accepts exit 1 ("some sources blocked → PARTIAL"), and extract/
//     index only process what arrived, so all three stages can exit cleanly on an INCOMPLETE library. Before
//     the fix, runKnowledgeProvision emitted phase:'complete' / done:'COMPLETE' and returned { ok:true }
//     WITHOUT consulting the live presence gate — reporting a partial library as ready. This test drives the
//     three stages with trivial stubs that write NO shards, seeds the index with a PARTIAL set (some target
//     fields present, `language` deliberately absent), and asserts the run refuses to claim COMPLETE.
//
// (b) detached-kill — a cancel must kill the stage's curl/git/rsync/bzcat descendants, not just the node
//     parent. That requires spawning the child detached (its own process group) and, on abort, signalling the
//     group via process.kill(-child.pid, 'SIGTERM'). runStage isn't exported, so this is asserted against the
//     module source: detached spawn + negative-pid group kill in onAbort.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, '..', '..', 'desktop', 'knowledge-provision.mjs');
const CONTRACT = join(HERE, '..', '..', 'contracts', 'knowledge-fields.json');

async function main(): Promise<void> {
  const mod: any = await import(MODULE);

  // ── (a) honesty: a PARTIAL library must not be reported COMPLETE ─────────────────
  const root = mkdtempSync(join(tmpdir(), 'solomon-provision-honesty-'));
  const env: Record<string, string> = {
    ...process.env,
    SOLOMON_DATA_DIR: root,
    SOLOMON_KNOWLEDGE_FIELDS: CONTRACT, // deterministic target set regardless of cwd
    // This proves honesty, not disk: on an 8 GB host the swap reserve would add 25 GB to the 4 GB floor.
    SOLOMON_KNOWLEDGE_SWAP_RESERVE_GB: '0',
  };
  const roots = mod.knowledgeRoots(env);
  mkdirSync(roots.index, { recursive: true });

  // Seed a PARTIAL index: every target shard present EXCEPT the REQUIRED `language` shard. Omitting only one
  // field keeps diskPreflight's needed-free estimate at the 4 GB floor, so the test doesn't flake on free space.
  const target: string[] = mod.targetFields(env);
  assert.ok(target.includes('language'), 'guard: language must be a target field for this test to be meaningful');
  for (const field of target.filter((f) => f !== 'language')) {
    writeFileSync(join(roots.index, `${field}.db`), 'x');
  }
  assert.equal(mod.knowledgeStatus(env).state, 'PARTIAL', 'guard: seeded index (language absent) must read as PARTIAL');

  // Stub the three stages so they exit 0 without producing any shard (mimics "sources blocked → PARTIAL").
  const scriptsDir = join(root, 'stub-scripts');
  mkdirSync(scriptsDir, { recursive: true });
  for (const name of ['solomon-bootstrap-corpus.mjs', 'seed-agentic-engineering-corpus.mjs', 'solomon-extract-knowledge.mjs', 'solomon-index-knowledge.mjs']) {
    writeFileSync(join(scriptsDir, name), 'process.exit(0);\n');
  }

  const phases: string[] = [];
  const result: any = await mod.runKnowledgeProvision({
    env, scriptsDir,
    onProgress: (p: any) => { phases.push(p.phase); if (p.done) phases.push('done:' + p.done); },
  });

  assert.equal(result.ok, false, 'a PARTIAL library must NOT return ok:true');
  assert.ok(result.status && result.status.state !== 'PRESENT', 'result must carry the real PARTIAL/ABSENT state');
  assert.ok(!phases.includes('complete'), `must not emit phase:'complete' for a partial library; saw ${JSON.stringify(phases)}`);
  assert.ok(!phases.includes('done:COMPLETE'), 'must not emit done:COMPLETE for a partial library');
  assert.ok(phases.includes('incomplete'), `must emit an 'incomplete' phase for a partial library; saw ${JSON.stringify(phases)}`);

  // ── (b) detached-kill: spawn detached + kill the process GROUP on abort ──────────
  const src = readFileSync(MODULE, 'utf8');
  assert.match(src, /spawn\(nodeBin,[\s\S]*?detached:/, 'runStage must spawn each stage detached so descendants share a killable process group');
  assert.match(src, /process\.kill\(\s*-\s*child\.pid\s*,\s*['"]SIGTERM['"]\s*\)/, 'onAbort must signal the whole process group via a negative pid, not just the node parent');

  console.log('KNOWLEDGE_PROVISION_HONESTY PASS · partial library refused COMPLETE; cancel kills the stage group');
}

main().catch((error) => { console.error(error); process.exit(1); });
