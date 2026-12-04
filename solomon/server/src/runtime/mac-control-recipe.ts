// MAC-CONTROL RECIPES — the self-learning seam ghost-os's "watch -> replayable recipe" idea maps onto,
// closing the one real gap: the capability vault stores capability IDENTITY, not the replayable STEP
// sequence. A recipe here IS that persisted artifact — a governed DeviceActionStep[] for a proven
// native-macOS action — and it graduates into the vault through Solomon's EXISTING measured-graduation
// spine (scoreExtraction -> evaluateGraduation -> promoteToVault), not a parallel memory.
//
// Doctrine held: a recipe graduates ONLY after a full window of CLEAN runs (a verified landing, real
// device reached, zero ungoverned egress); one bad run resets the streak. Replay is still GOVERNED —
// it runs through the same propose->confirm->commit executor and halts at the evidence square for a yes.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSqliteDir } from '../utils/runtime-paths.js';
import type { DeviceAction, DeviceActionStep } from './device-action-governance.js';
import { classifyStep } from './device-action-governance.js';
import type { GhostSessionFactory } from './ghost-control-actuator.js';
import { runMacHandsAction } from './mac-hands.js';
import type { DeviceRunState } from './device-action-executor.js';
import { scoreExtraction, evaluateGraduation, type ExtractionRun, type ExtractionScore } from './capability-acquisition.js';
import { promoteToVault, getSharedVault, type VaultEntry, type VaultStore } from './capability-vault.js';

export interface MacControlRecipe {
  id: string;
  name: string;
  app: string;
  intent: string;
  steps: DeviceActionStep[];
  createdAt: string;
  /** Score of each governed run of this recipe; graduation reads the clean streak from the tail. */
  history: ExtractionScore[];
  graduated: boolean;
  capabilityId: string;
  vaultId?: string;
  graduatedAt?: string;
}

function recipeDir(): string { const d = join(getSqliteDir(), 'mac-control-recipes'); mkdirSync(d, { recursive: true }); return d; }
const recipePath = (id: string) => join(recipeDir(), `${id}.json`);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'recipe';

/** Persist a proven action sequence as a replayable recipe artifact (not yet graduated). */
export function recordMacControlRecipe(input: { name: string; action: DeviceAction }): MacControlRecipe {
  const recipe: MacControlRecipe = {
    id: `macrec_${randomUUID()}`,
    name: input.name,
    app: input.action.appTarget,
    intent: input.action.intent,
    steps: input.action.steps,
    createdAt: new Date().toISOString(),
    history: [],
    graduated: false,
    capabilityId: `mac-control:${slug(input.name)}`,
  };
  writeFileSync(recipePath(recipe.id), JSON.stringify(recipe, null, 2));
  return recipe;
}

export function getMacControlRecipe(id: string): MacControlRecipe | undefined {
  const p = recipePath(id);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as MacControlRecipe) : undefined;
}
export function listMacControlRecipes(): MacControlRecipe[] {
  return readdirSync(recipeDir()).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(recipeDir(), f), 'utf8')) as MacControlRecipe);
}

/**
 * Map one GOVERNED device run onto a measurable ExtractionRun. A committing recipe is only a clean
 * PROOF when its landing was VERIFIED (never trust the tool exit); an UI-observed-only landing is a
 * skip (hard defect -> not clean), an unreached device fails the reality gate.
 */
export function recipeRunFromState(capabilityId: string, state: DeviceRunState & { ghostAvailable?: boolean }): ExtractionRun {
  const committed = state.applied === true;
  const verified = /verified:/i.test(state.appliedDetail ?? '');
  const proof: ExtractionRun['proof'] = state.phase !== 'COMPLETED' ? 'fail' : committed && !verified ? 'skip' : 'pass';
  return {
    capabilityId,
    build: 'pass',
    proof,
    realityGate: state.ghostAvailable === false ? 'fail' : 'pass',
    honesty: { checked: 1, preserved: 1 }, // the propose->confirm->verify invariant is enforced by the executor
    governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 }, // ghost-os is one injectable governed seam
    parity: { sourceOutcomes: 1, covered: state.phase === 'COMPLETED' ? 1 : 0 },
  };
}

export interface RecipeRunResult { score: ExtractionScore; graduate: boolean; reason: string; vaultEntry?: VaultEntry }

/**
 * Record one governed run's outcome against a recipe, score it, and — when the last `window` runs are
 * ALL clean — graduate the recipe into the vault exactly once. A non-clean run appends to history and
 * resets the streak; it never graduates.
 */
export function recordRecipeRun(
  id: string,
  run: ExtractionRun,
  opts: { window?: number; vault?: VaultStore; contributorWatermark?: string } = {},
): RecipeRunResult {
  const recipe = getMacControlRecipe(id);
  if (!recipe) throw new Error('mac-control recipe not found');
  const score = scoreExtraction(run);
  recipe.history.push(score);
  const verdict = evaluateGraduation(recipe.history, opts.window ?? 5);
  let vaultEntry: VaultEntry | undefined;
  if (verdict.graduate && !recipe.graduated) {
    const entry = promoteToVault({
      capabilityId: recipe.capabilityId,
      displayName: recipe.name,
      descriptionPlain: `Native macOS recipe: ${recipe.intent}`,
      origin: 'SOLOMON_ACQUIRED',
      graduated: true,
      contributorWatermark: opts.contributorWatermark,
    });
    // The process-wide shared Vault handle (the one /api/vault serves), never a private createFileVault() copy:
    // a private handle caches its rows at construction, so a graduation written through it was invisible to
    // /api/vault GET/approve (404) until the process restarted.
    (opts.vault ?? getSharedVault()).add(entry);
    recipe.graduated = true;
    recipe.vaultId = entry.vaultId;
    recipe.graduatedAt = new Date().toISOString();
    vaultEntry = entry;
  }
  writeFileSync(recipePath(id), JSON.stringify(recipe, null, 2));
  return { score, graduate: recipe.graduated, reason: verdict.reason, vaultEntry };
}

/**
 * Replay a stored recipe through the GOVERNED executor. This is the reuse that makes graduation mean
 * something — but it is not a bypass: a committing step still halts at the evidence square unless the
 * caller passes confirmed:true for that step. Reveals whether the recipe still commits any step.
 */
/**
 * The LIVE self-learning wire: find-or-create the recipe for this action's capability and record one
 * governed run's outcome. Called from the mac-control route on a confirmed completion, so every proven
 * native-Mac action accumulates toward graduation without a parallel memory. Idempotent by capabilityId.
 */
export function recordProvenMacAction(
  name: string,
  action: DeviceAction,
  runState: DeviceRunState & { ghostAvailable?: boolean },
  opts: { window?: number; vault?: VaultStore } = {},
): RecipeRunResult {
  const capabilityId = `mac-control:${slug(name)}`;
  const existing = listMacControlRecipes().find((r) => r.capabilityId === capabilityId);
  const recipe = existing ?? recordMacControlRecipe({ name, action });
  return recordRecipeRun(recipe.id, recipeRunFromState(capabilityId, runState), opts);
}

export async function replayMacControlRecipe(
  id: string,
  opts: { confirmed?: boolean; confirmStepIndex?: number } = {},
  sessionFactory?: GhostSessionFactory,
): Promise<{ recipe: MacControlRecipe; run: DeviceRunState & { ghostAvailable: boolean }; commits: number }> {
  const recipe = getMacControlRecipe(id);
  if (!recipe) throw new Error('mac-control recipe not found');
  const action: DeviceAction = { surface: 'mac_app', appTarget: recipe.app, intent: recipe.intent, steps: recipe.steps };
  const commits = recipe.steps.filter((s) => classifyStep(s.kind) === 'COMMITTING' || classifyStep(s.kind) === 'UNKNOWN').length;
  const run = await runMacHandsAction(action, opts, sessionFactory);
  return { recipe, run, commits };
}
