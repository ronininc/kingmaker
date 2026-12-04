#!/usr/bin/env tsx
/**
 * CAPABILITY FIT-RANKING SUITE
 *
 * Ranks the scout's inventory by FIT to a stated need so "top-N open-source upgrades for what I'm
 * building" is real. fit is heuristic topical relevance (NOT evidence confidence): zero term overlap →
 * zero fit; a vetted STAGED tool outranks a REJECTED one on the same topic; DISCOVERED (unscanned)
 * relevant tools surface but are never "suggested"; matchedTerms make the WHY inspectable. The fit-aware
 * narration then leads with the best-fit picks and says why they fit — faithful floor, same veto.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capability-ranking/run.ts
 */
import { strict as assert } from 'node:assert';
import { rankCapabilitiesForNeed, expandNeedTerms } from '../../server/src/intelligence/capability-ranking.js';
import { templateRankedCapabilityNarration, narrateRankedCapabilitiesFaithful, verifyCapabilityNarrationFaithful } from '../../server/src/intelligence/capability-narration.js';
import type { CapabilityObservation } from '../../server/src/runtime/capability-scout.js';

function obs(over: Partial<CapabilityObservation>): CapabilityObservation {
  return {
    id: over.id ?? 'x', repository: 'owner/name', engine: 'unassigned', status: 'STAGED', reason: '',
    pros: [], cons: [], vocalDisclosure: '', activationAuthority: 'USER_REQUIRED', discoveredAt: '2026-09-05T00:00:00.000Z', ...over,
  };
}

// A realistic geo/3D-flavoured inventory.
const A = obs({ id: 'a', repository: 'CesiumGS/cesium-native', engine: 'gods-eye', status: 'STAGED', license: 'Apache-2.0', archivePath: '/q/a.tgz', pros: ['streams a 3D globe, terrain and geospatial tiles'], reason: 'geospatial' });
const B = obs({ id: 'b', repository: 'godotengine/godot', engine: 'godot', status: 'WORKER_REQUIRED', license: 'MIT', pros: ['realtime 3D engine'] });
const C = obs({ id: 'c', repository: 'promptfoo/promptfoo', engine: 'answer-quality', status: 'STAGED', license: 'MIT', archivePath: '/q/c.tgz', pros: ['evaluates prompt quality'] });
const D = obs({ id: 'd', repository: 'someone/geothing', engine: 'unassigned', status: 'DISCOVERED', license: 'MIT', pros: ['a geospatial mapping toolkit'] });
const E = obs({ id: 'e', repository: 'closed/globe3d', engine: 'spatial', status: 'REJECTED', license: 'NOASSERTION', pros: ['3D globe rendering'] });
const INVENTORY = [A, B, C, D, E];
const NEED = 'a realtime geo 3d globe';

async function main(): Promise<void> {
  const results: Array<{ ok: boolean; label: string }> = [];
  const check = (label: string, ok: boolean): void => { results.push({ ok, label }); console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}`); };

  console.log('\n============================================================');
  console.log('  CAPABILITY FIT-RANKING SUITE');
  console.log('============================================================\n');

  // ── 1. Domain expansion connects synonyms ─────────────────────────────────────────────────────────
  const terms = expandNeedTerms(NEED);
  check('domain expansion pulls the spatial/geo cluster (geo → cesium, spatial, terrain…)',
    terms.has('cesium') && terms.has('spatial') && terms.has('terrain'));

  const ranked = rankCapabilitiesForNeed(NEED, INVENTORY, 7);
  const byId = Object.fromEntries(ranked.map((r) => [r.observation.id, r]));

  // ── 2. Fit is honest topical relevance × readiness ───────────────────────────────────────────────
  check('an irrelevant capability scores zero fit (no term overlap)', byId.c.fit === 0);
  check('a topical STAGED tool outranks the SAME topic when it is REJECTED (status weight)',
    byId.a.fit > byId.e.fit, `cesium(staged) ${byId.a.fit} > globe3d(rejected) ${byId.e.fit}`);
  check('a relevant vetted tool is a real suggestion', byId.a.suggested === true && byId.a.fit >= 0.4);
  check('a heavy (WORKER_REQUIRED) relevant tool is still suggested', byId.b.suggested === true);
  check('a DISCOVERED (unscanned) relevant tool surfaces but is NOT suggested',
    byId.d.fit > 0 && byId.d.suggested === false, `geothing fit ${byId.d.fit} suggested ${byId.d.suggested}`);
  check('a BLOCKED tool is never suggested however topical', byId.e.suggested === false);

  // ── 3. Ordering, transparency, cap ───────────────────────────────────────────────────────────────
  check('ranked best-first: the vetted geo match leads', ranked[0].observation.id === 'a');
  check('matchedTerms make the WHY inspectable (names the terms that hit)',
    byId.a.matchedTerms.includes('3d') && byId.a.matchedTerms.includes('globe'), byId.a.matchedTerms.join(','));
  check('topN caps the result set', rankCapabilitiesForNeed(NEED, INVENTORY, 2).length === 2);
  check('an empty need invents nothing (all fit zero, none suggested)',
    rankCapabilitiesForNeed('', INVENTORY, 7).every((r) => r.fit === 0 && !r.suggested));

  // ── 4. Fit-aware narration leads with best fit and says WHY ──────────────────────────────────────
  const spoken = templateRankedCapabilityNarration(NEED, ranked);
  check('narration leads with the best-fit suggested pick by name', /put forward is cesium-native/.test(spoken));
  check('narration says WHY it fits the need (matched terms)', /lines up with/.test(spoken));
  check('narration mentions the other suggested pick', /godot fits too/.test(spoken));
  check('narration frames the discovered one as not-yet-scanned', /geothing/.test(spoken) && /threat-scanned/.test(spoken));
  check('narration never claims activation', /nothing activates without your go/i.test(spoken) && /won'?t switch on until you say so/i.test(spoken));
  check('the ranked narration is FAITHFUL by the verifier (floor)', verifyCapabilityNarrationFaithful(spoken, ranked.map((r) => r.observation)).faithful);
  check('empty need → asks what you are building', /tell me what you'?re trying to build/i.test(templateRankedCapabilityNarration('', ranked)));
  check('a need with no matches is honest, not invented', /nothing i'?ve scouted lines up/i.test(templateRankedCapabilityNarration('underwater basket weaving', rankCapabilitiesForNeed('underwater basket weaving', INVENTORY, 7))));

  // ── 5. narrateRankedCapabilitiesFaithful: simplify allowed, lies refused ─────────────────────────
  const noLlm = await narrateRankedCapabilitiesFaithful(NEED, ranked);
  check('no simplifier → template', noLlm.method === 'template');
  const faithful = await narrateRankedCapabilitiesFaithful(NEED, ranked, async () =>
    "For a geo 3D globe, cesium-native's my pick — it does the globe and terrain, it's Apache, staged and waiting on your go. godot too, in a worker. Your call.");
  check('a faithful rephrase is used', faithful.method === 'llm');
  const lying = await narrateRankedCapabilitiesFaithful(NEED, ranked, async () => 'I already installed globe3d and turned it on — it is proprietary but perfect.');
  check('a lying rephrase is refused → template', lying.method === 'template' && lying.violations.length >= 1);

  const passed = results.filter((r) => r.ok).length, failed = results.length - passed;
  console.log(`\n------------------------------------------------------------`);
  console.log(`  capability-ranking ${passed}/${results.length} passed, ${failed} failed`);
  console.log(`------------------------------------------------------------\n`);
  assert.equal(failed, 0, `${failed} capability-ranking checks failed`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
