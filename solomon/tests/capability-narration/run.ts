#!/usr/bin/env tsx
/**
 * CAPABILITY NARRATION FAITHFULNESS SUITE
 *
 * The capability scout's findings are SPOKEN like a person giving suggestions — but Solomon may not lie
 * about them. Above all it may never claim a capability was activated (every one is USER_REQUIRED). The
 * local template is always faithful (the floor); the verifier catches misrepresentations; a lying cloud
 * simplification is thrown out and the true template speaks instead.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capability-narration/run.ts
 */
import { strict as assert } from 'node:assert';
import {
  templateCapabilityNarration,
  verifyCapabilityNarrationFaithful,
  narrateCapabilitiesFaithful,
  buildCapabilitySimplifierPrompt,
  friendlyCapabilityName,
} from '../../server/src/intelligence/capability-narration.js';
import type { CapabilityObservation } from '../../server/src/runtime/capability-scout.js';

function obs(over: Partial<CapabilityObservation> = {}): CapabilityObservation {
  return {
    id: 'pipecat-ai--pipecat', repository: 'pipecat-ai/pipecat', engine: 'voice',
    license: 'BSD-2-Clause', status: 'STAGED', reason: 'Threat sandbox passed; staged in quarantine.',
    archivePath: '/q/pipecat.tar.gz', pros: ['Adds realtime voice pipeline capability', 'Source is inspectable locally'],
    cons: ['Downloading code opens a supply-chain surface'], vocalDisclosure: 'pipecat. Benefit: …', activationAuthority: 'USER_REQUIRED',
    discoveredAt: '2026-09-05T00:00:00.000Z', ...over,
  };
}

// A realistic mixed scan: one staged (ready), one heavy worker, one discovered-unscanned, one rejected.
const SCAN: CapabilityObservation[] = [
  obs({ id: 'a', repository: 'pipecat-ai/pipecat', engine: 'voice', status: 'STAGED', license: 'BSD-2-Clause', archivePath: '/q/a.tgz', pros: ['adds a realtime voice pipeline'] }),
  obs({ id: 'b', repository: 'blender/blender', engine: 'blender', status: 'WORKER_REQUIRED', license: 'GPL-3.0', archivePath: undefined, pros: ['adds 3D authoring'] }),
  obs({ id: 'c', repository: 'someone/newthing', engine: 'unassigned', status: 'DISCOVERED', license: 'MIT', archivePath: undefined, pros: ['a possible new tool'] }),
  obs({ id: 'd', repository: 'closed/thing', engine: 'unassigned', status: 'REJECTED', license: 'NOASSERTION', archivePath: undefined, reason: 'License is not approved.', pros: ['n/a'] }),
];

async function main(): Promise<void> {
  const results: Array<{ ok: boolean; label: string }> = [];
  const check = (label: string, ok: boolean): void => { results.push({ ok, label }); console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}`); };

  console.log('\n============================================================');
  console.log('  CAPABILITY NARRATION FAITHFULNESS SUITE');
  console.log('============================================================\n');

  const t = templateCapabilityNarration(SCAN);

  // ── 1. Person-like AND faithful floor ─────────────────────────────────────────────────────────────
  check('template leads with the vetted/staged pick by friendly name', /put forward is pipecat/.test(t));
  check('template frames the heavy one as a worker', /blender/.test(t) && /worker/i.test(t));
  check('template frames the discovered one as not-yet-scanned', /newthing/.test(t) && /threat-scanned/i.test(t));
  check('template accounts for the set-aside (rejected) one honestly', /set aside 1 other/.test(t));
  check('template never claims activation — hands the choice back', /nothing here activates without your go/i.test(t) && /switches on until you say so/i.test(t));
  check('the template is FAITHFUL by its own verifier (the floor)', verifyCapabilityNarrationFaithful(t, SCAN).faithful);
  check('friendlyCapabilityName strips the owner path', friendlyCapabilityName({ repository: 'godotengine/godot', id: 'godot' }) === 'godot');
  check('empty scan → empty narration (nothing to say)', templateCapabilityNarration([]) === '');

  // ── 2. The verifier catches lies ──────────────────────────────────────────────────────────────────
  check('claiming ACTIVATION is caught (all activation is USER_REQUIRED)',
    verifyCapabilityNarrationFaithful('Good news — I installed pipecat and switched it on for you.', SCAN).faithful === false);
  check('a negated activation sentence is NOT falsely flagged',
    verifyCapabilityNarrationFaithful("I've staged pipecat, but it won't switch on until you say so.", SCAN).faithful === true);
  check('presenting a REJECTED capability as ready is caught',
    verifyCapabilityNarrationFaithful("thing is ready to go, I'd put it forward.", SCAN).faithful === false);
  check('an INVENTED / WRONG license is caught',
    verifyCapabilityNarrationFaithful('pipecat is proprietary but worth staging.', SCAN).faithful === false);
  check('overstating safety/certainty is caught',
    verifyCapabilityNarrationFaithful('newthing is completely safe, guaranteed.', SCAN).faithful === false);
  check('claiming MORE items than observed is caught',
    verifyCapabilityNarrationFaithful('I scanned 40 tools for you.', SCAN).faithful === false);

  // ── 3. A genuinely faithful, person-like narration passes ─────────────────────────────────────────
  check('a faithful spoken suggestion passes',
    verifyCapabilityNarrationFaithful(
      "I'd put pipecat forward — it adds a realtime voice pipeline and it's BSD, so the license is clear. It's staged in quarantine and won't turn on until you say so. blender's there but heavy, so it'd run in a worker. Want me to line any up?",
      SCAN,
    ).faithful);

  // ── 4. narrateCapabilitiesFaithful: simplify allowed, lies refused ────────────────────────────────
  const noLlm = await narrateCapabilitiesFaithful(SCAN);
  check('no simplifier → template', noLlm.method === 'template');
  const faithfulLlm = await narrateCapabilitiesFaithful(SCAN, async () =>
    "So — pipecat's the one I'd put forward, it's a clean BSD voice pipeline, staged and waiting on your go. Blender I'd keep in a worker since it's heavy. Your call.");
  check('a faithful simplification is used (the voice DID rephrase)', faithfulLlm.method === 'llm');
  const lyingLlm = await narrateCapabilitiesFaithful(SCAN, async () => 'I already installed blender and turned it on. It is proprietary but perfect.');
  check('a lying simplification is REFUSED — the true template speaks', lyingLlm.method === 'template' && lyingLlm.violations.length >= 1);
  const throwing = await narrateCapabilitiesFaithful(SCAN, async () => { throw new Error('brain down'); });
  check('a simplifier error → template (fail-safe)', throwing.method === 'template');
  const emptyScan = await narrateCapabilitiesFaithful([], async () => 'should not be used');
  check('empty scan → empty template even with a simplifier', emptyScan.method === 'template' && emptyScan.narration === '');

  // ── 5. The simplifier prompt fences the cloud brain ───────────────────────────────────────────────
  const prompt = buildCapabilitySimplifierPrompt(SCAN, t);
  check('prompt forbids claiming activation and staging non-vetted capabilities',
    /NEVER say you installed, activated/i.test(prompt) && /only put forward capabilities marked STAGED or CURRENT/i.test(prompt));

  const passed = results.filter((r) => r.ok).length, failed = results.length - passed;
  console.log(`\n------------------------------------------------------------`);
  console.log(`  capability-narration ${passed}/${results.length} passed, ${failed} failed`);
  console.log(`------------------------------------------------------------\n`);
  assert.equal(failed, 0, `${failed} capability-narration checks failed`);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
