// Tests for the reflex seat (lib/reflex-seat.mjs): the capped, non-evictable co-residency exception to the
// 8 GB profile's one-model rule. The plan is pure arithmetic over the profile + the decision registry (no
// number is hardcoded here that the tree doesn't carry); the keeper is exercised against a fake Ollama
// client — pin survival through worker churn, the pair-cap boundary, the never-evict rule, and the kill
// switch restoring the strict single slot. The engine env contract (lib/profile.mjs) is checked at the seam.
// Run: node tests/reflex-coresidency.test.mjs
import assert from 'node:assert/strict';
import { DecisionRouter, DECISION_MODEL_REGISTRY } from '../lib/decision-router.mjs';
import { PROFILES, GRANITE_8GB } from '../lib/mac-profiles.mjs';
import { createOllamaSeatClient, createReflexSeatKeeper, REFLEX_SEAT_CONTEXT, REFLEX_SEAT_OVERHEAD_GB, reflexPinEnabled, reflexSeatLine, reflexSeatPlan, registryDownloadGb } from '../lib/reflex-seat.mjs';
import { profileRuntimeEnv } from '../lib/profile.mjs';

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed += 1; console.log(`  ok - ${name}`); };

const P8 = PROFILES[8];
const PICK = DecisionRouter.pickModelForMac('8gb');   // the registry's own pick for the class — never assumed here
const SEAT_GB = Math.round((registryDownloadGb(PICK) + REFLEX_SEAT_OVERHEAD_GB) * 100) / 100;

/* ---------------- registry sizes ---------------- */
{
  ok('registry size parses MB', registryDownloadGb({ downloadSize: '812MB' }) === 0.812);
  ok('registry size parses a tilde GB estimate', registryDownloadGb({ downloadSize: '~450MB' }) === 0.45);
  ok('registry size parses GB', registryDownloadGb({ downloadSize: '4.5GB' }) === 4.5);
  ok('an unknown registry size parses to null', registryDownloadGb({ downloadSize: 'unknown' }) === null && registryDownloadGb({}) === null);
  ok('every registered model fitting 8gb has a plannable size', DECISION_MODEL_REGISTRY.filter((r) => r.fitsMacClass.includes('8gb')).every((r) => registryDownloadGb(r) !== null));
}

/* ---------------- kill switch ---------------- */
{
  ok('kill switch: KINGMAKER_REFLEX_PIN=off disables', !reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: 'off' } }));
  ok('kill switch: 0, false and no disable', !reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: '0' } }) && !reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: 'false' } }) && !reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: 'no' } }));
  ok('kill switch: config on:false disables', !reflexPinEnabled({ env: {}, config: { on: false } }) && !reflexPinEnabled({ env: {}, config: false }));
  ok('kill switch: env beats config', !reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: 'off' }, config: { on: true } }));
  ok('pin is on by default', reflexPinEnabled({ env: {} }) && reflexPinEnabled({ env: { KINGMAKER_REFLEX_PIN: 'on' } }));
}

/* ---------------- the plan, on the tree's own numbers ---------------- */
{
  const plan = reflexSeatPlan({ profile: P8, env: {} });
  ok('the 8 GB plan is active', plan.active);
  ok('the seat model is the registry pick for the class', plan.model === PICK.name);
  ok('the budget is the profile GPU wired budget', plan.budgetGb === P8.gpuBudgetGb && plan.budgetGb === 4.8);
  ok('the worker ceiling is the profile max resident size', plan.workerGb === P8.maxResidentGb);
  ok('the seat size is the registry size plus the measured runner allowance', plan.seatGb === SEAT_GB);
  ok('the seat cap is what the budget leaves beside a max-size worker', plan.seatCapGb === Math.round((P8.gpuBudgetGb - P8.maxResidentGb) * 100) / 100);
  ok('the seat fits its cap', plan.seatGb <= plan.seatCapGb);
  ok('the worst-case pair fits the budget: worker + seat <= 4.8 GiB', plan.pairGb === Math.round((plan.workerGb + plan.seatGb) * 100) / 100 && plan.pairGb <= plan.budgetGb);
  ok('the measured worker fits with room: Granite 2.5 GB (mac-profiles, measured at 4k) + seat <= budget', 2.5 + plan.seatGb <= plan.budgetGb);
  ok('the exception allows exactly one extra loaded model', plan.maxLoadedModels === P8.concurrent + 1 && plan.maxLoadedModels === 2);
  ok('the line names the seat, the pair and the budget', reflexSeatLine(plan).includes(plan.model) && reflexSeatLine(plan).includes(String(plan.pairGb)) && reflexSeatLine(plan).includes(String(plan.budgetGb)));
}
{
  // A registry pick too big for the cap never pins: the plan refuses on the profile's arithmetic.
  const big = reflexSeatPlan({ profile: P8, env: {}, pick: () => ({ name: 'huge', downloadSize: '9.5GB' }) });
  ok('an oversize pick is refused by the seat cap', !big.active && big.seatGb > big.seatCapGb && /leaves only/.test(big.reason));
  const unknown = reflexSeatPlan({ profile: P8, env: {}, pick: () => ({ name: 'mystery', downloadSize: 'unknown' }) });
  ok('an unknown-size pick is refused', !unknown.active && /no size/.test(unknown.reason));
  const none = reflexSeatPlan({ profile: P8, env: {}, pick: () => { throw new Error('none'); } });
  ok('no registered pick means no seat', !none.active && /no registered decision model/.test(none.reason));
  const notInstalled = reflexSeatPlan({ profile: P8, env: {}, installed: ['some/other-model:latest'] });
  ok('a seat is only planned for an installed model', !notInstalled.active && /not installed/.test(notInstalled.reason));
  const installed = reflexSeatPlan({ profile: P8, env: {}, installed: [`${PICK.name}:latest`] });
  ok('an installed pick (tag form) plans active', installed.active);
}
{
  // Larger profiles: reported, never changed. 16 GB and up load 2+ at once, so the single-slot exemption
  // does not apply and no profile there carries a measured wired budget in the tree.
  for (const cls of [16, 24, 32, 48, 64]) {
    const plan = reflexSeatPlan({ profile: PROFILES[cls], env: {} });
    ok(`the ${cls} GB profile is unchanged (no pin)`, !plan.active && plan.maxLoadedModels === PROFILES[cls].concurrent);
  }
  const off = reflexSeatPlan({ profile: P8, env: { KINGMAKER_REFLEX_PIN: 'off' } });
  ok('kill switch off: the plan is inactive and the single slot stands', !off.active && off.maxLoadedModels === 1 && /kill switch/.test(off.reason));
  ok('kill switch off: the line says the strict rule stands', /strict 1-model rule stands/.test(reflexSeatLine(off)));
}

/* ---------------- the keeper, against a fake Ollama ---------------- */
const fakeOllama = (initial = []) => {
  const loadedSet = new Set(initial); const calls = [];
  return {
    calls, loadedSet,
    async load(model, opts = {}) { calls.push(['load', model, opts]); loadedSet.add(model); },
    async unload(model) { calls.push(['unload', model]); loadedSet.delete(model); },
    async loaded() { return [...loadedSet]; },
  };
};
const plan8 = () => reflexSeatPlan({ profile: P8, env: {} });

{
  const client = fakeOllama();
  const keeper = createReflexSeatKeeper({ plan: plan8(), client });
  const pin = await keeper.pin();
  ok('pin loads the registry pick', pin.pinned && client.loadedSet.has(PICK.name));
  const pinCall = client.calls.find(([op, m]) => op === 'load' && m === PICK.name);
  ok('the seat loads pinned: keep_alive -1, never to expire', pinCall[2].keepAlive === -1);
  ok('the seat loads capped: the 2k seat context', pinCall[2].numCtx === REFLEX_SEAT_CONTEXT);
  // Worker churn: writer -> coder -> vision -> writer. The seat survives every cycle.
  ok('worker loads beside the seat', (await keeper.loadWorker(GRANITE_8GB, 2.5)).ok);
  ok('coder swap loads', (await keeper.loadWorker('coder-model', 1.3)).ok);
  ok('the outgoing worker was evicted by the swap', !client.loadedSet.has(GRANITE_8GB));
  ok('vision swap loads', (await keeper.loadWorker('vision-model', 2.2)).ok);
  ok('the seat survived every churn cycle', client.loadedSet.has(PICK.name) && client.loadedSet.size === 2);
  ok('no unload call ever named the seat', !client.calls.some(([op, m]) => op === 'unload' && m === PICK.name));
  const st = keeper.status();
  ok('status reports the pinned seat and the live pair vs budget', st.pinned && st.model === PICK.name && st.pairGb === Math.round((st.seatGb + 2.2) * 100) / 100 && st.budgetGb === P8.gpuBudgetGb && st.headroomGb > 0);
}
{
  const client = fakeOllama();
  const keeper = createReflexSeatKeeper({ plan: plan8(), client });
  await keeper.pin();
  await keeper.loadWorker(GRANITE_8GB, 2.5);
  const refused = await keeper.unload(PICK.name);
  ok('an explicit unload of the pinned seat is refused', refused.refused === true && /never evicts/.test(refused.reason));
  ok('the seat is still loaded after the refused unload', client.loadedSet.has(PICK.name));
  const gone = await keeper.unload(GRANITE_8GB);
  ok('a worker unload still works', gone.ok && !client.loadedSet.has(GRANITE_8GB));
}
{
  // The pair cap fires at the arithmetic boundary: exactly at the budget loads; a hair over is refused
  // before anything is loaded or unloaded.
  const plan = plan8();
  const client = fakeOllama();
  const keeper = createReflexSeatKeeper({ plan, client });
  await keeper.pin();
  const atCap = await keeper.loadWorker('at-cap-worker', plan.budgetGb - plan.seatGb);
  ok('a worker exactly filling the budget loads', atCap.ok && atCap.pairGb === plan.budgetGb);
  const callsBefore = client.calls.length;
  const over = await keeper.loadWorker('over-cap-worker', plan.budgetGb - plan.seatGb + 0.01);
  ok('a worker a hair over the budget is refused', over.refused === true && over.pairGb > over.budgetGb);
  ok('the refusal carries the arithmetic', /over this profile's/.test(over.reason) && over.reason.includes(PICK.name === 'x' ? '' : 'pinned reflex seat'));
  ok('a refused load touched nothing', client.calls.length === callsBefore && client.loadedSet.has('at-cap-worker') && !client.loadedSet.has('over-cap-worker'));
  const noSize = await keeper.loadWorker('unsized', Number.NaN).catch((e) => e);
  ok('a worker load must declare its size', noSize instanceof Error);
}
{
  // Kill switch: the keeper is the legacy single slot again — pinning is a no-op and a worker load evicts
  // the decision model, the exact contention this module exists to remove.
  const legacyPlan = reflexSeatPlan({ profile: P8, env: { KINGMAKER_REFLEX_PIN: 'off' } });
  const client = fakeOllama([PICK.name]);
  const keeper = createReflexSeatKeeper({ plan: legacyPlan, client });
  ok('kill switch: pin is a no-op', (await keeper.pin()).pinned === false && !client.calls.some(([op]) => op === 'load'));
  const r = await keeper.loadWorker(GRANITE_8GB, 2.5);
  ok('kill switch: the worker loads under the strict single slot', r.ok && client.loadedSet.has(GRANITE_8GB));
  ok('kill switch: the decision model is evicted, exactly as before', !client.loadedSet.has(PICK.name) && client.loadedSet.size === 1);
  ok('kill switch: status shows no pin and no extra slot', keeper.status().pinned === false && keeper.status().maxLoadedModels === 1);
}
{
  // The real client speaks Ollama's endpoints: an empty generate with keep_alive loads/unloads; /api/ps lists.
  const seen = [];
  const fetchImpl = async (url, opts = {}) => {
    seen.push([url, opts.body ? JSON.parse(opts.body) : null]);
    return { ok: true, json: async () => ({ models: [{ name: PICK.name }, { name: GRANITE_8GB }] }) };
  };
  const client = createOllamaSeatClient({ baseUrl: 'http://127.0.0.1:11434/', fetchImpl });
  await client.load(PICK.name, { keepAlive: -1, numCtx: REFLEX_SEAT_CONTEXT });
  ok('client load posts an empty generate with keep_alive and the seat context', seen[0][0].endsWith('/api/generate') && seen[0][1].keep_alive === -1 && seen[0][1].options.num_ctx === REFLEX_SEAT_CONTEXT && seen[0][1].model === PICK.name);
  await client.unload(PICK.name);
  ok('client unload posts keep_alive 0', seen[1][1].keep_alive === 0);
  ok('client lists resident models from /api/ps', (await client.loaded()).includes(GRANITE_8GB) && seen[2][0].endsWith('/api/ps'));
}

/* ---------------- the engine env contract (lib/profile.mjs) ---------------- */
{
  const on = profileRuntimeEnv([`${PICK.name}:latest`], 8, {});
  ok('env: 8 GB with the seat installed allows the pair', on.OLLAMA_MAX_LOADED_MODELS === '2');
  ok('env: the pinned seat is named for the engine', on.KINGMAKER_REFLEX_PINNED_MODEL === PICK.name);
  const off = profileRuntimeEnv([`${PICK.name}:latest`], 8, { KINGMAKER_REFLEX_PIN: 'off' });
  ok('env: kill switch restores the strict single slot, no pin named', off.OLLAMA_MAX_LOADED_MODELS === '1' && !('KINGMAKER_REFLEX_PINNED_MODEL' in off));
  const missing = profileRuntimeEnv([], 8, {});
  ok('env: no seat installed, no exception', missing.OLLAMA_MAX_LOADED_MODELS === '1' && !('KINGMAKER_REFLEX_PINNED_MODEL' in missing));
  const big = profileRuntimeEnv([`${PICK.name}:latest`], 16, {});
  ok('env: 16 GB keeps its own profile count, seat or not', big.OLLAMA_MAX_LOADED_MODELS === String(PROFILES[16].concurrent) && !('KINGMAKER_REFLEX_PINNED_MODEL' in big));
}

console.log(`\nreflex-coresidency: ${passed} passed`);
