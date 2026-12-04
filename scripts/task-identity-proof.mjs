// End-to-end demonstration of the task-identity signal in the request path
// (lib/task-identity.mjs + lib/request-path.mjs in front of lib/brain-socket.mjs).
//
// What is REAL here: the saved real Brain Library data (proof/library.json, decoded from
// the private repo ronininc/kingmaker-brain-library in the sockets proof run), the real
// socket selection/dispatch code, the real identity + corpus code, and a corpus persisted
// to a real file on disk (reloaded between phases to prove the warm path survives a
// restart). What is FIXTURE, labeled: the local runtime transport (a fake Ollama — no
// Ollama exists on this VM) and the hunter seam (an instrumented stand-in: this run proves
// the GATE — the seam fires on DIFFERENT and never on SAME; the seam's pull internals are
// proven against the real repo by scripts/streaming-puller-proof.mjs).
//
// The owner's two cases, plus one discriminating extra:
//   (a) a REPEAT task → SAME (fingerprint) → served warm from the corpus, no hunt fired,
//       no dispatch — counters prove both.
//   (a2) a REPHRASING of it → SAME (similarity) → the filed method re-executes locally,
//       still no hunt.
//   (b) a NEW task → DIFFERENT → the fresh pull path is taken: hunter fires, socket
//       dispatches, the outcome is written back to the corpus.
// Usage: node scripts/task-identity-proof.mjs [workdir]
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createRequestPath } from '../lib/request-path.mjs';

const out = (o) => console.log(JSON.stringify(o));
const workdir = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'km-task-identity-proof-'));
const corpusFile = join(workdir, 'tasks.json');

const library = JSON.parse(readFileSync(new URL('../proof/library.json', import.meta.url), 'utf8'));
out({ step: 'library', source: 'proof/library.json (real Brain Library data, private repo)', models: library.models.length, classes: library.classes.map((c) => c.class) });

const writerTag = library.classes.find((c) => c.class === 24).roles.writer;
const counts = { hunts: 0, dispatches: 0 };
const ollamaFetch = async () => {
  counts.dispatches += 1;
  const body = { message: { content: `local answer #${counts.dispatches} from ${writerTag}` }, prompt_eval_count: 21, eval_count: 8 };
  return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
};
const socket = createBrainSocket({ library, profileClass: 24, rackOptions: { env: {}, meter: () => {} }, installed: [writerTag], fetchImpl: ollamaFetch });
const hunt = async (task, identity) => {
  counts.hunts += 1;
  return { seam: 'weights-hunter (instrumented stand-in)', forFingerprint: identity.fingerprint, action: 'would pull task portions via lib/brain-puller.mjs pullPortion' };
};

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };
const REPHRASE = { text: 'Write a one paragraph summary of why local first routing keeps the owner data on their machine', role: 'writer' };
const NEW_TASK = { text: 'Write a haiku about desert rain falling over Phoenix at night', role: 'writer' };

// ── Phase 1: a fresh corpus. The task is new: DIFFERENT → hunt → dispatch → write-back. ──
const path1 = createRequestPath({ socket, corpus: createTaskCorpus({ file: corpusFile }), hunt });
const cold = await path1.run(TASK);
out({ step: '1-new-task', verdict: cold.identity.verdict, servedFrom: cold.servedFrom, huntFired: cold.huntFired, via: cold.via, result: cold.result?.text, filedAs: cold.filedAs?.slice(0, 16), counts: { ...counts }, corpusSize: path1.corpus.size() });

// ── Phase 2: the corpus is rebuilt from disk (a restart). The repeat is a warm hit. ──
const path2 = createRequestPath({ socket, corpus: createTaskCorpus({ file: corpusFile }), hunt });
out({ step: '2-corpus-reloaded', corpusFile, corpusSize: path2.corpus.size(), persistedBytes: existsSync(corpusFile) ? readFileSync(corpusFile).length : 0 });
const warm = await path2.run(TASK);
out({ step: '2a-repeat-task', verdict: warm.identity.verdict, via: warm.identity.via, servedFrom: warm.servedFrom, huntFired: warm.huntFired, result: warm.result?.text, counts: { ...counts }, note: 'counters unchanged since step 1: no hunt fired, no brain drawn' });

// ── Phase 2b: a rephrasing. Similarity SAME → filed method re-executes, no hunt. ──
const rephrased = await path2.run(REPHRASE);
out({ step: '2b-rephrased-task', verdict: rephrased.identity.verdict, via: rephrased.identity.via, score: Math.round(rephrased.identity.score * 10000) / 10000, servedFrom: rephrased.servedFrom, huntFired: rephrased.huntFired, dispatchedTo: rephrased.via, result: rephrased.result?.text, counts: { ...counts }, note: 'one local re-execution of the filed method; hunts still 1' });

// ── Phase 3: a genuinely new task. DIFFERENT → the fresh pull path is taken again. ──
const fresh = await path2.run(NEW_TASK);
out({ step: '3-new-task', verdict: fresh.identity.verdict, servedFrom: fresh.servedFrom, huntFired: fresh.huntFired, huntSeam: fresh.hunt?.seam ?? null, via: fresh.via, result: fresh.result?.text, counts: { ...counts }, corpusSize: path2.corpus.size() });

out({ step: 'done', verdicts: { repeat: 'SAME (fingerprint) → corpus, no hunt', rephrase: 'SAME (similarity) → filed method, no hunt', new: 'DIFFERENT → hunter + dispatch + write-back' }, totals: { ...counts } });
if (!process.argv[2]) rmSync(workdir, { recursive: true, force: true });
