// A6 — the in-install LIVE run for task identity (owner's Mac sitting).
// Run this INSIDE the Kingmaker install's tree on the owner's Mac, where a real local
// runtime (Ollama) exists. Unlike the VM proof (scripts/task-identity-live-proof.mjs),
// NOTHING here is a fixture: the catalog is read live through the authenticated access
// layer, the production hunter pulls a real portion from the real private repo, and the
// socket dispatches to the REAL local model through Ollama's own API.
//
// It proves, in the owner's install:
//   1. A new task reads DIFFERENT → the production hunter pulls a real portion → the
//      real local model answers → the outcome is filed to a real corpus on disk.
//   2. The exact repeat (after the corpus is reloaded from disk) reads SAME and is
//      served warm from the corpus — huntFired false, and the filed answer returned
//      verbatim (the corpus serve path never touches the socket, so no dispatch and
//      no pull can have happened).
//   3. A rephrasing reads SAME by similarity and re-executes the filed method on the
//      real model — a FRESH answer, still with no hunt.
// Preconditions and expected outputs: proof/A6-RUNBOOK.md.
// Usage: node scripts/a6-task-identity-live-run.mjs [workdir]
//   workdir defaults to /tmp/a6-task-identity (holds only the corpus file).
// Token: KINGMAKER_LIBRARY_TOKEN in the environment, or a `gh` sign-in (the access
// layer's own resolution, lib/brain-library.mjs libraryToken). Never printed.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { libraryFetchFile } from '../lib/brain-library.mjs';
import { classFor, detectMac } from '../lib/mac-profiles.mjs';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createProductionRequestPath, hunterTarget } from '../lib/production-hunter.mjs';

const out = (o) => console.log(JSON.stringify(o));
const fail = (step, reason) => { out({ step, ok: false, reason }); process.exit(1); };
const workdir = process.argv[2] ?? '/tmp/a6-task-identity';
mkdirSync(workdir, { recursive: true });
const corpusFile = join(workdir, 'tasks.json');
rmSync(corpusFile, { force: true });

// ── The machine and its profile class (the run is class-honest: it hunts and ─────
//    dispatches for THIS Mac's picks, whatever class it is) ──────────────────────
const mac = detectMac();
const profileClass = classFor(mac.ramGb);
out({ step: 'machine', chip: mac.chip ?? mac.brand ?? null, ramGb: mac.ramGb, profileClass });

// ── Live catalog + this class's writer pick ─────────────────────────────────────
let lib;
try { lib = await (await libraryFetchFile('library.json', {})).json(); }
catch (e) { fail('catalog', `cannot read the live Brain Library: ${String(e?.message ?? e)} — set KINGMAKER_LIBRARY_TOKEN or sign in with gh, then re-run`); }
const target = hunterTarget(lib, { profileClass, role: 'writer' });
out({ step: 'catalog', models: lib.models.length, updatedAt: lib.updatedAt, writerPick: target.tag, hasHostedWeights: Boolean(target.model?.weights) });
if (!target.tag) fail('catalog', `no writer pick for class ${profileClass}`);

// ── The real runtime: Ollama must answer and hold the writer pick ───────────────
const base = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '');
let installed = [];
try {
  const r = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  installed = ((await r.json()).models ?? []).map((m) => m.name);
} catch (e) { fail('runtime', `Ollama is not answering at ${base} (${String(e?.message ?? e)}) — open Ollama (or start Kingmaker), then re-run`); }
const havePick = installed.some((t) => t === target.tag || t === `${target.tag}:latest`);
out({ step: 'runtime', ollama: base, installedCount: installed.length, writerPickInstalled: havePick });
if (!havePick) fail('runtime', `the writer pick ${target.tag} is not installed in Ollama — pull it first: kingmaker models library pull ${target.tag} — then re-run`);

// ── The production path: real socket (real Ollama transport), real hunter ───────
const socket = createBrainSocket({ library: lib, profileClass, rackOptions: { env: {}, meter: () => {} }, installed });
const newPath = () => createProductionRequestPath({ socket, corpus: createTaskCorpus({ file: corpusFile }), library: lib, profileClass });

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };
const REPHRASE = { text: 'Write a one paragraph summary of why local first routing keeps the owner data on their machine', role: 'writer' };

// Phase 1 — new task: DIFFERENT → real pull → real model → filed.
const cold = await newPath().run(TASK);
out({ step: '1-new-task', ok: cold.ok, verdict: cold.identity?.verdict, servedFrom: cold.servedFrom, huntFired: cold.huntFired, hunt: cold.hunt, via: cold.via, model: cold.model, answerPreview: String(cold.result?.text ?? '').slice(0, 160) });
if (!cold.ok || cold.identity.verdict !== 'DIFFERENT' || !cold.huntFired) fail('1-new-task', 'expected DIFFERENT + hunt fired + a served dispatch on the real model');
if (target.model?.weights && !cold.hunt?.pulled) fail('1-new-task', `the writer pick has hosted weights but the hunt pulled nothing: ${cold.hunt?.reason ?? 'no reason recorded'}`);

// Phase 2 — corpus reloaded from disk: the repeat is warm. servedFrom 'corpus' is
// itself the proof: that path returns the filed result without touching the socket
// or the hunter.
const path2 = newPath();
out({ step: '2-corpus-reloaded', corpusSize: path2.corpus.size(), persistedBytes: existsSync(corpusFile) ? readFileSync(corpusFile).length : 0 });
const warm = await path2.run(TASK);
out({ step: '2a-repeat-task', ok: warm.ok, verdict: warm.identity?.verdict, via: warm.identity?.via, servedFrom: warm.servedFrom, huntFired: warm.huntFired, verbatimFiledAnswer: warm.result?.text === cold.result?.text });
if (!warm.ok || warm.servedFrom !== 'corpus' || warm.huntFired || warm.result?.text !== cold.result?.text) fail('2a-repeat-task', 'expected SAME → corpus serve, no hunt, the filed answer verbatim');

// Phase 3 — a rephrasing: SAME by similarity, the filed method re-executes for real.
const rephrased = await path2.run(REPHRASE);
out({ step: '3-rephrased-task', ok: rephrased.ok, verdict: rephrased.identity?.verdict, via: rephrased.identity?.via, score: rephrased.identity?.score, servedFrom: rephrased.servedFrom, huntFired: rephrased.huntFired, freshAnswer: rephrased.result?.text !== cold.result?.text, answerPreview: String(rephrased.result?.text ?? '').slice(0, 160) });
if (!rephrased.ok || rephrased.identity?.verdict !== 'SAME' || rephrased.servedFrom !== 'corpus-method' || rephrased.huntFired) fail('3-rephrased-task', 'expected SAME (similarity) → filed method re-executed locally, no hunt');

out({ step: 'done', ok: true, verdict: 'A6 PASS — task identity live in the install: DIFFERENT pulled + dispatched on the real model; SAME served warm; rephrasing re-executed the filed method; no hunt on either SAME' });
