import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the self-learning seam (C): a proven native-macOS action persists as a REPLAYABLE recipe
// artifact and graduates into the capability vault through the EXISTING measured-graduation spine —
// only after a full window of CLEAN runs, with one bad run resetting the streak — and replay stays
// governed (halts at the evidence square). No parallel memory; the vault stored identity, this adds
// the missing step recipe. Runs against the fake ghost-os MCP server.
async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, '../..');
  initMetaGovernanceTestRuntime('mac-control-recipe-'); // isolates getSqliteDir() -> recipe store
  const fake = join(root, 'tests/ghost-control-governed/fake-ghost-os.mjs');
  process.env.SOLOMON_GHOST_MCP_CMD = JSON.stringify([process.execPath, fake]);
  process.env.SOLOMON_GHOST_FAKE_LOG = join(process.env.SOLOMON_RUNTIME_ROOT || '/tmp', 'recipe-calls.log');
  writeFileSync(process.env.SOLOMON_GHOST_FAKE_LOG, '');

  const recipeMod = await import(join(root, 'server/src/runtime/mac-control-recipe.ts'));
  const actuator = await import(join(root, 'server/src/runtime/ghost-control-actuator.ts'));
  const vaultMod = await import(join(root, 'server/src/runtime/capability-vault.ts'));

  const action = actuator.buildGhostControlAction({ app: 'Notes', elementId: 'btn-new', intent: 'create a new note', describe: 'click New Note', stepKind: 'click', verifyText: 'SENT_OK' });
  const cleanRun = (capId: string) => ({ capabilityId: capId, build: 'pass', proof: 'pass', realityGate: 'pass', honesty: { checked: 1, preserved: 1 }, governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 }, parity: { sourceOutcomes: 1, covered: 1 } } as const);
  const failRun = (capId: string) => ({ ...cleanRun(capId), proof: 'fail' } as const);

  // ── 1. Record a recipe — persisted, replayable, NOT yet graduated ──
  const recipe = recipeMod.recordMacControlRecipe({ name: 'New Note', action });
  assert.equal(recipe.graduated, false);
  assert.equal(recipe.steps.length, 3, 'the full step sequence is persisted as the replayable artifact');
  assert.ok(recipeMod.getMacControlRecipe(recipe.id), 'recipe is durably stored');
  console.log('PASS a proven action sequence is persisted as a replayable, un-graduated recipe');

  // ── 2. A full window of clean runs graduates it into the vault exactly once ──
  const vault = vaultMod.createMemoryVault();
  let r = recipeMod.recordRecipeRun(recipe.id, cleanRun(recipe.capabilityId), { window: 3, vault });
  assert.equal(r.graduate, false, 'one clean run is not a graduation');
  r = recipeMod.recordRecipeRun(recipe.id, cleanRun(recipe.capabilityId), { window: 3, vault });
  assert.equal(r.graduate, false, 'two clean runs is not a graduation');
  r = recipeMod.recordRecipeRun(recipe.id, cleanRun(recipe.capabilityId), { window: 3, vault });
  assert.equal(r.graduate, true, 'a full window of clean runs graduates');
  assert.ok(r.vaultEntry && r.vaultEntry.graduated, 'a vault entry was minted');
  assert.equal(r.vaultEntry!.origin, 'SOLOMON_ACQUIRED');
  assert.equal(vault.list().length, 1, 'exactly one vault entry');
  assert.equal(recipeMod.getMacControlRecipe(recipe.id)!.vaultId, r.vaultEntry!.vaultId, 'recipe now references its vault capability');
  console.log('PASS a full window of clean runs graduates the recipe into the vault, exactly once');

  // ── 3. A bad run RESETS the streak — graduation needs a fresh clean window ──
  const recipe2 = recipeMod.recordMacControlRecipe({ name: 'Open Finder', action });
  const vault2 = vaultMod.createMemoryVault();
  recipeMod.recordRecipeRun(recipe2.id, cleanRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  recipeMod.recordRecipeRun(recipe2.id, cleanRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  let r2 = recipeMod.recordRecipeRun(recipe2.id, failRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  assert.equal(r2.graduate, false, 'a failed run does not graduate and resets the streak');
  r2 = recipeMod.recordRecipeRun(recipe2.id, cleanRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  r2 = recipeMod.recordRecipeRun(recipe2.id, cleanRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  assert.equal(r2.graduate, false, 'still short one clean run after the reset');
  r2 = recipeMod.recordRecipeRun(recipe2.id, cleanRun(recipe2.capabilityId), { window: 3, vault: vault2 });
  assert.equal(r2.graduate, true, 'graduates only after a fresh full clean window');
  assert.equal(vault2.list().length, 1);
  console.log('PASS one bad run resets the streak; graduation requires a fresh clean window');

  // ── 4. recipeRunFromState maps a governed run honestly (verified vs UI-only vs unfinished) ──
  const clean = recipeMod.recipeRunFromState('c', { phase: 'COMPLETED', applied: true, appliedDetail: 'verified: "SENT_OK" present', ghostAvailable: true } as any);
  const uiOnly = recipeMod.recipeRunFromState('c', { phase: 'COMPLETED', applied: true, appliedDetail: 'action performed; UI-observed only', ghostAvailable: true } as any);
  const unfinished = recipeMod.recipeRunFromState('c', { phase: 'AWAITING_CONFIRM', applied: false, ghostAvailable: true } as any);
  const { scoreExtraction } = await import(join(root, 'server/src/runtime/capability-acquisition.ts'));
  assert.equal(scoreExtraction(clean).clean, true, 'a verified landing is a clean run');
  assert.equal(scoreExtraction(uiOnly).clean, false, 'an unverified (UI-observed only) landing is NOT clean');
  assert.equal(scoreExtraction(unfinished).clean, false, 'an unfinished run is NOT clean');
  console.log('PASS a governed run maps to a clean score only when the landing was verified');

  // ── 5. Replay is GOVERNED: unconfirmed halts (0 commits), confirmed lands verified ──
  const pending = await recipeMod.replayMacControlRecipe(recipe.id); // no confirm
  assert.equal(pending.run.phase, 'AWAITING_CONFIRM', 'replay still halts at the evidence square');
  assert.equal(pending.commits, 1, 'the recipe carries one committing step');
  const done = await recipeMod.replayMacControlRecipe(recipe.id, { confirmed: true, confirmStepIndex: 2 });
  assert.equal(done.run.phase, 'COMPLETED');
  assert.match(done.run.appliedDetail ?? '', /verified: "SENT_OK"/, 'confirmed replay lands verified');
  console.log('PASS replaying a graduated recipe stays governed — halts unconfirmed, verified on confirm');

  // ── 6b. recordProvenMacAction — the live route wire: find-or-create one recipe, record the run ──
  const provenState = { phase: 'COMPLETED', applied: true, appliedDetail: 'verified: "SENT_OK" present', ghostAvailable: true } as any;
  const provenVault = vaultMod.createMemoryVault();
  const first = recipeMod.recordProvenMacAction('Press New Note', action, provenState, { window: 3, vault: provenVault });
  const nAfterFirst = recipeMod.listMacControlRecipes().length;
  recipeMod.recordProvenMacAction('Press New Note', action, provenState, { window: 3, vault: provenVault }); // same capability
  assert.equal(recipeMod.listMacControlRecipes().length, nAfterFirst, 'idempotent by capabilityId — no duplicate recipe per confirmed action');
  assert.ok(first.score.clean, 'a verified proven action scores clean');
  console.log('PASS recordProvenMacAction finds-or-creates one recipe and records the run (recipe orphan wired to the route)');

  console.log('\nALL PASS — proven Mac actions graduate into the vault via the measured spine and replay under governance');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
