// lib/method-conductor.mjs — the method conductor (owner item 15, 2026-11-05): the channel that turns
// Brain Library METHOD FILES into conducted action. The thesis of item 15: method files are the
// capability layer. Kingmaker establishes flagship capability by reading a method file and
// conducting the actions in that method file — the capability lives in the FILE (its inputs are
// the dials/thresholds, its steps are the procedure), not in this code. This conductor is the
// exact same baseline system on every install; a future capability update is a new or edited
// method file in catalog/methods/, streamed down and conducted. Training modules
// (catalog/training/, lib/module-reader.mjs) teach how to reason; method files script what to do.
//
// The conduction channel, end to end:
//   1. DISCOVER — through the Brain Library: the default index is brain-library's
//      METHODS_INDEX_URL (catalog/methods/index.json, schema kingmaker.methods/1), parsed by
//      brain-library's normalizeMethodsIndex. No catalog path is hardcoded here.
//   2. STREAM + DIGEST — the chosen method file's text is pulled through the library read path
//      (readText, injectable exactly like the module reader's) and digested: the fenced
//      ```kingmaker-method JSON block is parsed into { id, version, inputs, steps[] }.
//      A method file in the wild is markdown a human can read; the executable block is its
//      machine layer, and the prose mirror beside it must say the same thing.
//   3. CONDUCT — the steps run IN ORDER through the typed step vocabulary below, against a
//      caller-supplied workDir. Every step lands in a step-by-step execution TRACE.
//
// Step vocabulary (the ONLY actions a method file can conduct — an allowlist, fail-closed):
//   inspect        { path, into? }                      workDir-relative existence/kind/size, recorded
//   read-json      { path, into }                       parse a JSON file into a named store
//   read-json-dir  { path, into }                       parse every *.json in a dir into a record array (each record gains _file)
//   read-text      { path, into }                       read a text file into a named store
//   guard          { assert, else:{status, reason} }    precondition/disqualifier; a failed guard HALTS the conduction, nothing further runs
//   evaluate-signals { from, into, scoreInto, rules[] } declarative signal rules (see evaluateRule); fires signals + net score
//   band           { scoreFrom, into, statusInto, requiredInputs, bands, default, cap? }
//                                                       verdict banding; any required input null → verdict null, status 'dials-unset'
//   render         { path, template }                   substitute {{...}} placeholders, write a text file (creates parent dirs)
//   write-json     { path, value }                      substitute placeholders deep in `value`, write JSON
//   append-jsonl   { path, value }                      append one substituted JSON line
//   verify         { assertions[] }                     re-read files/stores and assert field/text facts; a failed assertion FAILS the conduction
//   check-tool     { command, candidates? }             locate a binary on PATH or at a candidate path (existence + executable bit; never runs it).
//                                                       TOOL STREAMING (2026-11-11): on a miss, the tool provider is consulted —
//                                                       when the Brain Library catalog carries the command as a STAGED tool, it is
//                                                       pulled, materialized and registered, and the check re-runs against the
//                                                       materialized binary (result via 'library'). A tool the catalog lacks, or
//                                                       one only declared-not-staged, leaves the miss exactly as it was.
//   declare        { action, reason }                   a step this run does NOT execute (needs a live server, a binary this node
//                                                       lacks, an owner's act...). Recorded in the trace as 'declared' — never faked.
//                                                       TOOL STREAMING: when the action's command is a tool THIS conduction pulled
//                                                       via check-tool, the step EXECUTES for real (the materialized binary, argv
//                                                       split, no shell, cwd = workDir) and the trace records the exit code and
//                                                       stdout — executing is the point of having pulled the tool. Commands never
//                                                       pulled keep the declared behavior, byte for byte.
//   note           { text }                             a trace note, substituted
//   reason         { preamble, prompt, into?, model? }  ONE local model pass. The caller supplies `reasoner`.
//                                                       A step may name `model` (Open Jev for triage/scoring/schema,
//                                                       then the Qwen reasoning model for deep analysis). Omitted →
//                                                       inputs.model, then the caller's default. Never a silent swap.
//   run-tool       { tool, args[], readOnly, into?, allowFailure? }  a USER-SELECTED tool via the caller's toolRunner
//                                                       (lib/tool-runner.mjs): registry-resolved, no shell, scrubbed env,
//                                                       streamed + redacted output, approval for non-readOnly. No runner →
//                                                       declared. A non-zero exit fails the conduction unless allowFailure.
//                                                       Hands of Horus (`hands-of-horus`) is the built-in scan-only
//                                                       exception: check-tool locates Peekaboo, run-tool relays a
//                                                       guarded prompt over the internal stdio pipe (no hub MCP
//                                                       registration) to Hermes Agent, OpenBot, or Scripture Armor.
// Any other step type is REFUSED (trace status 'refused', conduction halts): a method file can
// never smuggle in an action the baseline system does not already know how to conduct.
//
// Placeholders: {{inputs.<name>}}, {{method.id}} / {{method.version}}, and {{<store>.<field…>}}
// for any store a step filled (target, evidence, signals, score, verdict…). A placeholder that
// is the ENTIRE string resolves to the raw value (object/array/number); embedded placeholders
// stringify. All step paths resolve inside workDir — a path escaping workDir is refused.
//
// Interface (item 16's loop consumes exactly this):
//   const conductor = createMethodConductor();                    // or { indexUrl, readText } for tests/fixtures
//     // toolProvider: undefined → the default tool-streaming provider (lib/tool-streaming.mjs) — the live path;
//     // null → tool streaming off; an object → that provider (createToolStreamingProvider's shape).
//   await conductor.listMethods();
//     // → [{ id, title, domain, quality, version, stepCount, inputKeys }]   (digests every indexed file;
//     //    conductable methods only — readable records are never listed here)
//   await conductor.listSkipped();
//     // → [{ id, title, domain, file, sha256, reason }]   (the readable records: indexed payloads with no
//     //    executable block, each with the named reason it is skipped for conduction)
//   await conductor.conduct(idOrQuery, { workDir, inputs?, now?, traceFile? });
//     // idOrQuery: an exact method id, or a substring matched against id/title/domain (first match wins)
//     // inputs:   per-run overrides merged over the method file's own inputs (the file's values are the defaults)
//     // now:      injectable clock (ms epoch or Date) for date-sensitive rules (domain age, expiry windows)
//     // traceFile: optional workDir-relative path; the trace is also written there as JSON
//     // → {
//     //     method: { id, title, version, domain, file, sha256 },
//     //     status: 'completed' | 'incomplete' | 'halted' | 'failed',
//     //     haltedAt: <step id> | null, reason: <string> | null,
//     //     inputs: { …effective inputs after overrides… },
//     //     outputs: { <store name>: <value> },          // every store the steps filled (target, signals, score, verdict…)
//     //     declared: [ { step, action, reason } ],      // the steps recorded as declared-not-executed
//     //     skipped: [ { id, title, domain, file, sha256, reason } ],   // the library's readable records, enumerated
//     //     trace: [ { n, id, type, status, detail, result? } ]
//     //       status ∈ 'executed' | 'declared' | 'halted' | 'failed' | 'refused'
//     //   }
//   parseMethodFile(text) is exported pure for tests and tooling.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, accessSync, constants as fsConstants, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { workflowDescriptor } from './workflow-index.mjs';
import { METHODS_INDEX_URL, normalizeMethodsIndex } from './brain-library.mjs';
import { defaultToolProvider } from './tool-streaming.mjs';
import { requireFilmQuality } from './film-production.mjs';
import { minimalEnv } from './child-env.mjs';
import { HANDS_OF_HORUS_TOOL, createHandsOfHorusRunner, findHandsOfHorusBinary, isHandsOfHorusName, normalizeStepModel } from './hands-of-horus.mjs';

const defaultReadText = (loc) => readFile(loc, 'utf8');
const DAY_MS = 86_400_000;

/**
 * Pure: normalize a method file's declared weights requirement — the minimal task-requirement
 * signal (metered doctrine, owner 2026-11-14). A method file's executable block may carry
 * `weights: { role, minEvalShare?, capabilities? }`: the smallest-sufficient selector
 * (lib/execution-loop.mjs) reads it to pick the smallest base model the method's work requires.
 * Absent or malformed → null (the loop falls back to its lane default); fields are validated
 * here so a bad declaration degrades to the default instead of breaking conduction.
 */
export function normalizeWeightsRequirement(weights) {
  if (!weights || typeof weights !== 'object') return null;
  const out = {};
  if (typeof weights.role === 'string' && weights.role) out.role = weights.role;
  if (Number.isFinite(weights.minEvalShare)) out.minEvalShare = Math.min(1, Math.max(0, weights.minEvalShare));
  if (Array.isArray(weights.capabilities)) {
    const caps = weights.capabilities.filter((c) => typeof c === 'string' && c);
    if (caps.length) out.capabilities = caps;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The named receipt for a READABLE record: an indexed payload that carries no executable
 * block. Since the corpus mixes conductable method files with readable intelligence in one
 * methods index (the CRM seed records in kingmaker-tools carry no blocks, by design), library
 * load TOLERATES the readable records — they are indexed, listed (listSkipped), enumerated on
 * every conduction report, and refused by name if a caller tries to conduct one — while a file
 * that DOES open a ```kingmaker-method fence is parsed exactly as strictly as ever: an invalid
 * or malformed block is a hard failure of the load, never a silent skip (S3 closure, route (a),
 * owner order 2026-11-14).
 */
export const READABLE_RECORD_REASON = 'carries no ```kingmaker-method block — a readable record: indexed and listed, never conducted';

/** True exactly when parseMethodFile would find a block to parse: the fence opening line. */
const hasMethodBlock = (text) => /```kingmaker-method\r?\n/.test(String(text));

/** Pure: extract + parse the executable block of a method file's markdown text. */
export function parseMethodFile(text) {
  const m = /```kingmaker-method\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/m.exec(String(text));
  if (!m) throw new Error('method-conductor: method file carries no ```kingmaker-method block');
  let spec;
  try { spec = JSON.parse(m[1]); } catch (e) { throw new Error(`method-conductor: executable block is not valid JSON (${e.message})`); }
  if (!spec.id || !Array.isArray(spec.steps) || spec.steps.some((s) => !s.id || !s.type)) {
    throw new Error(`method-conductor: executable block is malformed (id=${spec?.id ?? '?'}) — every step needs an id and a type`);
  }
  return { id: spec.id, version: spec.version ?? '0', title: spec.title ?? spec.id, domain: spec.domain ?? null, kind: spec.kind ?? null, inputs: spec.inputs ?? {}, inputSchema: spec.inputSchema ?? null, workflow: workflowDescriptor(spec.workflow), steps: spec.steps, requiresFetchedDetails: spec.requiresFetchedDetails === true, weights: normalizeWeightsRequirement(spec.weights), tool: spec.tool && typeof spec.tool === 'object' && typeof spec.tool.name === 'string' ? { name: spec.tool.name, path: spec.tool.path ?? null, version: spec.tool.version ?? null } : null };
}

const getPath = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const resolveRef = (ref, ctx) => (ref && typeof ref === 'object' && 'input' in ref ? ctx.inputs[ref.input] : ref && typeof ref === 'object' && 'value' in ref ? ref.value : ref);

function substitute(value, ctx) {
  if (typeof value === 'string') {
    const whole = /^\{\{([^}]+)\}\}$/['exec'](value.trim());
    if (whole) { const v = getPath(ctx, whole[1].trim()); return v === undefined ? value : v; }
    return value.replace(/\{\{([^}]+)\}\}/g, (_, p) => { const v = getPath(ctx, p.trim()); return v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); });
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, ctx));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, ctx)]));
  return value;
}

/** One signal-rule condition against one record (or the whole set, for aggregates). */
function evalCondition(cond, record, allRecords, ctx, now) {
  if (cond.aggregate === 'verifiedShare') {
    const ok = allRecords.filter((r) => r.ok === true);
    if (!ok.length) return false;
    const share = ok.filter((r) => r.verified === true).length / ok.length;
    if ('gte' in cond) return share >= resolveRef(cond.gte, ctx);
    if ('lt' in cond) return share < resolveRef(cond.lt, ctx);
    return false;
  }
  if (cond.other) {
    const o = cond.other;
    return allRecords.some((r) => r.source === o.source && r.ok === true && compare(getPath(r, o.field), o, ctx));
  }
  const v = record ? getPath(record, cond.field) : undefined;
  return compare(v, cond, ctx, now) || condSpecial(v, cond, ctx, now);
}
function compare(v, cond, ctx, now) {
  if ('equals' in cond) return v === resolveRef(cond.equals, ctx);
  if ('exists' in cond) return (v !== undefined && v !== null) === cond.exists;
  if ('gte' in cond) return typeof v === 'number' && v >= resolveRef(cond.gte, ctx);
  if ('gt' in cond) return typeof v === 'number' && v > resolveRef(cond.gt, ctx);
  if ('lte' in cond) return typeof v === 'number' && v <= resolveRef(cond.lte, ctx);
  if ('lt' in cond) return typeof v === 'number' && v < resolveRef(cond.lt, ctx);
  return false;
}
function condSpecial(v, cond, ctx, now) {
  if ('containsAny' in cond) return typeof v === 'string' && cond.containsAny.some((n) => v.toLowerCase().includes(String(n).toLowerCase()));
  if ('ageDaysGte' in cond || 'ageDaysLt' in cond) {
    const t = Date.parse(v); if (!Number.isFinite(t)) return false;
    const age = (now - t) / DAY_MS;
    return 'ageDaysGte' in cond ? age >= resolveRef(cond.ageDaysGte, ctx) : age < resolveRef(cond.ageDaysLt, ctx);
  }
  if ('withinDays' in cond) { const t = Date.parse(v); if (!Number.isFinite(t)) return false; const d = (t - now) / DAY_MS; return d >= 0 && d <= resolveRef(cond.withinDays, ctx); }
  if ('anyItem' in cond) return Array.isArray(v) && v.some((it) => compare(getPath(it, cond.anyItem.itemField) ?? it?.[cond.anyItem.itemField], cond.anyItem, ctx));
  if ('allItems' in cond) return Array.isArray(v) && v.length > 0 && v.every((it) => compare(it?.[cond.allItems.itemField], cond.allItems, ctx));
  return false;
}

/** Pure-ish: fire the declarative signal rules over a record set. Raise rules read verified ok records only. */
export function evaluateSignals(records, rules, ctx, now) {
  const signals = [];
  let score = 0;
  for (const rule of rules) {
    let fired = null;
    if (rule.source === '*') {
      if ((rule.when ?? []).every((c) => evalCondition(c, null, records, ctx, now))) fired = { file: null };
    } else {
      for (const r of records) {
        if (r.source !== rule.source || r.ok !== true) continue;
        if (rule.direction === 'raise' && r.verified !== true) continue; // unverified evidence raises nothing, ever
        if ((rule.when ?? []).every((c) => evalCondition(c, r, records, ctx, now))) { fired = { file: r._file ?? null }; break; }
      }
    }
    if (fired) { signals.push({ signal: rule.signal, direction: rule.direction, evidenceFile: fired.file }); score += rule.direction === 'raise' ? 1 : -1; }
  }
  return { signals, score };
}

function findOnPath(command, candidates, ctx) {
  const tried = [];
  for (const c of candidates ?? []) {
    const p = substitute(c, ctx);
    if (typeof p !== 'string' || !p) continue;
    tried.push(p);
    try { accessSync(p, fsConstants.X_OK); return { found: true, path: p, via: 'candidate' }; } catch { /* next */ }
  }
  for (const dir of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const p = join(dir, command);
    try { accessSync(p, fsConstants.X_OK); return { found: true, path: p, via: 'PATH' }; } catch { /* next */ }
  }
  return { found: false, path: null, via: null, candidatesTried: tried };
}

export function createMethodConductor({ indexUrl = METHODS_INDEX_URL, readText = defaultReadText, toolProvider = undefined, handsRunner = undefined } = {}) {
  let cache = null; // [{ descriptor, loc, spec, text }]
  // The tool-streaming provider (lib/tool-streaming.mjs): `undefined` builds the default
  // provider — the live path, and the reason lib/execution-loop.mjs's no-arg conductor
  // carries tool streaming in production. `null` disables it (pre-streaming behavior,
  // exactly). A caller may inject its own provider (fixtures, alternate state dirs).
  let providerP = null;
  const getProvider = () => {
    if (toolProvider !== undefined) return toolProvider;
    providerP ??= Promise.resolve().then(() => { try { return defaultToolProvider(); } catch { return null; } });
    return providerP;
  };
  // Built-in Hands of Horus runner: `undefined` uses the live Peekaboo stdio pipe; `null` disables
  // the built-in (run-tool then needs a caller toolRunner, as before); a function is a fixture.
  const getHandsRunner = () => {
    if (handsRunner !== undefined) return handsRunner;
    return createHandsOfHorusRunner();
  };

  async function loadLibrary() {
    if (cache) return cache;
    const descriptors = normalizeMethodsIndex(JSON.parse(await readText(indexUrl)));
    const methods = [];
    for (const d of descriptors) {
      const loc = new URL(d.file, indexUrl);
      const text = await readText(loc); // the library read path — the file is streamed, never a hardcoded path
      const sha256 = createHash('sha256').update(text).digest('hex');
      // Tolerance is keyed on the ABSENCE of the fence, nothing else: a payload with no
      // executable block is a readable record (spec null, named skip reason); a payload that
      // opens the fence goes through parseMethodFile untouched, and its errors still throw.
      if (!hasMethodBlock(text)) {
        methods.push({ descriptor: d, loc, text, spec: null, skipReason: READABLE_RECORD_REASON, sha256 });
        continue;
      }
      methods.push({ descriptor: d, loc, text, spec: parseMethodFile(text), skipReason: null, sha256 });
    }
    cache = methods;
    return methods;
  }

  const skippedOf = (methods) => methods.filter((m) => !m.spec).map((m) => ({
    id: m.descriptor.id, title: m.descriptor.title, domain: m.descriptor.domain, file: m.descriptor.file, sha256: m.sha256, reason: m.skipReason,
  }));

  /**
   * The readable records in the library: indexed payloads with no executable block. They are
   * part of the census — listed here with the named reason each was skipped for conduction —
   * and they never enter listMethods() or the pick, so no consumer can mistake one for a
   * conductable method.
   */
  async function listSkipped() {
    return skippedOf(await loadLibrary());
  }

  /** Discovery + digest of every indexed CONDUCTABLE method file (inputs/steps metadata; this DOES read the files). Readable records are listed by listSkipped(), never here. */
  async function listMethods() {
    const methods = await loadLibrary();
    return methods.filter((m) => m.spec).map((m) => ({
      id: m.spec.id, title: m.spec.title, domain: m.spec.domain, kind: m.spec.kind ?? null, quality: m.descriptor.quality,
      version: m.spec.version, sha256: m.sha256, stepCount: m.spec.steps.length, inputKeys: Object.keys(m.spec.inputs), inputSchema: m.spec.inputSchema, workflow: m.spec.workflow,
      // A method file may declare `requiresFetchedDetails: true` in its executable block: it cannot
      // run without the details the execution loop's fetch leg loads, and the loop's no-guessing
      // gate (lib/execution-loop.mjs, item 17) halts it rather than let it proceed on invented ones.
      requiresFetchedDetails: m.spec.requiresFetchedDetails === true,
      // The method's declared weights requirement (`weights: { role, minEvalShare?, capabilities? }`
      // in the executable block): the execution loop's smallest-sufficient selector reads it as the
      // task requirement for the run. Null when the method declares none (the loop's lane default).
      weights: m.spec.weights ?? null,
      // A tool method's tool (lib/tool-discovery.mjs): the pick treats naming it as decisive intent.
      tool: m.spec.tool?.name ?? null,
      source: m.loc.href,
      sha256: m.sha256,
    }));
  }

  function pickMethod(methods, idOrQuery) {
    const q = String(idOrQuery ?? '').toLowerCase();
    const conductable = methods.filter((m) => m.spec);
    return conductable.find((m) => m.spec.id.toLowerCase() === q)
      ?? conductable.find((m) => m.spec.id.toLowerCase().includes(q) || m.spec.title.toLowerCase().includes(q) || String(m.spec.domain ?? '').toLowerCase() === q);
  }

  /** The same match over the readable records — used only to refuse a conduction by name. */
  function pickSkipped(methods, idOrQuery) {
    const q = String(idOrQuery ?? '').toLowerCase();
    const skipped = methods.filter((m) => !m.spec);
    return skipped.find((m) => m.descriptor.id.toLowerCase() === q)
      ?? skipped.find((m) => m.descriptor.id.toLowerCase().includes(q) || m.descriptor.title.toLowerCase().includes(q) || String(m.descriptor.domain ?? '').toLowerCase() === q);
  }

  /**
   * Conduct one method file end to end against `workDir`. See the header for the full contract.
   * The conduction never throws for a method-level problem (missing file, failed guard, bad
   * assertion): it halts/fails with the step named in the trace. It throws only when the method
   * itself cannot be found in the library, or when the query names a readable record — refused
   * by name with its skip receipt (see READABLE_RECORD_REASON).
   */
  async function conduct(idOrQuery, { workDir, inputs: overrides = {}, now = Date.now(), traceFile = null, reasoner = null, filmProducer = null, filmQualityTarget = 'procedural-proof', toolRunner = null, onStep = null, blenderAssetAdmission = null, scultaMcpRunner = null } = {}) {
    if (!workDir) throw new Error('method-conductor: conduct() needs a workDir — method steps act inside it and nowhere else');
    const methods = await loadLibrary();
    const method = pickMethod(methods, idOrQuery);
    if (!method) {
      // A query that matches only a readable record is refused BY NAME with its skip receipt —
      // the record is in the library, it is simply not conductable — never a bare "not found".
      const skippedHit = pickSkipped(methods, idOrQuery);
      if (skippedHit) throw new Error(`method-conductor: "${skippedHit.descriptor.id}" is not conductable — it ${skippedHit.skipReason}`);
      throw new Error(`method-conductor: no method in the library matches "${idOrQuery}"`);
    }
    const spec = method.spec;
    const inputs = { ...spec.inputs, ...overrides };
    const nowMs = now instanceof Date ? now.getTime() : now;
    // The workDir's REAL path is the containment root (pen-test F1): if the workDir itself
    // is reached through a symlink, containment is judged against where it actually is.
    let root = resolve(workDir);
    try { root = realpathSync(root); } catch { /* a not-yet-existing workDir keeps its lexical path */ }
    const ctx = { inputs, method: { id: spec.id, version: spec.version, title: spec.title, domain: spec.domain } };
    const outputs = {};
    const trace = [];
    const declared = [];
    // Tools THIS conduction pulled from the library (command → ensureTool result):
    // the declare branch executes an action whose command was pulled here, and only those.
    const streamedTools = new Map();
    let status = 'completed', haltedAt = null, reason = null;

    // Containment is judged on the REAL path (pen-test F1): the lexical check alone let a
    // symlink inside the workDir smuggle reads/writes outside it. Resolve the nearest
    // existing ancestor (the target itself when it exists; for a write, the parent chain
    // of a not-yet-created file), re-attach any not-yet-existing tail, and refuse when the
    // resolved path lands outside the real workDir — a symlink whose target escapes is
    // refused exactly like a `../` escape. Symlinks resolving INSIDE the workDir stay legal.
    const inWorkDir = (p) => {
      const abs = resolve(root, p);
      if (abs !== root && !abs.startsWith(root + sep)) throw new Error(`path "${p}" escapes the workDir`);
      let cur = abs;
      const tail = [];
      for (;;) {
        let st = null;
        try { st = lstatSync(cur); } catch { /* cur does not exist yet — walk to its parent */ }
        if (!st) {
          const parent = dirname(cur);
          if (parent === cur) throw new Error(`path "${p}" escapes the workDir`);
          tail.unshift(basename(cur));
          cur = parent;
          continue;
        }
        let real;
        try { real = realpathSync(cur); } catch {
          // A dangling symlink: judge it by where its target points, never by its name.
          if (!st.isSymbolicLink()) throw new Error(`path "${p}" escapes the workDir`);
          real = resolve(dirname(cur), readlinkSync(cur));
          if (real !== root && !real.startsWith(root + sep)) throw new Error(`path "${p}" escapes the workDir`);
        }
        const resolved = tail.length ? join(real, ...tail) : real;
        if (resolved !== root && !resolved.startsWith(root + sep)) throw new Error(`path "${p}" escapes the workDir`);
        return resolved;
      }
    };
    const setStore = (name, value) => { if (name) { ctx[name] = value; outputs[name] = value; } };

    const stepTotal = spec.steps.length;
    // onStep: REAL step events for progress displays (started / finished, with the step's own index and total).
    const tell = (e) => { if (typeof onStep === 'function') { try { onStep(e); } catch { /* a display never breaks a run */ } } };
    for (const step of spec.steps) {
      const entry = { n: step.n ?? trace.length + 1, id: step.id, type: step.type, status: 'executed', detail: '' };
      trace.push(entry);
      tell({ phase: 'start', index: trace.length, total: stepTotal, id: step.id, type: step.type });
      try {
        switch (step.type) {
          case 'inspect': {
            const rel = substitute(step.path, ctx);
            let result;
            try { const st = await stat(inWorkDir(rel)); result = { path: rel, exists: true, kind: st.isDirectory() ? 'dir' : 'file', size: st.size }; }
            catch { result = { path: rel, exists: false }; }
            entry.result = result; entry.detail = `inspected ${rel}: ${result.exists ? result.kind : 'absent'}`;
            setStore(step.into, result);
            break;
          }
          case 'read-json': {
            const rel = substitute(step.path, ctx);
            const data = JSON.parse(await readFile(inWorkDir(rel), 'utf8'));
            setStore(step.into, data); entry.detail = `read ${rel}`; entry.result = { path: rel };
            break;
          }
          case 'read-text': {
            const rel = substitute(step.path, ctx);
            const data = await readFile(inWorkDir(rel), 'utf8');
            setStore(step.into, data); entry.detail = `read ${rel} (${data.length} chars)`; entry.result = { path: rel, chars: data.length };
            break;
          }
          case 'read-json-dir': {
            const rel = substitute(step.path, ctx);
            const files = (await readdir(inWorkDir(rel))).filter((f) => f.endsWith('.json')).sort();
            const records = [];
            for (const f of files) { try { records.push({ ...JSON.parse(await readFile(inWorkDir(join(rel, f)), 'utf8')), _file: f }); } catch { /* a malformed record is skipped, never counted — the source method's rule */ } }
            setStore(step.into, records); entry.detail = `read ${records.length} record(s) from ${rel}`; entry.result = { path: rel, records: records.length, files };
            break;
          }
          case 'guard': {
            const a = step.assert ?? {};
            let ok = false, what = '';
            if (a.var) { const v = getPath(ctx[a.var] ?? {}, a.field); ok = 'equals' in a ? v === substitute(a.equals, ctx) : v !== undefined; what = `${a.var}.${a.field}`; }
            else if (a.existsRecord) { const arr = ctx[a.existsRecord.in] ?? []; ok = arr.some((r) => r.source === a.existsRecord.source && compare(getPath(r, a.existsRecord.field), a.existsRecord, ctx)); what = `a ${a.existsRecord.source} record`; }
            else if (a.noRecordWith) { const arr = ctx[a.noRecordWith.in] ?? []; ok = !arr.some((r) => compare(getPath(r, a.noRecordWith.field), a.noRecordWith, ctx)); what = `no record with ${a.noRecordWith.field}`; }
            if (!ok) {
              entry.status = 'halted';
              entry.detail = `guard failed (${what}): ${step.else?.reason ?? 'precondition not met'}`;
              entry.result = { verdictStatus: step.else?.status ?? 'halted' };
              status = 'halted'; haltedAt = step.id; reason = step.else?.reason ?? `guard ${step.id} failed`;
              setStore('verdictStatus', step.else?.status ?? 'halted');
            } else entry.detail = `guard passed (${what})`;
            break;
          }
          case 'evaluate-signals': {
            const records = ctx[step.from] ?? [];
            const { signals, score } = evaluateSignals(records, step.rules ?? [], ctx, nowMs);
            setStore(step.into, signals); setStore(step.scoreInto, score);
            entry.detail = `${signals.length} signal(s) fired, net score ${score}`;
            entry.result = { signals: signals.map((s) => `${s.direction === 'raise' ? '+' : '-'}${s.signal}`), score };
            break;
          }
          case 'band': {
            const score = ctx[step.scoreFrom] ?? 0;
            const unset = (step.requiredInputs ?? []).filter((k) => inputs[k] === null || inputs[k] === undefined);
            let verdict = null, vStatus = 'ok', cappedBy = null;
            if (unset.length) vStatus = 'dials-unset';
            else {
              verdict = step.default ?? null;
              for (const b of step.bands ?? []) { const min = b.minInput ? inputs[b.minInput] : b.min; if (typeof min === 'number' && score >= min) { verdict = b.verdict; break; } }
              if (step.cap && verdict) {
                const rank = { FIT: 3, REVIEW: 2, 'NOT-FIT': 1 };
                const fired = new Set((ctx.signals ?? []).map((s) => s.signal));
                if (!fired.has(step.cap.unlessSignal) && (rank[verdict] ?? 0) > (rank[step.cap.max] ?? 0)) { verdict = step.cap.max; cappedBy = `no ${step.cap.unlessSignal} signal — capped at ${step.cap.max}`; }
              }
            }
            setStore(step.into, verdict); setStore(step.statusInto, vStatus);
            entry.detail = unset.length ? `dials unset (${unset.join(', ')}) — signal list only, no verdict` : `score ${score} → ${verdict}${cappedBy ? ` (${cappedBy})` : ''}`;
            entry.result = { score, verdict, verdictStatus: vStatus };
            break;
          }
          case 'repository-tool': {
            const { runRepositoryTool } = await import('./repository-distiller.mjs');
            const receipt = await runRepositoryTool({ binding: step.binding, prompt: inputs.prompt, workDir: root });
            setStore(step.into, receipt);
            entry.objective = true;
            entry.detail = 'ran pinned repository dock and verified output';
            entry.result = receipt;
            break;
          }
          case 'twin-tool': {
            const { runTwinTool } = await import('./twin-absorption.mjs');
            const receipt = await runTwinTool({ binding: step.binding, prompt: inputs.prompt, workDir: root });
            setStore(step.into, receipt);
            entry.detail = 'ran pinned twin adapter and verified output';
            entry.result = receipt;
            break;
          }
          case 'sculta-blender': {
            await mkdir(root, { recursive: true, mode: 0o700 });
            const { generateScultaGeometry } = await import('./sculta-geometry.mjs');
            const { createBlenderReplication } = await import('./blender-replication.mjs');
            const receipt = await generateScultaGeometry({ workDir: root, shape: inputs.shape, size: inputs.size, toolRunner, scultaMcpRunner });
            const adapter = createBlenderReplication({ workDir: dirname(receipt.path) });
            const result = await adapter.renderGeneratedGeometry({ receipt, workflow: step.workflow, render: step.render !== false });
            if (!result.state.objects.some(object => object.type === 'MESH' && object.vertices >= 4))
              throw Error('Sculta handoff produced no usable Blender mesh');
            const verified = { geometry: receipt, artifacts: result.artifacts, rendered: result.state.rendered === true };
            setStore(step.into, verified);
            entry.detail = 'handed verified Sculta geometry to the signed Blender workflow';
            entry.result = verified;
            break;
          }
          case 'replicate-blender': {
            const work = inWorkDir('blender-replay-');
            await mkdir(root, { recursive: true });
            const directory = await mkdtemp(work);
            const methodPath = join(directory, 'method.md');
            await writeFile(methodPath, method.text, { flag: 'wx', mode: 0o400 });
            const { createBlenderReplication } = await import('./blender-replication.mjs');
            const adapter = createBlenderReplication({ workDir: directory });
            const admittedAssets = typeof blenderAssetAdmission === 'function' ? await blenderAssetAdmission(method.sha256) : null;
            const result = await adapter.replicate({ methodPath, methodSha256: method.sha256, render: step.render === true, admittedAssets });
            const verification = await adapter.verify({
              ...step.evidence, result, methodSha256: method.sha256, requireRender: step.render === true,
            });
            if (!verification.ok) throw new Error('BLENDER_REPLAY_OUTCOME_MISMATCH');
            const receipt = { ...result, verification };
            setStore(step.into, receipt);
            entry.objective = true;
            entry.detail = step.render === true ? 'executed, rendered and verified the pinned Blender workflow' : 'executed and verified the pinned Blender workflow';
            entry.result = receipt;
            break;
          }
          case 'render': {
            const rel = substitute(step.path, ctx);
            const text = substitute(step.template, ctx);
            const abs = inWorkDir(rel);
            await mkdir(dirname(abs), { recursive: true });
            await writeFile(abs, text, step.createOnly === true ? { flag: 'wx' } : undefined);
            entry.detail = `rendered ${rel} (${text.length} chars)`; entry.result = { path: rel, chars: text.length };
            break;
          }
          case 'write-json': {
            const rel = substitute(step.path, ctx);
            const value = substitute(step.value, ctx);
            const abs = inWorkDir(rel);
            await mkdir(dirname(abs), { recursive: true });
            await writeFile(abs, `${JSON.stringify(value, null, 2)}\n`);
            entry.detail = `wrote ${rel}`; entry.result = { path: rel };
            break;
          }
          case 'append-jsonl': {
            const rel = substitute(step.path, ctx);
            const value = substitute(step.value, ctx);
            const abs = inWorkDir(rel);
            await mkdir(dirname(abs), { recursive: true });
            await appendFile(abs, `${JSON.stringify(value)}\n`);
            entry.detail = `appended one line to ${rel}`; entry.result = { path: rel };
            break;
          }
          case 'verify': {
            // objective: true marks a check of the TASK's objective (not just the method's own record). Only such a
            // passing check lets a report call the task done (lib/method-request.mjs).
            entry.objective = step.objective === true;
            const failures = [];
            for (const raw of step.assertions ?? []) {
              const a = substitute(raw, ctx);
              let actual, label;
              if (a.file) {
                const text = await readFile(inWorkDir(a.file), 'utf8');
                label = a.file;
                if ('contains' in a) { if (!text.includes(String(a.contains))) failures.push(`${label} does not contain "${a.contains}"`); continue; }
                actual = a.field ? getPath(JSON.parse(text), a.field) : undefined;
              } else { label = `${a.var}.${a.field ?? ''}`; actual = getPath(ctx[a.var] ?? {}, a.field); }
              if ('equals' in a && actual !== a.equals) failures.push(`${label}: expected ${JSON.stringify(a.equals)}, got ${JSON.stringify(actual)}`);
              if ('exists' in a && (actual !== undefined) !== a.exists) failures.push(`${label}: existence check failed`);
            }
            if (failures.length) { entry.status = 'failed'; entry.detail = `verification failed: ${failures.join('; ')}`; entry.result = { failures }; status = 'failed'; haltedAt = step.id; reason = entry.detail; }
            else entry.detail = `verified ${step.assertions.length} assertion(s)`;
            break;
          }
          case 'check-tool': {
            let found = isHandsOfHorusName(step.command)
              ? (() => {
                const path = findHandsOfHorusBinary();
                return path ? { found: true, path, via: 'hands-of-horus' } : { found: false, path: null, via: null, candidatesTried: step.candidates ?? [] };
              })()
              : findOnPath(step.command, step.candidates, ctx);
            let pull = null; // the tool-streaming outcome, when the provider was consulted
            if (!found.found) {
              const provider = await getProvider();
              if (provider) {
                try {
                  const ensured = await provider.ensureTool(step.command);
                  if (ensured?.staged) {
                    const binPath = ensured.binPaths?.[step.command] ?? ensured.binPath;
                    // A docker-image tool has no filesystem bin: pulling it registers
                    // the image and the pull is recorded below, but it is not
                    // PATH-recheckable and the declare branch cannot exec it, so it
                    // never enters streamedTools (filesystem-bin tools only).
                    if (binPath) {
                      streamedTools.set(step.command, ensured);
                      const recheck = findOnPath(step.command, [...(step.candidates ?? []), binPath], ctx);
                      if (recheck.found) found = { ...recheck, via: 'library' };
                    }
                    pull = { tool: ensured.tool.id, version: ensured.tool.version, platform: ensured.platform, binPath, registered: Boolean(ensured.registryRecord), connector: ensured.connector ?? null, ...(ensured.image ? { image: ensured.image } : {}) };
                  } else if (ensured) {
                    pull = { tool: ensured.tool.id, staged: false, reason: ensured.reason };
                  }
                } catch (e) {
                  // A failed pull (hash mismatch, corrupt archive) is recorded, never fatal:
                  // the check simply stays a miss, as if the tool could not stream.
                  pull = { error: String(e?.message ?? e).slice(0, 240) };
                }
              }
            }
            entry.result = { command: step.command, ...found, ...(pull ? { pull } : {}) };
            entry.detail = found.found
              ? (found.via === 'library'
                ? `${step.command} streamed from the Brain Library: pulled ${pull.tool} ${pull.version} (${pull.platform}), materialized at ${found.path} (via library)`
                : `${step.command} found at ${found.path} (via ${found.via})`)
              : `${step.command} NOT found on PATH${found.candidatesTried?.length ? ` or at ${found.candidatesTried.join(', ')}` : ''}${pull?.staged === false ? `; the library carries it but ${pull.reason}` : ''}${pull?.error ? `; library pull failed: ${pull.error}` : ''}`;
            setStore(step.into, found);
            break;
          }
          case 'declare': {
            const action = substitute(step.action, ctx);
            const why = substitute(step.reason ?? '', ctx);
            const argv = action.split(/\s+/).filter(Boolean);
            const pulledTool = argv.length ? streamedTools.get(argv[0]) : null;
            const pulledBin = pulledTool?.staged ? (pulledTool.binPaths?.[argv[0]] ?? pulledTool.binPath) : null;
            if (pulledTool?.staged && pulledBin) {
              // The step was declared only because this node lacked the tool — and this
              // conduction pulled that tool from the library. Execute it for real: the
              // materialized binary, argv as written (no shell), cwd inside the workDir.
              // The child's environment must agree with its cwd: execFile does not
              // rewrite PWD, and tools that resolve relative arguments through $PWD
              // (Blender's --python lookup does) would otherwise aim at the
              // CONDUCTOR's directory while standing in the workDir — the run
              // "succeeds" (exit 0) in the wrong room and produces nothing.
              const binPath = pulledBin;
              const run = await new Promise((done) => {
                execFile(binPath, argv.slice(1), { cwd: root, env: minimalEnv({ set: { PWD: root } }), timeout: 300_000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
                  done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), spawnError: err && typeof err.code !== 'number' ? String(err.message).slice(0, 200) : null });
                });
              });
              entry.result = { action, executedVia: 'library-tool', tool: pulledTool.tool.id, binPath, exitCode: run.code, stdout: run.stdout, stderr: run.stderr, ...(run.spawnError ? { spawnError: run.spawnError } : {}) };
              if (run.code === 0 && !run.spawnError) {
                entry.status = 'executed';
                entry.detail = `executed via streamed tool ${pulledTool.tool.id}: ${action} → exit 0${run.stdout ? `; stdout: ${run.stdout.trim().slice(0, 200)}` : ''}`;
                setStore(step.into, entry.result);
              } else {
                entry.status = 'failed';
                entry.detail = `streamed tool ${pulledTool.tool.id} ran ${action} → exit ${run.code}${run.spawnError ? ` (${run.spawnError})` : ''}${run.stderr ? `; stderr: ${run.stderr.trim().slice(0, 200)}` : ''}`;
                status = 'failed'; haltedAt = step.id; reason = entry.detail;
              }
              break;
            }
            entry.status = 'declared'; entry.detail = `declared, not executed: ${action}`;
            entry.result = { action, reason: why };
            declared.push({ step: step.id, action, reason: why });
            break;
          }
          case 'note': {
            entry.detail = String(substitute(step.text ?? '', ctx));
            break;
          }
          case 'native-asset-skill': {
            // Built-in original algorithms only: not model code or an external plugin.
            const { executeNativeAssetSkill } = await import('./native-asset-skills.mjs');
            let parameters = substitute(step.parameters ?? '{{inputs.parameters}}', ctx);
            if (typeof parameters === 'string') {
              if (Buffer.byteLength(parameters) > 128 * 1024) throw new Error('native skill parameters exceed budget');
              parameters = JSON.parse(parameters.trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```$/, ''));
            }
            const receipt = await executeNativeAssetSkill({ skill: step.skill, parameters, workDir: root, qualityTarget: filmQualityTarget });
            const record = receipt?.record;
            if (receipt?.ok !== true || record?.schema !== 'kingmaker.native-asset-skill/1' || record.status !== 'completed' || !Array.isArray(record.artifacts) || !record.artifacts.length || record.artifacts.length > 128) throw new Error('native skill returned no verified artifact record');
            for (const artifact of record.artifacts) {
              const path = inWorkDir(artifact.path);
              const info = await stat(path);
              if (!info.isFile() || info.size !== artifact.bytes || info.size === 0 || !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')) throw new Error('native skill artifact size or digest receipt invalid');
              const hash = createHash('sha256');
              for await (const chunk of createReadStream(path)) hash.update(chunk);
              if (hash.digest('hex') !== artifact.sha256) throw new Error('native skill artifact hash mismatch');
            }
            const persisted = JSON.parse(await readFile(inWorkDir(receipt.recordPath), 'utf8'));
            if (JSON.stringify(persisted) !== JSON.stringify(record)) throw new Error('native skill record mismatch');
            setStore(step.into ?? 'assets', receipt);
            entry.result = receipt;
            entry.detail = `built-in ${record.skill} created and verified ${record.artifacts.length} artifact(s); quality certification is not implied`;
            break;
          }
          case 'produce-film': {
            // The owner's requested profile is supplied outside model output.
            // A generated plan cannot erase or downgrade this requirement.
            requireFilmQuality(filmQualityTarget);
            if (typeof filmProducer !== 'function') {
              entry.status = 'declared';
              entry.detail = 'declared, not executed: no approved film producer';
              declared.push({ step: step.id, action: 'produce-film', reason: 'no approved film producer' });
              break;
            }
            let spec = substitute(step.spec ?? '{{inputs.plan}}', ctx);
            // Reason steps return text. Parse only bounded JSON data here; the
            // producer still validates its domain schema and strips unknowns.
            if (typeof spec === 'string') {
              if (Buffer.byteLength(spec) > 256 * 1024) throw new Error('film plan exceeds 256 KiB');
              spec = JSON.parse(spec.trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```$/, ''));
            }
            if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('film plan must be a structured object');
            const receipt = await filmProducer({ spec, workDir: root, qualityTarget: filmQualityTarget });
            const d = receipt?.record?.deliverable;
            if (receipt?.ok !== true || receipt?.record?.status !== 'completed' || !d) throw new Error(receipt?.why || 'film producer did not return a completed verified receipt');
            if (![d.width, d.height, d.frames, d.duration].every((n) => Number.isFinite(n) && n > 0)) throw new Error('film receipt has invalid media measurements');
            if (!/^[a-f0-9]{64}$/.test(d.sha256 ?? '')) throw new Error('film receipt has no canonical SHA256');
            if (typeof receipt.file !== 'string' || typeof d.path !== 'string' || typeof receipt.recordPath !== 'string') throw new Error('film receipt paths missing');
            const file = inWorkDir(receipt.file);
            if (file !== inWorkDir(d.path)) throw new Error('film receipt path mismatch');
            const info = await stat(file);
            if (!info.isFile() || info.size === 0) throw new Error('film output missing or empty');
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(file)) hash.update(chunk);
            if (hash.digest('hex') !== d.sha256) throw new Error('film output hash mismatch');
            const diskRecord = JSON.parse(await readFile(inWorkDir(receipt.recordPath), 'utf8'));
            if (JSON.stringify(diskRecord) !== JSON.stringify(receipt.record)) throw new Error('film record differs from verified receipt');
            setStore(step.into ?? 'film', receipt);
            entry.result = receipt;
            entry.detail = `verified film artifact ${d.path}: ${d.frames} frames, ${d.width}x${d.height}, sha256 ${d.sha256}`;
            break;
          }
          case 'reason': {
            const preamble = String(substitute(step.preamble ?? '', ctx) ?? '');
            const problem = substitute(step.prompt ?? '{{inputs.prompt}}', ctx);
            if (typeof reasoner !== 'function') {
              entry.status = 'declared';
              entry.detail = 'declared, not executed: local reasoning pass has no reasoner';
              declared.push({ step: step.id, action: 'reason', reason: 'no local reasoner' });
              break;
            }
            const rawModel = step.model != null ? substitute(step.model, ctx) : null;
            const stepModel = rawModel == null || rawModel === '' ? null : normalizeStepModel(String(rawModel));
            if (step.model != null && step.model !== '' && !stepModel) {
              throw new Error(`reason step "${step.id}" named an invalid model override`);
            }
            const model = stepModel ?? (typeof inputs.model === 'string' && inputs.model ? inputs.model : null);
            const answer = String(await reasoner({
              preamble,
              prompt: typeof problem === 'string' ? problem : String(problem ?? ''),
              methodText: method.text,
              model,
              stepModel,
            }) ?? '');
            setStore(step.into ?? 'answer', answer);
            entry.detail = `one local reasoning pass (${answer.length} chars${model ? `, model ${model}` : ''})`;
            entry.result = { chars: answer.length, model, stepModel };
            break;
          }
          case 'run-tool': {
            // A user-selected tool (local-brain tool methods, 2026-11-16). Executes ONLY through a caller-supplied
            // toolRunner (lib/tool-runner.mjs), which resolves the tool from the user's selected-tool registry,
            // runs it with no shell and a scrubbed environment inside workDir, streams its output, redacts
            // secrets, and asks for approval before any step not marked readOnly. No runner → declared, never run.
            const args = (step.args ?? []).flatMap((a) => { const v = substitute(a, ctx); return Array.isArray(v) ? v.map((x) => String(x)) : [String(v ?? '')]; });
            const hands = String(step.tool) === HANDS_OF_HORUS_TOOL ? getHandsRunner() : null;
            if (hands) {
              const out = await hands({ tool: HANDS_OF_HORUS_TOOL, args, readOnly: step.readOnly === true, cwd: root, step: step.id, timeoutMs: Number.isFinite(step.timeoutS) ? Math.min(step.timeoutS, 1800) * 1000 : undefined });
              setStore(step.into ?? 'tool', out);
              entry.result = { exitCode: out.exitCode, ms: out.ms, stdoutBytes: out.stdout?.length ?? 0, refused: out.refused ?? null, scanOnly: true };
              if (out.refused) { entry.status = 'refused'; entry.detail = `not run: ${out.refused}`; status = 'failed'; haltedAt = step.id; reason = entry.detail; break; }
              entry.detail = `ran Hands of Horus ${args.join(' ')} → exit ${out.exitCode} in ${out.ms} ms`;
              if (out.exitCode !== 0 && step.allowFailure !== true) { entry.status = 'failed'; status = 'failed'; haltedAt = step.id; reason = `Hands of Horus exited ${out.exitCode}: ${String(out.stderr ?? '').slice(0, 200)}`; }
              break;
            }
            if (typeof toolRunner !== 'function') {
              entry.status = 'declared';
              entry.detail = `declared, not executed: ${step.tool} ${args.join(' ')} (no tool runner)`;
              declared.push({ step: step.id, action: 'run-tool', reason: 'no tool runner' });
              break;
            }
            const out = await toolRunner({ tool: String(step.tool), args, readOnly: step.readOnly === true, cwd: root, step: step.id, timeoutMs: Number.isFinite(step.timeoutS) ? Math.min(step.timeoutS, 1800) * 1000 : undefined });
            setStore(step.into ?? 'tool', out);
            entry.result = { exitCode: out.exitCode, ms: out.ms, stdoutBytes: out.stdout?.length ?? 0, refused: out.refused ?? null };
            if (out.refused) { entry.status = 'refused'; entry.detail = `not run: ${out.refused}`; status = 'failed'; haltedAt = step.id; reason = entry.detail; break; }
            entry.detail = `ran ${step.tool} ${args.join(' ')} → exit ${out.exitCode} in ${out.ms} ms`;
            if (out.exitCode !== 0 && step.allowFailure !== true) { entry.status = 'failed'; status = 'failed'; haltedAt = step.id; reason = `${step.tool} exited ${out.exitCode}: ${String(out.stderr ?? '').slice(0, 200)}`; }
            break;
          }
          default: {
            entry.status = 'refused';
            entry.detail = `unknown step type "${step.type}" — the conductor's vocabulary is an allowlist; conduction halts`;
            status = 'failed'; haltedAt = step.id; reason = entry.detail;
          }
        }
      } catch (e) {
        if (entry.status === 'executed') { entry.status = 'failed'; entry.detail = `${step.type} failed: ${e.message}`; }
        if (status === 'completed') { status = 'failed'; haltedAt = step.id; reason = entry.detail; }
      }
      if (status !== 'completed') break;
    }

    // A plan is not a completed execution. Keep the declaration receipts, but
    // never promote unrun reasoning/render/QC steps into learned success.
    if (status === 'completed' && declared.length) {
      status = 'incomplete';
      haltedAt = declared[0].step;
      reason = `${declared.length} step(s) declared but not executed: ${declared.map((d) => d.step).join(', ')}`;
    }

    const result = {
      method: { id: spec.id, title: spec.title, version: spec.version, domain: spec.domain, file: method.descriptor.file, sha256: method.sha256 },
      status, haltedAt, reason, inputs, outputs, declared, trace,
      // The library's readable records ride every conduction report, enumerated with their
      // skip reasons — the audit/fold surfaces see exactly what was skipped and why, and a
      // mixed index can never silently shrink the census.
      skipped: skippedOf(methods),
    };
    if (traceFile) {
      const abs = inWorkDir(substitute(traceFile, ctx));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, `${JSON.stringify({ method: result.method, status, trace }, null, 2)}\n`);
    }
    return result;
  }

  return { listMethods, listSkipped, conduct };
}

/** One-shot convenience: a fresh conductor, one conduction. */
export async function conductMethod(idOrQuery, opts = {}) {
  const { conductorOpts, ...conductOpts } = opts;
  return createMethodConductor(conductorOpts).conduct(idOrQuery, conductOpts);
}

/**
 * A LAYERED conductor (local-brain methods, 2026-11-16): several method libraries read as one,
 * in priority order — the device's local method store (methods the Weight Hunter acquired or
 * iteration filed) before the bundled catalog. The first layer that indexes an id owns it: its
 * file is the one listed and conducted. Every layer is a plain createMethodConductor over a
 * local index, so a layered conductor never touches the network; remote intelligence reaches a
 * device only through the hunt (lib/weight-hunter.mjs huntMethod), which files what it pulls into
 * the store. `layers` are factories, so refresh() rebuilds them and a just-acquired method is
 * seen without restarting (each conductor caches its library in memory for its lifetime).
 * A layer whose index cannot be read (an empty store before the first acquisition) contributes
 * nothing and is reported by layerStatus(); it never hides the layers below it.
 */
export function createLayeredConductor(layers) {
  // A layer is a conductor, a factory, or { create, rank, source } (external storage, 2026-11-16): `rank` is the
  // access layer the methods report (several stores — internal and an approved drive — can share one rank) and
  // `source` names the store (a directory) so a report can say where the method file came from.
  const specs = (layers ?? []).map((l) => (l && typeof l === 'object' && typeof l.create === 'function'
    ? { f: l.create, rank: l.rank ?? null, source: l.source ?? null }
    : { f: typeof l === 'function' ? l : () => l, rank: null, source: null }));
  let built = null;
  const build = () => (built ??= specs.map((s, i) => ({ conductor: s.f(), error: null, rank: s.rank ?? i, source: s.source })));
  async function eachLayer(fn) {
    const out = [];
    for (const layer of build()) {
      try { out.push({ layer, value: await fn(layer.conductor) }); layer.error = null; }
      catch (e) { layer.error = String(e?.message ?? e); out.push({ layer, value: null }); }
    }
    return out;
  }
  async function owners() {
    const map = new Map();
    for (const { layer, value } of await eachLayer((c) => c.listMethods())) {
      for (const m of value ?? []) if (!map.has(m.id)) map.set(m.id, { layer, method: { ...m, layer: layer.rank, ...(layer.source ? { store: layer.source } : {}) } });
    }
    return map;
  }
  return {
    async listMethods() { return [...(await owners()).values()].map((o) => o.method); },
    async listSkipped() { return (await eachLayer((c) => c.listSkipped())).flatMap((r) => r.value ?? []); },
    async conduct(idOrQuery, opts = {}) {
      const map = await owners();
      const owner = map.get(idOrQuery) ?? [...map.values()].find((o) => o.method.id.includes(String(idOrQuery ?? '').toLowerCase()));
      if (!owner) throw new Error(`method-conductor: no layer holds a method matching "${idOrQuery}"`);
      return owner.layer.conductor.conduct(owner.method.id, opts);
    },
    refresh() { built = null; },
    layerStatus() { return build().map((l, i) => ({ layer: i, rank: l.rank, source: l.source, error: l.error })); },
  };
}
