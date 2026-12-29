import { auditSkillInstructions } from './skill-instruction-auditor.mjs';
import { verifiedFleetAbilities as _verifiedFleet } from './access-status.mjs';
const verifiedFleetAbilitiesFor = (state, dir) => _verifiedFleet(state, { dirs: [dir] }).verified;
// lib/method-request.mjs — a plain-language request, conducted through the method library on this
// device (local-brain methods, 2026-11-16). "Kingmaker, run the boat test" → the wake phrase is
// stripped (lib/voice.mjs splitWake), the task is matched to a method by the execution loop's own
// pick and coverage gate, a missing method is hunted from the configured source, the method's
// steps are conducted (its tool steps dispatched by the conductor's allowlisted vocabulary; its
// reason steps on the local model), its verify steps checked, and a user-visible report is built
// with the exact method, layer, model, step dispatch, checks, timings, memory and every network
// request. No hosted model is ever called here; an external inference call would be counted and
// reported, never hidden.
//
// Ability layers (access model, 2026-11-16), conducted in this order:
//   your abilities   <state>/abilities/methods       methods you wrote or acquired yourself; never gated
//   curated library  <state>/brain-library/methods   the local cache the method hunt fills
//   built-in         catalog/methods (bundled)       the runtime's own baseline methods
// An APPROVED external drive (lib/external-storage.mjs) adds its own stores to the same layers, in the same order
// (its store first within a layer, so the place writes go is the place reads win); a missing or read-only drive is
// reported per resource on every run, local abilities keep working, and nothing is fetched instead.
import { mkdtempSync, readFileSync, rmSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { ROLES, resolveStorage, storageLayers, writeTarget, copyStoreToDrive, driveRoleOf, driveWriter } from './external-storage.mjs';
import { join, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createExecutionLoop } from './execution-loop.mjs';
import { localModelTurn } from './local-turn.mjs';
import { resolvePaths } from './paths.mjs';
import { detectDevice, firstRunModelPlan, GRANITE_8GB } from './mac-profiles.mjs';
import { fileURLToPath } from 'node:url';
import { splitWake, DEFAULT_WAKE_PHRASES } from './voice.mjs';
import { createToolRunner, readToolRegistry } from './tool-runner.mjs';
import { localBlenderAssetAdmission } from './blender-asset-admission.mjs';
import { createPanelChannel, PROGRESS_PARSERS } from './tool-sessions.mjs';
import { runLaneLadder } from './lane-router.mjs';

export const LAYER_NAMES = Object.freeze(['your abilities', 'fleet abilities', 'curated library', 'built-in']);

export function abilityStores(state = resolvePaths().state) {
  return { user: join(state, 'abilities', 'methods'), fleet: join(state, 'fleet', 'abilities', 'methods'), library: join(state, 'brain-library', 'methods') };
}

/** Pure: "Kingmaker, run the boat test." → { addressed, command, task, imperative }. */
export function parseMethodRequest(text) {
  const { addressed, command } = splitWake(String(text ?? ''), DEFAULT_WAKE_PHRASES);
  const c = String(command).replace(/[.!?]+$/, '').trim();
  const m = /^(?:please\s+)?(?:run|do|start|perform|execute|conduct)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+)$/i.exec(c);
  return { addressed, command: c, task: m ? m[1].trim() : c, imperative: Boolean(m) };
}

const LOOPBACK = /^(127\.|localhost$|\[?::1\]?$)/;
const INFERENCE_PATH = /\/(api\/(chat|generate)|v1\/(chat\/completions|completions|messages|responses|systemone))\b/;

/** Count every fetch made while `fn` runs: host, method, and whether it is an inference call off this device. */
export async function withNetworkLedger(fn) {
  const ledger = { requests: [], external: 0, externalInference: 0, localInference: 0 };
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    const local = LOOPBACK.test(url.hostname);
    const inference = INFERENCE_PATH.test(url.pathname) && String(init.method ?? 'GET').toUpperCase() === 'POST';
    ledger.requests.push({ host: url.host, path: url.pathname, method: String(init.method ?? 'GET').toUpperCase(), local, inference });
    if (!local) ledger.external += 1;
    if (inference) { if (local) ledger.localInference += 1; else ledger.externalInference += 1; }
    return real(input, init);
  };
  try { return { value: await fn(), ledger }; } finally { globalThis.fetch = real; }
}

async function installedModels(base) {
  try { const r = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) }); return (await r.json()).models.map((m) => m.name); } catch { return []; }
}
async function loadedModels(base) {
  try { const r = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(3000) }); return (await r.json()).models.map((m) => ({ name: m.name, sizeGb: +(m.size / 2 ** 30).toFixed(2) })); } catch { return []; }
}

/**
 * A local brain for this profile: the layered method loop + the local reasoner. `remote` is the
 * method hunt's source options (false = never hunt). `model` pins the reasoner's model; otherwise
 * the loop's smallest-sufficient pick is used when the local runner has it, else the device plan's
 * starting brain — the substitution is recorded on every call, never silent.
 */
/** The curated library's source: KINGMAKER_LIBRARY_METHODS_URL, else <update host>/library, else null (unconfigured). */
export function curatedLibrarySource(state, env = process.env) {
  const explicit = String(env.KINGMAKER_LIBRARY_METHODS_URL ?? '').trim();
  if (explicit) return { baseUrl: explicit.replace(/\/+$/, ''), intelligencePath: '' };
  try { const u = JSON.parse(readFileSync(join(state, 'update.json'), 'utf8'))?.url; if (/^https:\/\//.test(u)) return { baseUrl: `${u.replace(/\/+$/, '')}/library`, intelligencePath: '' }; } catch { /* none */ }
  return null;
}
/** This install's stored membership entitlement for the curated library (host-signed ronin.entitlement/1), or null. */
export function libraryEntitlement(state) {
  try { const e = JSON.parse(readFileSync(join(state, 'entitlements', 'library.methods.json'), 'utf8')); return e?.payload && e?.sig ? e : null; } catch { return null; }
}

const NO_STORAGE = Object.freeze({ configured: false, drives: [], roles: {}, unavailable: [], notes: [], recovered: [] });

/** The curated-cache hunt, routed to an approved drive: refused when the drive is unavailable (nothing fetched, no
 *  internal duplicate made); otherwise the hunt files into a private staging store and the result is copied to the
 *  drive with verified writes. */
function driveHunt(hunt, target, state) {
  return async ({ request }) => {
    if (target.where === 'refused') return { status: 'missing', need: request, storage: 'unavailable', reason: target.reason };
    const stagingRoot = join(state, 'storage', 'staging'); mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(stagingRoot, 'hunt-'));
    try {
      const r = await hunt({ request, storeDir: staging });
      if (r?.status !== 'acquired') return r;
      const copy = await copyStoreToDrive({ from: staging, target });
      let log = ''; try { log = readFileSync(join(target.dir, 'acquired.jsonl'), 'utf8'); } catch { log = ''; }
      let add = ''; try { add = readFileSync(join(staging, 'acquired.jsonl'), 'utf8'); } catch { add = ''; }
      if (add) await driveWriter(target)(join(target.dir, 'acquired.jsonl'), log + add);
      return { ...r, storeDir: target.dir, drive: target.drive, copy };
    } finally { rmSync(staging, { recursive: true, force: true }); }
  };
}

export function createLocalBrain({ state = resolvePaths().state, remote = undefined, model = null, base = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434', methodHunt = undefined, entitlement = undefined, reasoner: injectedReasoner = null, auditLibraryInstructions = auditSkillInstructions, methodSelector = undefined, candidateRetriever = null, storage = undefined, signal = null, iterate = false } = {}) {
  const stores = abilityStores(state);
  // Approved external drives (none configured → nothing is discovered and nothing changes).
  const resolved = storage === undefined ? resolveStorage({ state }) : (storage ?? NO_STORAGE);
  const driveStores = storageLayers(resolved);
  const libraryTarget = writeTarget(resolved, 'library-cache', stores.library);
  const source = remote === undefined ? curatedLibrarySource(state) : remote;
  if (methodHunt === undefined) {
    methodHunt = async ({ request, storeDir }) => {
      if (!source) return { status: 'missing', need: request, reason: 'no curated-library source is configured on this install (KINGMAKER_LIBRARY_METHODS_URL or the update host) — nothing was fetched' };
      const { huntMethod } = await import('./weight-hunter.mjs');
      return huntMethod({ request, storeDir, remote: source, requireDeclaration: true, auditInstructions: auditLibraryInstructions, requireEntitlement: true, entitlement: entitlement === undefined ? () => libraryEntitlement(state) : entitlement });
    };
  }
  const calls = [];
  let installed = null, plan = null;
  const reasoner = async ({ preamble, prompt, model: picked, stepModel = null }) => {
    if (signal?.aborted) throw new Error('CANCELLED: the owner cancelled this run before this model step');
    installed ??= await installedModels(base);
    plan ??= firstRunModelPlan(detectDevice(), { installed, measurements: deviceMeasurements(state) });
    // A method step's own `model` wins (Open Jev front-gate, then Qwen). Omitted → pin, then the loop pick.
    let use = stepModel ?? model ?? picked;
    let why = stepModel ? 'the method step\'s model override' : model ? 'pinned for this run' : 'the loop\'s smallest-sufficient pick';
    if (!stepModel && !model && !installed.includes(use)) { why = `the pick ${picked} is not on this device's runner, so the device plan's starting brain is used`; use = plan.use?.tag ?? picked; }
    else if (stepModel && !installed.includes(stepModel)) { why = `the step model ${stepModel} is not on this device's runner, so the device plan's starting brain is used`; use = plan.use?.tag ?? stepModel; }
    const t0 = performance.now();
    const answer = await localModelTurn(use, prompt, { brief: preamble, temperature: 0 , base });
    calls.push({ model: use, picked, why, ms: Math.round(performance.now() - t0) });
    return answer;
  };
  // Jev routes the method pick (lib/open-jev.mjs). Default model: this device's local brain (measured 8/8 on the routing
  // check vs 3/8 for the CRM's 0.6b default); KINGMAKER_OPEN_JEV_MODEL overrides; KINGMAKER_OPEN_JEV=off disables.
  // Fixtures that inject a reasoner get no live Jev unless they pass a selector.
  if (methodSelector === undefined) {
    methodSelector = injectedReasoner || process.env.KINGMAKER_OPEN_JEV === 'off' ? null : async ({ request, candidates }) => {
      const { openJevChoose } = await import('./open-jev.mjs');
      installed ??= await installedModels(base);
      plan ??= firstRunModelPlan(detectDevice(), { installed, measurements: deviceMeasurements(state) });
      const t0 = performance.now();
      const r = await openJevChoose({ request, candidates, model: process.env.KINGMAKER_OPEN_JEV_MODEL || plan.use?.tag, endpoint: base });
      calls.push({ model: r.model, picked: r.model, why: 'Jev method route (one forward pass, logprobs)', ms: Math.round(performance.now() - t0), role: 'jev' });
      return r;
    };
  }
  if (typeof methodHunt === 'function' && libraryTarget.where !== 'internal') methodHunt = driveHunt(methodHunt, libraryTarget, state);
  // Iteration (iterate: true): a completed run files the method's next version into the store it came from — on an
  // approved drive through the verified writer, refused (STORAGE_UNAVAILABLE) when that drive is read-only; a built-in
  // method goes to the curated cache's write target (the drive's cache, refused when that drive is unavailable).
  const iteration = iterate ? {
    iterationStore: 'source',
    iterationFallbackStore: libraryTarget.dir ?? stores.library,
    iterationWriter: (dir) => {
      if (libraryTarget.where === 'refused' && dir === stores.library) throw new Error(`STORAGE_UNAVAILABLE: ${libraryTarget.reason}`);
      const r = driveRoleOf(resolved, dir);
      if (!r) return null;
      if (!r.writable) throw new Error(`STORAGE_UNAVAILABLE: ${ROLES[r.role].what} are on drive "${r.drive}": ${r.reason} — the iteration was not filed, and no second copy was made on this Mac`);
      return driveWriter({ root: r.root, maxFileBytes: r.maxFileBytes });
    },
  } : { iterationStore: null };
  // Verified-only fleet (execution-loop `fleetVerify`) is NOT switched on yet: an iterated fleet method's next version
  // no longer matches its owner receipt, and where it should be filed (user store vs fleet store) is an owner decision.
  // KINGMAKER_FLEET_VERIFIED_ONLY=1 opts in (tests); the honest status (lib/access-status.mjs) already reports unverified files.
  const fleetVerify = process.env.KINGMAKER_FLEET_VERIFIED_ONLY === '1' ? (dir) => verifiedFleetAbilitiesFor(state, dir) : null;
  const loop = createExecutionLoop({ fleetVerify, methodSelector, candidateRetriever, methodStore: stores.library, userMethodStore: [...driveStores.user, stores.user], fleetMethodStore: [...driveStores.fleet, stores.fleet], libraryMethodStores: driveStores.library, remote: source ?? false, reasoner: injectedReasoner ? async (call) => { if (signal?.aborted) throw new Error('CANCELLED: the owner cancelled this run before this model step'); const a = await injectedReasoner(call); calls.push({ model: call.model, picked: call.model, why: 'injected reasoner', ms: 0 }); return a; } : reasoner, methodHunt, ...iteration });
  return { loop, stores, calls, base, state, methodSelector, storage: resolved };
}

function driveOf(storage, dir) {
  if (!dir || !storage?.configured) return null;
  for (const r of Object.values(storage.roles ?? {})) if (r.dir && r.dir === dir) return r.drive;
  return null;
}

function stepDispatch(trace = []) {
  return trace.map((s) => ({ step: s.step ?? s.id, type: s.type, status: s.status, detail: String(s.detail ?? '').slice(0, 200) }));
}

/** Run one plain-language request end to end and build the user-visible report. */
/** The runner for user-selected tools: registry from <state>/abilities/tools.json; live output to onOutput. */
export function toolRunnerFor(state, { approve = null, onOutput = () => {}, signal = null, onSpawn = () => {} } = {}) {
  return createToolRunner({ registry: readToolRegistry(state), approve, onOutput, signal, onSpawn, paidAccess: (sku) => import('./paid-access.mjs').then((m) => m.createPaidAccess(state)(sku)) });
}

export async function handleMethodRequest(text, { brain, workDir, inputs = null, approve = null, onOutput = () => {}, methodHint = null, signal = null, onSpawn = () => {}, onStep = null } = {}) {
  const parsed = parseMethodRequest(text);
  const { loop } = brain;
  const t = { lookupMs: 0, huntMs: 0, executionMs: 0, totalMs: 0 };
  const orig = { conduct: loop.conductor.conduct, list: loop.conductor.listMethods };
  loop.conductor.conduct = async (...a) => { const s = performance.now(); try { return await orig.conduct(...a); } finally { t.executionMs += performance.now() - s; } };
  loop.conductor.listMethods = async (...a) => { const s = performance.now(); try { return await orig.list(...a); } finally { t.lookupMs += performance.now() - s; } };
  const rssBefore = process.memoryUsage().rss;
  const t0 = performance.now();
  const { value: run, ledger } = await withNetworkLedger(() => loop.run(parsed.task, { workDir, inputs: inputs ?? { prompt: parsed.task }, methodHint, onStep, blenderAssetAdmission: localBlenderAssetAdmission(brain.state), scultaMcpRunner: async args => {
    const { localScultaMcpBinding } = await import('./sculta-owner-binding.mjs');
    const binding = await localScultaMcpBinding(brain.state, approve);
    if(!binding)return false;
    await binding(args); return true;
  }, toolRunner: toolRunnerFor(brain.state, { approve, onOutput, signal, onSpawn }) }));
  t.totalMs = performance.now() - t0;
  Object.assign(loop.conductor, { conduct: orig.conduct, listMethods: orig.list });
  // Model calls made by child processes (daemons) — recorded by them in the job folder.
  let childCalls = [];
  try { childCalls = readFileSync(join(workDir, '.kingmaker-model-calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
  for (const c of childCalls) { const local = LOOPBACK.test(String(c.host).split(':')[0]); if (local) ledger.localInference += 1; else { ledger.externalInference += 1; ledger.external += 1; } }
  const huntPhase = run.trace.find((x) => x.phase === 'method-hunt');
  if (huntPhase?.result?.network) t.huntMs = null; // hunt timing is inside lookup; reported via its own network ledger
  const methods = await orig.list.call(loop.conductor);
  const chosen = methods.find((m) => m.id === run.picks?.method?.id) ?? null;
  const loaded = await loadedModels(brain.base);
  const report = {
    request: text, parsed,
    outcome: run.refused ? 'refused' : run.escalated ? 'escalated' : run.conduction?.status ?? 'unknown',
    method: chosen ? { id: chosen.id, version: chosen.version, title: chosen.title, layer: LAYER_NAMES[chosen.layer] ?? `layer ${chosen.layer}`, sha256: chosen.sha256, coverage: run.coverage?.score, store: chosen.store ?? null, drive: driveOf(brain.storage, chosen.store) } : null,
    storage: brain.storage?.configured ? { drives: brain.storage.drives.map((d) => ({ label: d.label, status: d.status, mountPoint: d.mountPoint, roles: d.roles })), unavailable: brain.storage.unavailable, notes: brain.storage.notes, recovered: brain.storage.recovered } : null,
    jev: run.picks?.method?.jev ?? null,
    retrieval: run.picks?.method?.retrieval ?? null,
    hunt: huntPhase ? { status: huntPhase.result?.status, detail: huntPhase.detail, network: huntPhase.result?.network } : null,
    model: brain.calls.at(-1) ?? null,
    ...(run.iteration ? { iteration: { id: run.iteration.id, fromVersion: run.iteration.fromVersion, toVersion: run.iteration.toVersion } }
      : run.trace?.some((x) => x.phase === 'iteration' && x.status === 'failed') ? { iteration: { failed: true } } : {}),
    steps: stepDispatch(run.conduction?.trace),
    checks: (run.conduction?.trace ?? []).filter((s) => s.type === 'verify' || s.type === 'guard' || s.type === 'replicate-blender' || s.type === 'repository-tool').map((s) => ({ step: s.step ?? s.id, status: s.status, detail: s.detail, objective: s.objective === true })),
    declared: run.conduction?.declared ?? [],
    toolRuns: Object.values(run.conduction?.outputs ?? {}).filter((v) => v && typeof v === 'object' && 'exitCode' in v && Array.isArray(v.lines)).map((v) => ({ path: v.path, argv: v.argv, exitCode: v.exitCode, ms: v.ms, lines: v.lines, ...(v.cancelled ? { cancelled: true, killed: v.killed ?? null } : {}) })),
    outputs: run.conduction?.outputs ?? null,
    failure: run.conduction && run.conduction.status !== 'completed' ? `${run.conduction.haltedAt ?? ''}: ${run.conduction.reason ?? ''}` : null,
    refusal: run.refused ? { reason: run.reason, unblock: run.unblock, closest: run.closest } : null,
    timings: { lookupMs: Math.round(t.lookupMs), executionMs: Math.round(t.executionMs), modelMs: brain.calls.reduce((a, c) => a + c.ms, 0), totalMs: Math.round(t.totalMs) },
    memory: { processRssMb: Math.round(process.memoryUsage().rss / 2 ** 20), processRssDeltaMb: Math.round((process.memoryUsage().rss - rssBefore) / 2 ** 20), modelsResident: loaded },
    modelCalls: { inProcess: brain.calls.length, childProcess: childCalls.length, childMs: childCalls.reduce((a, c) => a + (c.ms ?? 0), 0), childTokens: childCalls.reduce((a, c) => a + (c.evalTokens ?? 0) + (c.promptTokens ?? 0), 0), childHosts: [...new Set(childCalls.map((c) => c.host))], childModels: [...new Set(childCalls.map((c) => c.model))] },
    network: { requests: ledger.requests.length, external: ledger.external, localInference: ledger.localInference, externalInference: ledger.externalInference, detail: ledger.requests },
    workDir,
  };
  if (report.outcome === 'refused' && run.reason === 'no-method-coverage') report.subscribe = await subscribeLink(brain.state);
  report.lines = reportLines(report);
  return report;
}

export function reportLines(r) {
  const L = [];
  if (r.outcome === 'refused' && r.refusal.reason === 'no-method-coverage') {
    L.push(...missingMethodReply(r));
  } else if (r.outcome === 'refused') {
    L.push(`I could not run "${r.parsed.task}": ${r.refusal.reason}.`);
    L.push(`Needed: ${r.refusal.unblock}`);
  } else {
    L.push(`Task "${r.parsed.task}" → method ${r.method?.id} v${r.method?.version} from ${r.method?.layer}${r.method?.drive ? ` on drive "${r.method.drive}"` : ''} (coverage ${r.method?.coverage}, sha256 ${r.method?.sha256?.slice(0, 12)}…).`);
    if (r.hunt) L.push(`It was not on this device: ${r.hunt.detail}`);
    if (r.retrieval) L.push(r.retrieval.via === 'mempalace' ? `MemPalace retrieved: ${r.retrieval.ids.join(', ') || '(nothing)'} (engine /api/memory/retrieve).` : `MemPalace unavailable (${r.retrieval.error}); keyword order used.`);
    if (r.jev) L.push(r.jev.decided ? `Jev routed it: ${r.jev.none ? 'none of the candidates' : r.jev.id} (p=${Number(r.jev.confidence).toFixed(2)}, ${r.jev.model}, ${r.jev.ms} ms; probabilities ${JSON.stringify(r.jev.probabilities)}).` : `Jev did not decide (${r.jev.reason}); the keyword pick stands.`);
    if (r.model) L.push(`Local model: ${r.model.model} (${r.model.why}).`);
    for (const s of r.steps) L.push(`  ${s.status.padEnd(8)} ${String(s.step).padEnd(18)} ${s.type.padEnd(12)} ${s.detail}`);
    for (const t of r.toolRuns ?? []) {
      L.push(`Output of ${t.path} ${t.argv.join(' ')} (${t.cancelled ? 'STOPPED on cancel' : `exit ${t.exitCode}`}, ${t.ms} ms):`);
      for (const ln of t.lines.slice(0, 200)) L.push(`  ${ln.stream === 'stderr' ? '!' : '|'} ${ln.line}`);
    }
    if (r.outcome === 'cancelled') L.push(...cancelLines(r));
    else if (r.outcome !== 'completed' && r.failure) L.push(`Stopped: ${r.failure}`);
    L.push(`Checks: ${r.checks.length ? r.checks.map((c) => `${c.step} ${c.status}`).join(', ') : 'none declared by this method — the result is UNCHECKED'}.`);
    const lastRun = (r.toolRuns ?? []).at(-1);
    if (lastRun && !lastRun.lines.some((l) => l.stream === 'stdout' && l.line.trim())) L.push(`Note: ${lastRun.path.split('/').pop()} printed no output.`);
    L.push(r.outcome === 'cancelled' ? 'Outcome: NOT done (cancelled) — nothing was marked completed.'
      : r.outcome !== 'completed' ? `Outcome: NOT done (${r.outcome}).`
      : r.checks.some((c) => c.objective && c.status === 'executed') ? 'Outcome: done — the method\'s objective check passed.'
        : 'Outcome: ran, but the result is NOT verified — this method has no objective check; inspect the output above.');
    if (r.declared.length) L.push(`Not executed (declared): ${r.declared.map((d) => `${d.step} (${d.reason})`).join('; ')}.`);
  }
  for (const u of r.storage?.unavailable ?? []) L.push(`Unavailable: ${u.what} — ${u.reason}. Local abilities still work; nothing was fetched from a paid service instead.`);
  for (const n of r.storage?.notes ?? []) L.push(`Storage: ${n}.`);
  for (const x of r.storage?.recovered ?? []) L.push(`Storage recovery on drive "${x.drive}": ${x.outcome}${x.dest ? ` (${x.dest})` : ''}.`);
  L.push(`Time: lookup ${r.timings.lookupMs} ms, execution ${r.timings.executionMs} ms (model ${r.timings.modelMs} ms), end-to-end ${r.timings.totalMs} ms. Memory: process ${r.memory.processRssMb} MB; resident models ${r.memory.modelsResident.map((m) => `${m.name} ${m.sizeGb} GB`).join(', ') || 'none'}.`);
  L.push(`Model calls: ${r.modelCalls.inProcess} in Kingmaker + ${r.modelCalls.childProcess} by daemons (${r.modelCalls.childMs} ms, ${r.modelCalls.childTokens} tokens${r.modelCalls.childHosts.length ? `, via ${r.modelCalls.childHosts.join(', ')}` : ''}).`);
  if (r.iteration?.failed) L.push('Method iteration failed; the original method remains available.');
  else if (r.iteration) L.push(`Local method iteration: ${r.iteration.id} v${r.iteration.fromVersion} → v${r.iteration.toVersion}.`);
  L.push(`Network: ${r.network.requests} request(s) from Kingmaker, ${r.network.external} off-device; inference calls (all processes) local ${r.network.localInference}, external ${r.network.externalInference}.`);
  return L;
}

/** What a cancelled run had already done, and what the cancel stopped (process tree verified, not assumed, gone). */
export function cancelLines(r) {
  const c = r.cancel ?? {};
  const L = [`Cancelled by ${c.by === 'owner-voice' ? 'your verified voice' : 'you'}${c.duringStep ? ` during step ${c.duringStep}` : ''}.`];
  const ran = (r.steps ?? []).filter((s) => s.status === 'executed').map((s) => s.step);
  L.push(`Already ran before the cancel: ${ran.length ? ran.join(', ') : 'nothing'}.`);
  for (const t of (r.toolRuns ?? []).filter((x) => x.cancelled)) {
    const k = t.killed ?? {};
    L.push(`Stopped ${t.path.split('/').pop()} ${t.argv.join(' ')}: process tree killed (pids ${(k.pids ?? []).join(', ') || 'unknown'}); ${k.rootGone && !(k.stillAlive ?? []).length ? 'verified gone' : `STILL RUNNING: ${(k.stillAlive ?? []).join(', ')}`}.`);
  }
  const skipped = (r.steps ?? []).filter((s) => s.status !== 'executed' && s.step !== c.duringStep).map((s) => s.step);
  if (skipped.length) L.push(`Not run: ${skipped.join(', ')}.`);
  return L;
}

/**
 * The plain-language reply when no method covers a request (fresh-install experience, 2026-11-16). States the
 * miss plainly (no pretend completion), then offers both paths. The subscribe link appears only when one is
 * configured AND answered when checked; otherwise the reply says it is not configured. It never claims the
 * curated library holds this method unless the hunt actually checked the library.
 */
export function missingMethodReply(r) {
  const L = [`I don't have a method for "${r.parsed.task}" yet, so I haven't done it.`];
  const hunt = r.hunt?.status;
  if (hunt === 'no-remote-coverage') L.push("I checked Ronin's ready-made library with your membership, and it doesn't have one for this either.");
  else if (hunt === 'not-entitled') L.push("Ronin's ready-made library needs a membership, so I couldn't check whether it has one — I won't promise it does.");
  else if (hunt === 'missing') L.push(`I couldn't reach Ronin's ready-made library (${r.hunt?.detail?.replace(/^method hunt: missing — /, '') ?? 'unavailable'}).`);
  const link = r.subscribe?.url && r.subscribe.ok ? r.subscribe.url : null;
  L.push(link
    ? `If you'd like access to Ronin's ready-made methods and Scripture Armor, you can subscribe here: ${link}.`
    : `Access to Ronin's ready-made methods and Scripture Armor is a subscription, but the subscription link is not configured on this install${r.subscribe?.url ? ` (the configured link did not answer: ${r.subscribe.error})` : ''}.`);
  L.push(`Or I can help build a method for you. Point me at the idea or task you'd like to build: kingmaker method new "${r.parsed.task}"${' '}[--source <file>].`);
  return L;
}

/** The configured subscribe link (KINGMAKER_SUBSCRIBE_URL or <state>/subscription.json {url}), checked live. */
export async function subscribeLink(state, { env = process.env, timeoutMs = 4000 } = {}) {
  let url = String(env.KINGMAKER_SUBSCRIBE_URL ?? '').trim();
  if (!url) { try { url = String(JSON.parse(readFileSync(join(state, 'subscription.json'), 'utf8'))?.url ?? ''); } catch { url = ''; } }
  if (!url) return { url: null, ok: false };
  if (!/^https:\/\/[^\s]+$/.test(url)) return { url, ok: false, error: 'not an https URL' };
  try { const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) }); return { url, ok: res.ok, error: res.ok ? null : `HTTP ${res.status}` }; }
  catch (e) { return { url, ok: false, error: e.message }; }
}

/**
 * The bar's METHOD LANE (2026-11-16): the typed bar / voice turn chain hands a turn here when the request is addressed
 * to Kingmaker or imperative AND a method in the user's, fleet or curated-cache layer covers it (built-in catalog
 * methods never claim a bar turn, so ordinary chat routing is unchanged). Tool steps that are not read-only need the
 * owner's approval: the first turn stops and states the exact command; "yes, run it" approves THAT argv once, in the
 * same conversation, within 10 minutes. Every line of the report (and the tool's live output) is shown in the bar;
 * the full report is saved as kingmaker-report.json in the job folder.
 */
/** The steps of a method in the user/fleet/curated stores that will need approval: static argv where it can be known. */
/** A method's declared inputs (defaults), from the same stores approvalPlan reads; {} when not found. */
export async function methodSpecInputs(state, methodId) {
  const { parseMethodFile } = await import('./method-conductor.mjs');
  const stores = abilityStores(state);
  for (const dir of [stores.user, stores.fleet, stores.library]) {
    let idx; try { idx = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')); } catch { continue; }
    const d = idx.methods.find((m) => m.id === methodId); if (!d) continue;
    return parseMethodFile(readFileSync(join(dir, d.file), 'utf8')).inputs ?? {};
  }
  return {};
}
/** Explicit values for a method's NUMERIC inputs, read from the user's own words ("setpoint 19", "setpoint of 19",
 *  "19 setpoint"). Only declared inputs; nothing is guessed — absent values keep the method's default. */
export function inputsFromRequest(text, specInputs = {}) {
  const out = {};
  for (const [k, def] of Object.entries(specInputs)) {
    if (typeof def !== 'number') continue;
    const name = k.replace(/_/g, '[ _-]?');
    const m = new RegExp(`\\b${name}\\s*(?:of|to|at|=|:|is)?\\s*(-?\\d+(?:\\.\\d+)?)`, 'i').exec(text) ?? new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(?:°|degrees?)?\\s*${name}\\b`, 'i').exec(text);
    if (m) out[k] = Number(m[1]);
  }
  return out;
}
export async function approvalPlan(state, methodId, inputs = {}) {
  const { parseMethodFile } = await import('./method-conductor.mjs');
  const stores = abilityStores(state);
  for (const dir of [stores.user, stores.fleet, stores.library]) {
    let idx; try { idx = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')); } catch { continue; }
    const d = idx.methods.find((m) => m.id === methodId); if (!d) continue;
    const spec = parseMethodFile(readFileSync(join(dir, d.file), 'utf8'));
    const vals = { ...spec.inputs, ...inputs };
    const sub = (a) => String(a).replace(/\{\{inputs\.(\w+)\}\}/g, (_, k) => String(vals[k] ?? ''));
    return spec.steps.filter((st) => st.type === 'run-tool' && st.readOnly !== true).map((st) => {
      const dynamic = (st.args ?? []).some((a) => /\{\{(?!inputs\.)/.test(String(a)));
      return { step: st.id, tool: st.tool, args: dynamic ? null : (st.args ?? []).map(sub) };
    });
  }
  return [];
}

/**
 * The bar's METHOD LANE (2026-11-16): the typed bar turn chain hands a turn here when the request is addressed to
 * Kingmaker or imperative AND a method in the user's, fleet or curated-cache layer covers it (built-in catalog methods
 * never claim a bar turn, so ordinary chat routing is unchanged). PLAN-FIRST APPROVAL: before anything runs, the lane
 * lists every tool step that needs approval (exact argv where it is static; "arguments chosen at run time, shown live"
 * where the method plans them) and asks once. Nothing executes until "yes, run it"; then the method runs EXACTLY ONCE
 * with exactly those approvals. Everything shown in the bar is also saved as kingmaker-report.json in the job folder.
 */
/** Research sites the USER approved for method writing (<state>/abilities/research-origins.json: ["https://…"]).
 *  None → no research. Only https origins without credentials are accepted. */
/** Model measurements recorded on THIS device (<state>/models/device-measurements.json); {} when none. */
export function deviceMeasurements(state) {
  try { const j = JSON.parse(readFileSync(join(state, 'models', 'device-measurements.json'), 'utf8')); return j && typeof j === 'object' ? (j.models ?? {}) : {}; } catch { return {}; }
}
export function researchOrigins(state) {
  try {
    const list = JSON.parse(readFileSync(join(state, 'abilities', 'research-origins.json'), 'utf8'));
    return (Array.isArray(list) ? list : []).map((o) => { try { const u = new URL(String(o)); return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null; } catch { return null; } }).filter(Boolean).slice(0, 20);
  } catch { return []; }
}
/** Who may answer a plan or stop a run: the owner typing in the bar, or the owner's ATTESTED voice (the speaker gate
 *  matched AND a solvox2 token was minted for that exact text). Everyone else — unverified voice, the job inbox — can ask
 *  and hear the plan, never approve or cancel. */
export const DECISION_SOURCES = Object.freeze(['typed', 'owner-voice']);
export const LANE_SOURCES = Object.freeze(['typed', 'owner-voice', 'voice', 'job']);
const NOT_OWNER_LINE = {
  voice: 'Approving or cancelling a tool run by voice needs your verified voice. Say it again once your voice is recognized, or do it in the bar.',
  job: 'A job from the inbox can only propose. Approving or cancelling a tool run is the owner\'s word, typed in the bar or said in the owner\'s verified voice.',
};
/** The live-turn Oracle for a method run: pass only when the run completed AND at least one objective check
 *  actually executed (the same bar the panel uses for "completed" vs "unverified"). A run that is refused,
 *  escalated, unverified or cancelled fails, so the lane ladder may move up one lane. */
export function methodRunOracle({ result } = {}) {
  const objective = (Array.isArray(result?.checks) ? result.checks : []).filter((c) => c && c.objective === true && c.status === 'executed');
  if (result?.outcome === 'completed' && objective.length) return { pass: true, kind: 'method-objective-check', reason: `${objective.length} objective check(s) executed` };
  return { pass: false, kind: 'method-objective-check', reason: `outcome ${result?.outcome ?? 'unknown'}, ${objective.length} objective check(s) executed` };
}

/** The live-turn ladder (exported for tests). Local method run first; higher lanes (solomon, dispatch) exist only
 *  when the caller supplies their handler; a lane with no handler is skipped; a failed Oracle moves up one lane;
 *  an aborted signal never calls a higher lane. */
export async function runMethodTurnLadder({ request, localModel, laneHandlers = {}, log = () => {}, signal = null }) {
  const higher = Object.fromEntries(['solomon', 'dispatch'].filter((n) => typeof laneHandlers?.[n] === 'function').map((n) => [n, async (ctx) => (signal?.aborted ? null : laneHandlers[n](ctx))]));
  return await runLaneLadder({ request, lanes: ['local-model', ...Object.keys(higher)], handlers: { 'local-model': localModel, ...higher }, oracle: methodRunOracle, log });
}

export function createMethodLane({ state, show = () => {}, say = async () => {}, log = () => {}, panel = () => {}, deliver = () => {}, brainOptions = {}, cards = null, laneHandlers = {} } = {}) {
  const pending = new Map();
  let asked = 0, lane = null;
  const settle = (k) => { const p = pending.get(k); if (p) cards?.close(p.card); pending.delete(k); };
  /** Hold a plan for the owner: a spoken or typed yes, or the buttons on its own card (which answer only this plan). */
  const hold = (k, conv, p, title, body) => {
    settle(k); p.card = `method-${++asked}`; pending.set(k, p);
    cards?.open({ id: p.card, title, body, ttlMs: 600_000, answer: async (word) => { if (pending.get(k) === p) await lane.handle(word, conv, { source: 'typed', background: true }); } });
  };
  const active = new Map();   // conv key → the running method: { controller, panelId, methodId, current, done, cancel }
  const channel = createPanelChannel({ emit: panel });
  const key = (conv) => conv ?? 'bar';
  const YES = /^\s*(yes|yep|approve|approved|go ahead|run it|yes,? run it)\b/i, NO = /^\s*(no|cancel|don'?t|stop)\b/i;
  const CANCEL = /^\s*(stop|cancel|abort|halt)\b/i;
  const bare = (text) => parseMethodRequest(text).command;   // "Kingmaker, stop." → "stop"
  const runningFor = (k) => active.get(k) ?? (active.size === 1 ? [...active.values()][0] : null);
  const ownerOnly = async (source, action) => {
    if (DECISION_SOURCES.includes(source)) return null;
    const line = NOT_OWNER_LINE[source] ?? NOT_OWNER_LINE.job;
    await say(line); log('method_lane_refused', { source, action });
    return { status: 'refused-not-owner', action, source };
  };
  async function covering(text) {
    const parsed = parseMethodRequest(text);
    if (!parsed.addressed && !parsed.imperative) return null;
    const { scoreMethod, COVERAGE_MIN_RELEVANCE } = await import('./execution-loop.mjs');
    const brain = createLocalBrain({ state, remote: false, ...brainOptions });
    const methods = (await brain.loop.conductor.listMethods()).filter((m) => m.layer < LAYER_NAMES.indexOf('built-in'));
    const namedTest = /^(?:run|start)\s+(?:the\s+)?(.+?\s+test)[.?!]?$/i.exec(parsed.command);
    if (namedTest) {
      const normalize = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const name = normalize(namedTest[1]);
      const registered = methods.find((m) => [m.id, m.title].some((alias) => normalize(alias) === name)) ??
        methods.find((m) => m.id === `kingmaker-${name.replaceAll(' ', '-')}`);
      return registered ? { method: registered.id, layer: LAYER_NAMES[registered.layer], score: 1 } : null;
    }
    const ranked = methods.map((m) => ({ m, s: scoreMethod(m, parsed.task) })).sort((a, b) => b.s - a.s);
    // Jev routes the bar's plan-first pick too (same selector the loop uses); a confident "none" claims nothing.
    if (brain.methodSelector && ranked.length && (parsed.addressed || parsed.imperative)) {
      const pool = ranked.slice(0, 7);
      const jev = await brain.methodSelector({ request: parsed.task, candidates: pool.map((r) => ({ id: r.m.id, title: r.m.title, domain: r.m.domain })) }).catch((e) => ({ decided: false, reason: e.message }));
      if (jev?.decided && jev.none) { log('method_lane_jev', { none: true, p: jev.confidence }); return null; }
      if (jev?.decided && jev.id && jev.confidence >= 0.8) { const m = ranked.find((r) => r.m.id === jev.id); log('method_lane_jev', { id: jev.id, p: jev.confidence, model: jev.model }); return { method: jev.id, layer: LAYER_NAMES[m.m.layer], score: Math.max(m.s, COVERAGE_MIN_RELEVANCE), jev }; }
    }
    const best = ranked[0];
    return best && best.s >= COVERAGE_MIN_RELEVANCE ? { method: best.m.id, layer: LAYER_NAMES[best.m.layer], score: best.s } : null;
  }
  async function learnableAttachments(text) {
    const { attachmentsInText } = await import('./method-from-source.mjs');
    return attachmentsInText(text);
  }
  async function learn(text) {
    const M = await import('./method-from-source.mjs');
    const calls = [];
    const model = brainOptions.writerModel ?? process.env.KINGMAKER_METHOD_WRITER_MODEL ?? GRANITE_8GB;
    const complete = brainOptions.complete ?? M.ollamaComplete({ model, calls });
    const origins = researchOrigins(state);
    let research = null;
    if (origins.length) {
      const { createLocalLearningSearch } = await import('./learning-local-adapters.mjs');
      const search = brainOptions.search ?? createLocalLearningSearch({ approvedOrigins: origins });
      research = (args) => M.researchTechnique({ ...args, search, complete, fetchImpl: brainOptions.fetchImpl ?? fetch });
    }
    const panelId = `learn-${Date.now()}`;
    channel.update(panelId, { tool: 'method-writer', state: 'running', activity: 'reading the attachment' });
    log('method_lane_learn', { request: text.slice(0, 120), model, research: origins.length > 0 });
    let r;
    try { r = await M.learnFromAttachment({ state, text, complete, research, model, loopScript: fileURLToPath(new URL('./observe-act-loop.mjs', import.meta.url)), calls }); }
    catch (e) {
      channel.update(panelId, { state: 'failed', activity: String(e.message).slice(0, 120) });
      await say(`I could not write a method: ${String(e.message).slice(0, 160)}`); log('method_lane_learn_failed', { error: String(e.message).slice(0, 200) });
      return { status: 'failed', error: String(e.message) };
    }
    for (const n of r.notInterpreted ?? []) show(`  not interpreted: ${n.rel} — ${n.why}`);
    if (r.research) show(`  research: ${r.research.sources.length} source(s) kept, ${r.research.facts} quote-verified fact(s)`);
    show(`  model calls: ${calls.length} local, 0 external`);
    if (r.status === 'draft') {
      channel.update(panelId, { state: 'unverified', activity: 'draft written — checks required' });
      show(`Draft written: ${r.draftPath}`);
      await say('I wrote a draft method. It is not used yet: it needs its decision checks to pass first.');
    } else {
      channel.update(panelId, { state: 'failed', activity: 'draft rejected by validation' });
      for (const pr of r.problems ?? []) show(`  problem: ${pr}`);
      await say('I could not write a valid method from that attachment; the problems are listed above. Nothing was saved as usable.');
    }
    log('method_lane_learn_done', { status: r.status, draft: r.draftPath ?? null, problems: (r.problems ?? []).length, calls: calls.length });
    return r;
  }
  function run(request, methodId, plan, k, source, inputs = {}) {
    const workDir = join(state, 'tasks', `bar-${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(workDir, { recursive: true });
    const remaining = plan.map((p) => ({ ...p, used: false }));
    const approve = async ({ tool, args }) => {
      const hit = remaining.find((p) => !p.used && p.tool === tool && (p.args === null || JSON.stringify(p.args) === JSON.stringify(args)));
      if (hit) { hit.used = true; return true; }
      return false; // anything outside the approved plan is refused, never run
    };
    log('method_lane', { request: request.slice(0, 120), method: methodId, source });
    // Tool panel events (createPanelChannel → the bar's @@ghost toolPanel lines): live activity per tool, progress only
    // when the tool itself reports it, and the method's TRUE final state — never "completed" for an unverified, failed
    // or cancelled run.
    const panelId = `lane-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    const entry = { controller, panelId, methodId, current: null, cancel: null };
    active.set(k, entry);
    channel.update(panelId, { tool: methodId, state: 'running', activity: 'starting' });
    entry.done = (async () => {
      let localReport, localError = null;
      const localModel = async () => {
        try {
          localReport = await handleMethodRequest(request, { brain: createLocalBrain({ state, ...brainOptions, signal: controller.signal }), workDir, approve, methodHint: methodId, signal: controller.signal, ...(Object.keys(inputs).length ? { inputs: { prompt: parseMethodRequest(request).task, ...inputs } } : {}),
            // real step events from the conductor: the panel names the step being run ("step 2 of 5: render")
            onStep: (e) => { if (e?.phase === 'start' && Number.isInteger(e.index) && Number.isInteger(e.total)) channel.update(panelId, { phase: `step ${e.index} of ${e.total}: ${e.id ?? e.type}` }); }, // position as words only: the percentage stays the tool's own reading
            onSpawn: (x) => { entry.current = x; channel.update(panelId, { activity: `running ${x.tool} ${x.argv.join(' ')}`.slice(0, 160) }); },
            onOutput: (stream, line) => { show(`${stream === 'stderr' ? '!' : '|'} ${line}`); channel.update(panelId, { line: String(line), progress: PROGRESS_PARSERS.generic(String(line)) }); } });
        } catch (e) {
          if (!controller.signal.aborted) {
            channel.update(panelId, { state: 'failed', activity: String(e.message).slice(0, 160) });
            await say(`The method stopped with an error: ${String(e.message).slice(0, 160)}`); log('method_lane_error', { error: String(e.message).slice(0, 200) });
            localError = e; throw e;
          }
          localReport = { request, parsed: parseMethodRequest(request), outcome: 'cancelled', method: { id: methodId }, steps: [], checks: [], declared: [], toolRuns: [], storage: null, timings: { lookupMs: 0, executionMs: 0, modelMs: 0, totalMs: 0 }, memory: { processRssMb: Math.round(process.memoryUsage().rss / 2 ** 20), modelsResident: [] }, modelCalls: { inProcess: 0, childProcess: 0, childMs: 0, childTokens: 0, childHosts: [] }, network: { requests: 0, external: 0, localInference: 0, externalInference: 0 }, workDir, error: String(e.message) };
        }
        return localReport;
      };
      // The live turn runs the smallest lane first: the local method run, checked by a real Oracle (an objective check
      // of the method must have EXECUTED, not just have been declared). Only a failed Oracle moves up: the higher lanes
      // (solomon, dispatch) exist only when the caller supplies their handler; a lane with no handler is skipped.
      const ladder = await runMethodTurnLadder({ request, localModel, laneHandlers, log: (event, fields) => log(event, { method: methodId, ...fields }), signal: controller.signal });
      let report = ladder.ok && ladder.lane !== 'local-model' && ladder.result && Array.isArray(ladder.result.lines) ? ladder.result : localReport;
      if (!report) throw localError ?? new Error('no lane produced a report');
      report.lane = ladder.lane ?? 'local-model';
      report.ladder = ladder.attempts;
      if (controller.signal.aborted) {
        // The owner's cancel wins over whatever the conduction concluded: a cancelled run is never completed/unverified.
        const during = (report.steps ?? []).find((st) => st.status !== 'executed')?.step ?? null;
        report.outcome = 'cancelled';
        report.cancel = { by: entry.cancel?.source ?? 'typed', at: entry.cancel?.at ?? null, duringStep: during, stoppedTool: entry.current };
        report.lines = reportLines(report);
        const killed = (report.toolRuns ?? []).filter((t) => t.cancelled);
        const gone = killed.every((t) => t.killed?.rootGone && !(t.killed?.stillAlive ?? []).length);
        channel.update(panelId, { state: gone ? 'cancelled' : 'cancel-failed', activity: killed.length ? `cancelled — ${killed.map((t) => t.path.split('/').pop()).join(', ')} stopped${gone ? ', verified gone' : ', NOT verified gone'}` : 'cancelled — no tool was running' });
      } else if (report.lane && report.lane !== 'local-model') {
        channel.update(panelId, { state: 'completed', activity: `handled by ${report.lane}` });
      } else {
        const verified = report.checks?.some((c) => c.objective && c.status === 'executed');
        channel.update(panelId, { state: report.outcome !== 'completed' ? 'failed' : verified ? 'completed' : 'unverified', activity: report.lines.find((l) => /^Outcome:/.test(l)) ?? '' });
      }
      report.approvedPlan = plan;
      report.source = source;
      writeFileSync(join(workDir, 'kingmaker-report.json'), JSON.stringify(report, null, 2));
      const files = report.outcome === 'completed' ? readdirSync(workDir, { withFileTypes: true })
        .filter(item => item.isFile() && /\.(?:mp4|mov|png|jpeg|jpg|wav|mp3|pdf|docx|zip)$/i.test(item.name))
        .slice(0, 8).map(item => join(workDir, item.name)) : [];
      if (report.outcome === 'completed' && report.checks.some(
        check => check.objective && check.status === 'executed' && check.step === 'replicate'
      )) {
        const replay = report.outputs?.answer;
        if (replay?.verification?.ok === true) files.unshift(replay.artifactPath);
      }
      if (report.outcome === 'completed' && report.checks.some(check => check.objective && check.status === 'executed')) {
        const outputs = Object.values(report.outputs ?? {});
        const repoFiles = outputs.filter(value => value?.schema === 'kingmaker.repository-dock-invocation/1')
          .map(value => value.output);
        const pairedVideo = report.outputs?.video;
        if (pairedVideo?.verification?.ok === true) repoFiles.unshift(pairedVideo.artifactPath);
        for (const candidate of repoFiles) {
          try {
            const artifact = realpathSync(candidate);
            if (artifact.startsWith(realpathSync(workDir) + sep) && statSync(artifact).isFile()) files.unshift(artifact);
          } catch { /* The result must be a regular artifact under this run's work directory. */ }
        }
      }
      // A higher lane marked `delivered: true` already answered the user through this same session (the designated
      // control surface); do not show or say the answer a second time.
      const handledUpstream = report.lane !== 'local-model' && report.delivered === true;
      if (!handledUpstream) {
        if (files.length) deliver([...new Set(files)]);
        else for (const l of report.lines) show(l);
        await say(report.lines.find((l) => /^Outcome:/.test(l)) ?? report.lines[0]);
      }
      log(handledUpstream ? 'method_lane_escalated' : 'method_lane_done', { outcome: report.outcome, lane: report.lane, method: report.method?.id ?? null, source, report: join(workDir, 'kingmaker-report.json') });
      return report;
    })().finally(() => { if (active.get(k) === entry) active.delete(k); });
    return entry.done;
  }
  /** Stop the running method: abort → the tool runner kills the child's whole process tree and verifies it gone; the
   *  run's own report then says what had already run. Resolves with that report. */
  async function cancelRun(entry, source) {
    entry.cancel = { source, at: new Date().toISOString() };
    log('method_lane_cancel_running', { method: entry.methodId, source, pid: entry.current?.pid ?? null });
    entry.controller.abort();
    const report = await entry.done.catch(() => null);
    return { status: 'cancelled', report };
  }
  const start = (p, k, source, background) => {
    const done = run(p.text, p.methodId, p.plan, k, source, p.inputs ?? {});
    if (!background) return done;
    done.catch(() => {});
    return { status: 'started', method: p.methodId, done };
  };
  return lane = {
    isApproval: (text) => YES.test(bare(text)) || YES.test(String(text)),
    isCancel: (text) => CANCEL.test(bare(text)),
    /** The methods running now: [{ conv, method, panelId, tool, pid }]. */
    running: () => [...active.entries()].map(([conv, e]) => ({ conv, method: e.methodId, panelId: e.panelId, tool: e.current?.tool ?? null, pid: e.current?.pid ?? null })),
    async wants(text, conv) {
      const k = key(conv), b = bare(text);
      if (CANCEL.test(b) && runningFor(k)) return true;
      const p = pending.get(k);
      if (p && Date.now() - p.at < 600_000 && (YES.test(b) || NO.test(b))) return true;
      if (await covering(text)) return true;
      const parsed = parseMethodRequest(text);
      return Boolean((parsed.addressed || parsed.imperative) && (await learnableAttachments(text)).length);
    },
    /**
     * One turn, typed or spoken — the SAME lane either way. `source`: 'typed' (the owner at the bar), 'owner-voice'
     * (attested owner voice), 'voice' (unverified voice), 'job' (the job inbox). Only typed/owner-voice may approve,
     * decline or cancel. `background`: start an approved run and return at once ({status:'started', done}) so the
     * caller (the voice loop) stays free to hear "stop".
     */
    async handle(text, conv, { source = 'typed', background = false } = {}) {
      if (!LANE_SOURCES.includes(source)) source = 'job';
      const k = key(conv), b = bare(text); const p = pending.get(k);
      const runningNow = runningFor(k);
      if (CANCEL.test(b) && runningNow) return (await ownerOnly(source, 'cancel')) ?? cancelRun(runningNow, source);
      if (p && (YES.test(b) || NO.test(b))) {
        const refused = await ownerOnly(source, YES.test(b) ? 'approve' : 'decline');
        if (refused) return refused;   // the plan stays pending for the owner
        settle(k);
        if (NO.test(b)) { await say('Cancelled. Nothing was run.'); log('method_lane_cancel', { source }); return null; }
        if (p.kind === 'learn') return learn(p.text);
        return start(p, k, source, background);
      }
      const cover = await covering(text);
      if (!cover) {
        // No method covers it, but the user attached files: offer to WRITE one (nothing runs before "yes").
        const files = await learnableAttachments(text);
        if (!files.length) return null;
        const origins = researchOrigins(state);
        hold(k, conv, { kind: 'learn', text, at: Date.now() }, 'Write a new method?', `From ${files.length} attached file(s): ${files.map((f) => f.split('/').pop()).join(', ')}. Nothing in them runs while I write.`);
        show(`No method covers this yet. I can write one from ${files.length} attached file(s): ${files.map((f) => f.split('/').pop()).join(', ')}.`);
        show(`They are read as data — nothing in them runs while I write. ${origins.length ? `Research uses your local search and only these sites: ${origins.join(', ')}.` : 'No research sites are approved, so I will use only the attachment.'} The result is a DRAFT that is not used until its checks pass.`);
        await say('I don\'t have a method for this yet. Say "yes" to let me write one from the attachment, or "no".');
        return { status: 'awaiting-learn-approval', attachments: files };
      }
      const inputs = inputsFromRequest(text, await methodSpecInputs(state, cover.method));
      const plan = await approvalPlan(state, cover.method, inputs);
      if (!plan.length) return start({ text, methodId: cover.method, plan: [], inputs }, k, source, background);
      hold(k, conv, { text, methodId: cover.method, plan, inputs, at: Date.now() }, `Run ${cover.method} once?`, plan.map((x) => `${x.step}: ${x.tool} ${x.args ? x.args.join(' ') : '(arguments chosen at run time)'}`).join('\n'));
      if (Object.keys(inputs).length) show(`Values taken from your request: ${Object.entries(inputs).map(([a, b]) => `${a} = ${b}`).join(', ')}.`);
      show(`Method ${cover.method} (${cover.layer})${cover.jev ? ` — routed by Jev (p=${cover.jev.confidence.toFixed(2)}, ${cover.jev.model})` : ' — keyword pick'} will run these tools — nothing has run yet:`);
      for (const p2 of plan) show(`  ${p2.step}: ${p2.tool} ${p2.args ? p2.args.join(' ') : '(arguments chosen at run time; shown live before output)'}`);
      await say(`I'll use ${cover.method}. It needs your approval for ${plan.length} tool step(s), listed above. Say "yes, run it" to run it once, or "no".`);
      return { status: 'awaiting-approval', method: cover.method, plan };
    },
  };
}

/** Read-only discovery after the governed router reports an unsupported owner request. */
export async function discoverAcquisitionMethods(text, state, record) {
  const { lookupBundledSkill } = await import('./skill-library-declaration.mjs');
  const { scoreMethod, COVERAGE_MIN_RELEVANCE } = await import('./execution-loop.mjs');
  const library = await lookupBundledSkill(text);
  record('library', library);
  if (library.status === 'hit') return 'library-intake';

  const brain = createLocalBrain({ state, remote: false });
  const conductor = brain.loop.conductor;
  const methods = await conductor.listMethods();
  const match = methods.find(method => method.layer === LAYER_NAMES.indexOf('fleet abilities')
    && verifiedFleetAbilitiesFor(state, method.store).some(receipt => receipt.id === method.id)
    && scoreMethod(method, text) >= COVERAGE_MIN_RELEVANCE);
  record('fleet', {
    source: 'local fleet store',
    status: match ? 'hit' : 'miss',
    match: match?.id ?? null,
  });
  return match ? 'fleet-intake' : 'feasibility';
}
