import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMethodConductor, parseMethodFile } from './method-conductor.mjs';
import { buildMethodFile, writeMethod } from './method-writing.mjs';
import { discoverAcquisitionMethods } from './method-request.mjs';

import { scanLearningMethod } from './learning-armor-scan.mjs';
import { checksBalancedTernary, conductBalancedRows, conversionFormat, verifyBalancedTernary, formatVerifiedConversion } from './conversion-check.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const scope = 'read this request and the approved method; write only the method and its result in Kingmaker’s data area; no tools, account access, or internet';
const endpoint = 'http://127.0.0.1:11434';
const deadlineMs = 80_000;
const compactLevel = Object.freeze({ name: 'compact-context', context: 1024, maxOutput: 220, keepAlive: '30s' });
// This first acquisition lane is limited to self-contained written conversions.
export const isLocalConversionRequest = text =>
  /^(?:please )?convert -?\d{1,7} (?:to|into) [a-z][a-z0-9 -]{2,38} and show (?:the work|each (?:step|carry|remainder))[.!?]?$/i.test(text);

const approval = /^(?:yes(?:,? run it now)?|approve|approved)[.!]?$/i;
const decline = /^(?:no|decline|declined|stop(?: acquiring this skill)?)[.!]?$/i;
export const isAcquisitionDecision = text => approval.test(text) || decline.test(text);

export function createAcquisition({ state, say, record, streamedBrain = null, cards = null }) {
  const directory = join(state, 'abilities', 'acquisition');
  let pending = null;
  const pendingPath = join(directory, 'proposal.json');

  async function loadPending() {
    let proposal;
    try { proposal = JSON.parse(await readFile(pendingPath, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const bytes = Buffer.from(proposal.bytes, 'base64');
    if (hash(bytes) !== proposal.sha256 || hash(proposal.request.trim()) !== proposal.key
        || !/^[a-z0-9-]+$/.test(proposal.id) || proposal.scope !== scope) {
      throw Error('Stored acquisition proposal failed integrity checks');
    }
    return { ...proposal, bytes };
  }

  function announce(proposal) {
    const id = `skill-${String(proposal.sha256).slice(0, 24)}`;
    cards?.open({ id, title: 'Run this new skill now?', body: `${proposal.request}\nScope: ${scope}`, ttlMs: 600_000, answer: async (word) => { if (pending?.sha256 === proposal.sha256) await api.handle(word); } });
    return say(`The local trial took ${(proposal.ms / 1000).toFixed(1)} seconds. Approve a run now with this scope: ${scope}? Say “yes, run it now” or “no”.`);
  }
  let busy = false;
  let active = null;
  let activeKey = null;

  async function localBrains(signal) {
    const response = await fetch(endpoint + '/api/tags', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw Error('Local model inventory unavailable');
    const inventory = (await response.json()).models;
    return inventory.filter(model => model.details?.parameter_size
      && model.details?.quantization_level
      && !/embed/i.test(model.name));
  }

  function modelForm(brain) {
    if (brain.streamed) return streamedBrain.form;
    return {
      source: {
        format: brain.details.format ?? null, family: brain.details.family ?? null,
        quant: brain.details.quantization_level, sizeBytes: brain.size,
      },
      adaptation: brain.level
        ? { level: brain.level.name, contextTokens: brain.level.context, maxOutputTokens: brain.level.maxOutput,
          keepAlive: brain.level.keepAlive, cachePolicy: 'Ollama runtime default', quantizationChanged: false }
        : { level: 'local-native', contextTokens: 2048, maxOutputTokens: 384,
          keepAlive: 0, cachePolicy: 'Ollama runtime default', quantizationChanged: false },
    };
  }

  async function infer(brain, prompt, signal, format) {
    if (brain.streamed) {
      const execution = await streamedBrain.infer(prompt, signal, format);
      record('streamed-model-response', { model: brain.name, quant: brain.details.quantization_level,
        code: execution.code, receipt: execution.receipt, reason: execution.error });
      if (execution.code !== 0 || !execution.stdout?.trim()) throw Error(execution.error ?? 'Streamed model returned no answer');
      return execution.stdout.trim();
    }
    const response = await fetch(endpoint + '/api/chat', {
      method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: brain.name, stream: false, think: false, keep_alive: brain.level?.keepAlive ?? 0, ...(format ? { format } : {}),
        options: { num_ctx: brain.level?.context ?? 2048, num_predict: brain.level?.maxOutput ?? 384, temperature: 0 },
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      const reason = String(detail.error ?? '').slice(0, 240);
      if (/load(?:ing)? model|out of memory|insufficient memory|unable to allocate|runner process has terminated/i.test(reason)) {
        record('model-load-failed', { model: brain.name, quant: brain.details.quantization_level, sizeBytes: brain.size, ...modelForm(brain), reason });
      }
      throw Error(`Local model returned HTTP ${response.status}: ${reason}`);
    }
    const result = await response.json();
    record('model-response', {
      model: brain.name, quant: brain.details.quantization_level, sizeBytes: brain.size, ...modelForm(brain),
      loadMs: Number.isFinite(result.load_duration) ? Math.round(result.load_duration / 1e6) : null,
      totalMs: Number.isFinite(result.total_duration) ? Math.round(result.total_duration / 1e6) : null,
      doneReason: result.done_reason ?? null,
    });
    if (!result.message?.content?.trim()) throw Error('Local model returned no answer');
    return result.message.content.trim();
  }

  async function save(key, value) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, key + '.json');
    await writeFile(file + '.pending', JSON.stringify(value), { mode: 0o600 });
    await rename(file + '.pending', file);
  }

  const conversionSchema = {
    type: 'object', additionalProperties: false, required: ['digits', 'rows'],
    properties: {
      digits: { type: 'string' },
      rows: { type: 'array', items: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 } },
    },
  };

  async function run(order, brain, signal) {
    const bytes = await readFile(order.path);
    const sha256 = hash(bytes);
    if (sha256 !== order.sha256) throw Error('Scribe hash mismatch at serve');
    const conductor = createMethodConductor({
      indexUrl: new URL('file:///acquisition/index.json'), toolProvider: null,
      readText: async url => String(url).endsWith('/index.json')
        ? JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: order.id, file: 'approved.method.md', quality: { tier: 'draft', score: 50 } }] })
        : bytes.toString('utf8'),
    });
    const workDir = await mkdtemp(join(tmpdir(), 'kingmaker-acquisition-run-'));
    try {
      const result = await conductor.conduct(order.id, {
        workDir, inputs: { prompt: order.request, expect: '' },
        reasoner: ({ preamble, prompt }) => {
          if (brain.streamed && checksBalancedTernary(order.request)) {
            return conductBalancedRows({
              request: order.request, preamble,
              inferRow: rowPrompt => infer(brain, rowPrompt, signal, { grammar: 'balanced-row/1' }),
              record: row => record('conversion-row', { model: brain.name, ...row }),
            });
          }
          const conversion = checksBalancedTernary(order.request);
          return infer(brain, [preamble, prompt, conversion ? conversionFormat : ''].filter(Boolean).join('\n\n'), signal, conversion ? conversionSchema : undefined);
        },
      });
      signal.throwIfAborted();
      const answer = result.outputs?.answer ?? '';
      const incomplete = result.status !== 'completed' || !answer;
      if (incomplete && !checksBalancedTernary(order.request)) throw Error(result.reason ?? 'Method did not complete its checks');
      const check = checksBalancedTernary(order.request)
        ? incomplete ? { ok: false, kind: 'conduction', reason: result.reason ?? 'Model produced no result' }
          : verifyBalancedTernary(order.request, answer) : null;
      return { answer: check?.ok ? formatVerifiedConversion(check) : result.outputs.answer, check, model: brain.name, quant: brain.details.quantization_level, location: brain.streamed ? 'Open JEV local tensor slots' : endpoint, sha256, scope, ...modelForm(brain) };
    } finally { await rm(workDir, { recursive: true, force: true }); }
  }

  async function verifyAndRevise(key, order, brain, signal, failure = null, revisionLimit = 3) {
    let current = order;
    for (let attempt = 0; attempt < revisionLimit; attempt++) {
      signal.throwIfAborted();
      if (failure) {
        const old = await readFile(current.path);
        if (hash(old) !== current.sha256) throw Error('Scribe hash mismatch before revision');
        const instruction = [
          'Revise the prior algorithm after its failed check. Return a short preamble only, in JSON.',
          'Tell another model how to compute every row, in at most four sentences.',
          'Do not supply a worked solution or hardcode the input.',
          'Use explicit pseudocode: set r to the unique member of {-1,0,1} congruent to n modulo 3; set q=(n-r)/3; emit (n,q,r); repeat with n=q until zero; reverse all r for digits.',
          'For negative numbers choose a remainder that makes (dividend - remainder) divisible by 3.',
          `Failed check: ${failure}`,
          `Prior procedure: ${parseMethodFile(old.toString('utf8')).steps.find(step => step.type === 'reason')?.preamble ?? ''}`,
        ].join('\n');
        const format = {
          type: 'object', additionalProperties: false, required: ['preamble'],
          properties: { preamble: { type: 'string', minLength: 1, maxLength: 700 } },
        };
        let proposal;
        try {
          const raw = await infer(brain, instruction, signal, format);
          const { preamble } = JSON.parse(raw);
          if (typeof preamble !== 'string' || !preamble.trim() || preamble.length > 700) {
            throw Error('Revised procedure is missing or exceeds its bound');
          }
          proposal = { title: 'Verified balanced ternary conversion', steps: [{ id: 'solve', type: 'reason', preamble }] };
        } catch (error) {
          record('revision-failed', { revisionAttempt: attempt + 1, model: brain.name, quant: brain.details.quantization_level, sha256: current.sha256, reason: error.message });
          if (signal.aborted) throw signal.reason;
          continue;
        }
        const version = String((Number(current.version) || 1) + 1) + '.0';
        const bytes = buildMethodFile({
          proposal, id: current.id, task: current.request, version,
          provenance: { priorSha256: current.sha256, failedCheck: failure, model: brain.name },
        });
        const scan = await scanLearningMethod(bytes);
        const sha256 = hash(bytes);
        const path = join(directory, key, `${current.id}-${sha256}.method.md`);
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
        signal.throwIfAborted();
        current = { ...current, version, path, sha256, verification: null };
        await save(key, current);
        record('method-revised', { revisionAttempt: attempt + 1, version, path, sha256, armor: scan.record.verdict, model: brain.name, quant: brain.details.quantization_level });
      }
      const proof = await run(current, brain, signal);
      record('evaluation', { revisionAttempt: attempt + 1, version: current.version, model: proof.model, quant: proof.quant, sha256: proof.sha256, answer: proof.answer, check: proof.check });
      if (proof.check && !proof.check.ok) {
        failure = proof.check.reason;
        current = { ...current, lastVerificationFailure: failure };
        await save(key, current);
        continue;
      }
      signal.throwIfAborted();
      await save(key, { ...current, authorModel: brain.name, verification: proof.check });
      record('first-run', { ...proof, path: current.path, approvedScope: scope });
      await say(proof.answer + `\nFirst run: ${proof.model} (${proof.quant}), on this Mac.`);
      return { ok: true, order: current };
    }
    return { ok: false, order: current, reason: 'Verification budget exhausted after ' + revisionLimit + ' attempts: ' + failure };
  }

  function resumeCandidates(models, order) {
    const priority = name => {
      if (/^qwen3[.]5:2b(?:$|[-_])/i.test(name)) return 0;
      if (name === 'qwen2.5-coder:1.5b') return 1;
      if (name === 'open-jev-2b:q4') return 2;
      return 3;
    };
    return models.filter(model => model.name !== order.authorModel)
      .sort((a, b) => priority(a.name) - priority(b.name));
  }

  async function releaseModel(brain) {
    if (!brain.level) return;
    try {
      const result = await fetch(endpoint + '/api/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: brain.name, keep_alive: 0 }),
        signal: AbortSignal.timeout(3000),
      });
      record('model-release', { model: brain.name, level: brain.level.name, ok: result.ok });
    } catch (error) {
      record('model-release', { model: brain.name, level: brain.level.name, ok: false, reason: error.message });
    }
  }

  async function continueApproved(key, order, models, signal) {
    let current = order;
    const tried = new Set(order.exhaustedModels ?? []);
    const candidates = resumeCandidates(models, order);
    const requestedLevels = new Set(order.compactContextModels ?? []);
    const plan = [
      ...candidates.filter(brain => !tried.has(brain.name)),
      ...candidates.filter(brain => requestedLevels.has(brain.name))
        .map(brain => ({ ...brain, level: compactLevel })),
    ];
    for (const brain of plan) {
      const attemptKey = brain.level ? `${brain.name}@${brain.level.name}` : brain.name;
      if (tried.has(attemptKey)) continue;
      signal.throwIfAborted();
      const modelDeadline = AbortSignal.timeout(deadlineMs);
      const brainSignal = AbortSignal.any([signal, modelDeadline]);
      const started = performance.now();
      const modelReceipt = { model: brain.name, quant: brain.details.quantization_level, sizeBytes: brain.size, ...modelForm(brain), budgetMs: deadlineMs, revisionLimit: 3 };
      record('brain-started', modelReceipt);
      let outcome;
      try {
        outcome = await verifyAndRevise(key, current, brain, brainSignal,
          'Previous execution failed verification. Recompute balanced remainders and quotient carries before reading the digits.');
      } catch (error) {
        if (!modelDeadline.aborted || signal.aborted) throw error;
        current = JSON.parse(await readFile(join(directory, key + '.json'), 'utf8'));
        outcome = { ok: false, order: current, reason: 'Per-model time budget exhausted' };
      } finally {
        await releaseModel(brain);
      }
      if (outcome.ok) return;
      tried.add(attemptKey);
      current = { ...outcome.order, exhaustedModels: [...tried] };
      await save(key, current);
      record('brain-exhausted', { ...modelReceipt, ms: Math.round(performance.now() - started), reason: outcome.reason });
    }
    record('hardware-reach', { models: [...tried], finding: 'No currently eligible local model verified the conversion' });
    await say('Hardware-reach finding: this node’s currently eligible local models did not verify the conversion within budget.');

  }

  function schedule(key, task, { perModel = false } = {}) {
    busy = true;
    const controller = new AbortController();
    active = controller;
    activeKey = key;
    const signal = perModel ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(deadlineMs)]);
    void task(signal).catch(async error => {
      record('stopped', { reason: error.message });
      await say(`Acquisition stopped: ${error.message}.`);
    }).finally(() => { busy = false; active = null; activeKey = null; });
  }

  const api = {
    async stop(request) {
      if (!/^stop(?: acquiring this skill)?[.!]?$/i.test(request) || !activeKey || pending) return false;
      const key = activeKey;
      active.abort(new Error('Stopped by the owner'));
      await save(key, { status: 'declined' });
      record('declined', { key, during: 'active' });
      return true;
    },
    async handle(request, preferred) {
      pending ??= await loadPending();
      if (pending?.request === request && !busy) {
        await announce(pending);
        return true;
      }
      if (pending && isAcquisitionDecision(request)) {
        const proposal = pending;
        pending = null;
        cards?.close(`skill-${String(proposal.sha256).slice(0, 24)}`);
        if (decline.test(request)) {
          await save(proposal.key, { status: 'declined' });
          await rm(pendingPath);
          record('declined', { key: proposal.key });
          await say('Declined. This request will stay stopped.');
          return true;
        }
        await rm(pendingPath);
        record('approved', { key: proposal.key, scope, when: 'now' });
        schedule(proposal.key, async signal => {
          const dir = join(directory, proposal.key);
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const path = join(dir, proposal.id + '.method.md');
          await writeFile(path, proposal.bytes, { flag: 'wx', mode: 0o600 });
          const order = { status: 'approved', id: proposal.id, path, sha256: hash(proposal.bytes), request: proposal.request, authorModel: proposal.brain.name };
          record('method-written', { path, sha256: order.sha256 });
          await save(proposal.key, order);
          const outcome = await verifyAndRevise(proposal.key, order, proposal.brain, signal);
          if (!outcome.ok) throw Error(outcome.reason);
        });
        return true;
      }
      const key = hash(request.trim());
      let order;
      try { order = JSON.parse(await readFile(join(directory, key + '.json'), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (order?.status === 'declined') {
        await say('This acquisition was declined and remains stopped.');
        return true;
      }
      if (order?.status !== 'approved') return false;
      if (busy) { await say('An acquisition run is already active.'); return true; }
      schedule(key, async signal => {
        if (streamedBrain?.approvedKey === key && checksBalancedTernary(order.request) && order.verification?.ok !== true) {
          const brain = { ...streamedBrain.model, streamed: true };
          const started = performance.now();
          record('brain-started', { model: brain.name, quant: brain.details.quantization_level, ...modelForm(brain),
            revisionLimit: 1, budgetMs: streamedBrain.budgetMs });
          const budget = AbortSignal.any([signal, AbortSignal.timeout(streamedBrain.budgetMs)]);
          let failure = order.lastVerificationFailure ??
            'Previous execution failed independent verification; revise the method using the remainder and carry rule.';
          if (streamedBrain.resumeDraftSha256 === order.sha256) {
            const draft = await readFile(order.path);
            if (hash(draft) !== order.sha256 ||
                !draft.toString('utf8').split('## Executable block')[0].split('\n').includes('- model: ' + brain.name)) {
              throw Error('Streamed draft provenance mismatch');
            }
            failure = null;
            record('resume-draft', { model: brain.name, version: order.version, sha256: order.sha256 });
          }
          const outcome = await verifyAndRevise(key, order, brain, budget, failure, 1);
          if (!outcome.ok) {
            record('brain-exhausted', { model: brain.name, ms: Math.round(performance.now() - started), reason: outcome.reason });
            throw Error(outcome.reason);
          }
          return;
        }
        const models = await localBrains(signal);
        if (checksBalancedTernary(order.request) && order.verification?.ok !== true) {
          await continueApproved(key, order, models, signal);
          return;
        }
        const alternatives = models.filter(model => model.name !== order.authorModel)
          .sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred));
        if (!alternatives.length) throw Error('No second local model is fieldable from the current inventory');
        for (const candidate of alternatives) {
          const brain = (order.compactContextModels ?? []).includes(candidate.name)
            ? { ...candidate, level: compactLevel } : candidate;
          let proof;
          try { proof = await run(order, brain, signal); }
          finally { await releaseModel(brain); }
          if (proof.check && !proof.check.ok) {
            record('serve-verification-failed', { ...proof, reacquired: false });
            continue;
          }
          record('served', { ...proof, path: order.path, reacquired: false });
          await say(proof.answer + `\nServed from the acquired method by ${proof.model} (${proof.quant}), on this Mac.`);
          return;
        }
        throw Error('The second local models did not pass independent verification');
      }, { perModel: checksBalancedTernary(order.request) && order.verification?.ok !== true });
      return true;
    },
    start(request, preferred) {
      if (busy || pending) return false;
      const key = hash(request.trim());
      record('trigger', { key, gap: 'no-lane-handled' });
      schedule(key, async signal => {
        const next = await discoverAcquisitionMethods(request, state, record);
        if (next !== 'feasibility') throw Error(`Existing skill requires ${next}`);
        const candidates = (await localBrains(signal)).sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred)).slice(0, 2);
        if (!candidates.length) throw Error('No local text model fits the trial budget');
        for (const brain of candidates) {
          const started = performance.now();
          const trial = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
          const scratch = await mkdtemp(join(tmpdir(), 'kingmaker-acquisition-trial-'));
          try {
            const result = await writeMethod({
              task: request, sample: request, userStore: join(scratch, 'store'), draftsDir: join(scratch, 'drafts'),
              author: 'Kingmaker acquisition', model: brain.name,
              draft: prompt => infer(brain, prompt, trial),
              reasoner: ({ preamble, prompt }) => infer(brain, preamble + '\n\n' + prompt, trial),
            });
            if (result.status !== 'promoted') throw Error(result.reason);
            const bytes = await readFile(result.path);
            const ms = Math.round(performance.now() - started);
            record('trial', { model: brain.name, quant: brain.details.quantization_level, ms, budgetMs: 35_000, status: 'feasible', sha256: hash(bytes) });
            const proposal = { key, request, id: result.id, bytes, brain, sha256: hash(bytes), ms, scope };
            await save('proposal', { ...proposal, bytes: bytes.toString('base64') });
            pending = proposal;
            record('ask', { key, scope, trialMs: ms });
            await announce(proposal);
            return;
          } catch (error) {
            record('trial', { model: brain.name, quant: brain.details.quantization_level, ms: Math.round(performance.now() - started), status: 'failed', reason: error.message });
            if (signal.aborted) throw signal.reason;
          } finally { await rm(scratch, { recursive: true, force: true }); }
        }
        throw Error('The bounded trials did not find a working local configuration');
      });
      return true;
    },
  };
  return api;
}
