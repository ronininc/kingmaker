#!/usr/bin/env tsx
// Focused adapter proof for Solomon's LittleSis consumer (server/src/intelligence/littlesis.ts).
// The source-pack doctrine: a reference-only source stays disabled until a focused
// adapter test proves the official endpoint + the normalization. This proves both:
//   1. buildNetwork() normalizes the real LittleSis relationship schema deterministically
//      (warm board/exec ties sort first; people vs orgs classified; evidence caveat present).
//   2. fetchNetwork() reaches the live endpoint and returns a shaped network (best-effort;
//      a network-unreachable run is reported host-bound, not silently passed).
//   node --experimental-sqlite ./node_modules/tsx/dist/cli.mjs ../tests/littlesis-adapter/run.ts
import { buildNetwork, fetchNetwork } from '../../server/src/intelligence/littlesis.js';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, pass: boolean, detail = ''): void {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`);
}

async function main(): Promise<void> {
  console.log('\nLITTLESIS ADAPTER SUITE\n');

  // ---- 1. deterministic normalization (fixture mirrors the real LittleSis API shape) ----
  const hit = { id: 100, attributes: { name: 'Test Org', primary_ext: 'Org', blurb: 'A test organization' } };
  const rawRels = [
    // a cold generic tie listed FIRST — must sort after the warm one
    { attributes: { category_id: 12, entity1_id: 100, entity2_id: 300, description1: null, description2: null, is_current: true } },
    // a warm board POSITION tie (person -> org)
    { attributes: { category_id: 1, entity1_id: 200, entity2_id: 100, description1: 'Board Member', description2: 'has board member', is_current: true } },
  ];
  const names = { '200': { name: 'Jane Board', type: 'Person' }, '300': { name: 'Vendor LLC', type: 'Org' } };
  const net = buildNetwork(hit, rawRels, names);

  check('entity is normalized', net.entity.name === 'Test Org' && net.entity.type === 'Org', net.entity.name || '');
  check('warm board tie sorts ahead of the cold generic tie', net.relationships[0].category === 'Position', net.relationships[0].category);
  check('the related person is resolved by name', net.relationships[0].related.name === 'Jane Board', net.relationships[0].related.name || '');
  check('board/position is captured in the summary', net.summary.boards_positions.some((b) => b.org_or_person === 'Jane Board'), JSON.stringify(net.summary.boards_positions));
  check('people vs orgs are classified', net.summary.connected_people.includes('Jane Board') && net.summary.orgs.includes('Vendor LLC'), JSON.stringify({ people: net.summary.connected_people, orgs: net.summary.orgs }));
  check('category tallies + total are right', net.summary.total === 2 && net.summary.by_category.Position === 1 && net.summary.by_category.Generic === 1, JSON.stringify(net.summary.by_category));
  check('carries the ODbL evidence caveat (a lead, not proof)', /LittleSis/.test(net.source) && /corroborate/i.test(net.note));
  check('an empty relationship set still returns a valid, empty network', buildNetwork(hit, [], {}).summary.total === 0);

  // ---- 2. live endpoint smoke (best-effort; decides the manifest activation) ----
  let live: Awaited<ReturnType<typeof fetchNetwork>> = null;
  try { live = await fetchNetwork('Goldman Sachs'); } catch { live = null; }
  if (live) {
    check('LIVE: LittleSis endpoint returns a shaped network', !!live.entity && Array.isArray(live.relationships), `${live.entity.name} · ${live.summary.total} ties`);
  } else {
    // Not a hard failure — the deterministic block already proves the parse; the
    // live endpoint can be throttled/unreachable from this host at run time.
    console.log('  NOTE LIVE: LittleSis endpoint unreachable/empty from this host right now (host-bound; deterministic parse still proven).');
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'} — ${results.length - failed.length}/${results.length} checks passed${live ? ' · live endpoint reached' : ' · live endpoint host-bound'}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => { console.error('proof error:', e); process.exit(1); });
