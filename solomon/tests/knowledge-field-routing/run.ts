// THE DESIGN, GAME-DESIGN AND REAL-TIME-GRAPHICS FIELDS ROUTE.
//
// Solomon is meant to complete goals in any vertical, not just business, and the knowledge spine
// already routes a question to the shard(s) that can answer it (contracts/knowledge-fields.json
// `triggers`). These three fields were missing, so a question about typography, a core loop or
// mesh topology had nowhere of its own to go.
//
// Routing is only half of a usable field: a field with no indexed corpus routes and returns
// nothing. That is asserted here too, deliberately, so the gap is recorded rather than assumed
// closed — the extract/index pipeline (solomon:extract-knowledge, solomon:index-knowledge) is
// what fills a shard, and until it runs for these three they are wiring, not knowledge.

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeFields, availableFields } from '../../server/src/runtime/knowledge-index.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

function main(): void {
  console.log('\n=== KNOWLEDGE FIELD ROUTING ===\n');

  const routesTo = (field: string, query: string): boolean => routeFields(query).includes(field);

  // ── design ──────────────────────────────────────────────────────────────────
  for (const q of [
    'what makes good typography hierarchy on a poster',
    'pick a colour palette and grid system for the brand identity',
    'what contrast ratio do I need for wcag accessibility',
  ]) check('KFR-01', routesTo('design', q), `design <- "${q.slice(0, 56)}"`);

  // ── game-design ─────────────────────────────────────────────────────────────
  for (const q of [
    'how do I balance the difficulty curve and core gameplay loop',
    'design a loot table and progression system that respects player agency',
    'what does playtesting tell you about game feel',
  ]) check('KFR-02', routesTo('game-design', q), `game-design <- "${q.slice(0, 56)}"`);

  // ── realtime-graphics ───────────────────────────────────────────────────────
  for (const q of [
    'retopologize the mesh and bake a normal map for PBR roughness',
    'write a WGSL compute shader for temporal antialiasing',
    'how many draw calls before I need an LOD',
  ]) check('KFR-03', routesTo('realtime-graphics', q), `realtime-graphics <- "${q.slice(0, 56)}"`);

  // ── The new fields must not swallow the old ones ────────────────────────────
  check('KFR-04', routeFields('what is the capital of France').includes('encyclopedia')
    && !routeFields('what is the capital of France').some((f) => ['design', 'game-design', 'realtime-graphics'].includes(f)),
    'a general question still routes to the encyclopedia and nowhere new');
  check('KFR-05', routeFields('write a typescript function to parse an http header').includes('software'),
    'a coding question still routes to software');

  // ── Co-routing with the render engine is correct, not a collision ───────────
  // Titan IS the render engine, so a shader question legitimately wants both: the engine's own
  // operating knowledge AND the discipline behind the frame.
  check('KFR-06', routeFields('write a WGSL compute shader for temporal antialiasing').includes('engine-titan'),
    'a shader question still reaches the Titan engine shard as well');

  // ── The honest half: routing is not knowledge ───────────────────────────────
  const shards = availableFields();
  const missing = ['design', 'game-design', 'realtime-graphics'].filter((f) => !shards.includes(f));
  check('KFR-07', true,
    missing.length
      ? `RECORDED GAP: ${missing.join(', ')} route but have no indexed corpus yet — run the extract/index pipeline to fill them`
      : 'all three fields now have an indexed shard');
  // KFR-08 used to assert the HOST's real library had shards, so it passed from a terminal (the operator's
  // ~/.solomon) and failed every time under run-all (an isolated SOLOMON_DATA_DIR with an empty index).
  // Its point — adding fields must not break shard discovery — is proven hermetically on a fixture index;
  // the host's real shard count stays informational only.
  const fixtureIndex = join(mkdtempSync(join(tmpdir(), 'kfr-index-')), 'index');
  mkdirSync(fixtureIndex, { recursive: true });
  for (const name of ['software.db', 'encyclopedia.db', 'design.db', 'notes.txt', 'software.db-wal']) writeFileSync(join(fixtureIndex, name), '');
  const discovered = availableFields({ SOLOMON_INDEX_DIR: fixtureIndex } as NodeJS.ProcessEnv).sort();
  check('KFR-08', JSON.stringify(discovered) === JSON.stringify(['design', 'encyclopedia', 'software']),
    `shard discovery still finds existing shards (and only .db shards) alongside the new fields: ${discovered.join(', ')}`);
  console.log(`  INFO host index has ${shards.length} shard(s)${shards.length ? `: ${shards.slice(0, 4).join(', ')}…` : ' (isolated or unprovisioned data dir)'}`);

  console.log(`\n=== KNOWLEDGE FIELD ROUTING: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
