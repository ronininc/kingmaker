// LIVE proof for the production hunter binding (lib/production-hunter.mjs) against the
// real private Brain Library repo ronininc/kingmaker-brain-library (read/pull only, one
// sequential lane; a 429 throws RATE_LIMITED inside the puller and the hunt envelope
// reports it — the run then fails its assertions and stops).
//
// What is REAL here: the live catalog read through the authenticated access layer, the
// production request path (createProductionRequestPath — NO hunt injected; the default
// production hunter is what fires), a REAL portion pull of the serving brain's weights
// through pullPortion (asset API → signed URL → HTTP range), range traffic counted at
// the transport so "no pull" is a measured fact, and a corpus persisted to a real file
// and RELOADED between phases (the warm path survives a restart, with a FRESH hunter
// instance whose portion cache is empty — if the repeat hunted, bytes would move).
// What is FIXTURE, labeled: the local runtime transport (a fake Ollama — no Ollama
// exists on this VM, so no live MODEL run is claimed; that leg is the A6 Mac run,
// scripts/a6-task-identity-live-run.mjs). The pull leg is the live leg proven here.
//
// Auth: the library token via the registered connector channel (custom.github-api),
// passed to this process by environment only (KINGMAKER_LIBRARY_TOKEN); never printed,
// logged, or committed — the streaming-puller-proof precedent.
// Usage: node scripts/task-identity-live-proof.mjs [workdir]
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { libraryFetchFile } from '../lib/brain-library.mjs';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createProductionRequestPath, hunterTarget } from '../lib/production-hunter.mjs';

const out = (o) => console.log(JSON.stringify(o));
const workdir = process.argv[2] ?? '/tmp/task-identity-live-proof';
mkdirSync(workdir, { recursive: true });
const corpusFile = join(workdir, 'tasks.json');
rmSync(corpusFile, { force: true });

// ── The live catalog, through the authenticated access layer ─────────────────────
const lib = await (await libraryFetchFile('library.json', {})).json();
const PROFILE_CLASS = 24;
const target = hunterTarget(lib, { profileClass: PROFILE_CLASS, role: 'writer' });
out({ step: 'catalog', source: 'live library.json via the authenticated contents API', models: lib.models.length, updatedAt: lib.updatedAt, huntTarget: target.tag, huntTargetSlug: target.model?.slug ?? null, hasHostedWeights: Boolean(target.model?.weights) });
if (!target.model?.weights) throw new Error('the live writer pick has no hosted weights — the hunt target cannot pull');

// ── Traffic-counting transport for the pull lane (delegates to the real fetch) ───
const traffic = { rangeRequests: 0, apiRequests: 0 };
const countingFetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.github.com/')) traffic.apiRequests += 1;
  if (opts?.headers?.range) traffic.rangeRequests += 1;
  return fetch(url, opts);
};

// ── The socket: real selection/dispatch code, fixture Ollama transport (labeled) ─
const writerTag = target.tag;
const counts = { dispatches: 0 };
const ollamaFetch = async () => {
  counts.dispatches += 1;
  const body = { message: { content: `local answer #${counts.dispatches} from ${writerTag} (fixture transport — no Ollama on this VM)` }, prompt_eval_count: 21, eval_count: 8 };
  return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
};
const socket = createBrainSocket({ library: lib, profileClass: PROFILE_CLASS, rackOptions: { env: {}, meter: () => {} }, installed: [writerTag], fetchImpl: ollamaFetch });

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };
const NEW_TASK = { text: 'Write a haiku about desert rain falling over Phoenix at night', role: 'writer' };
const newPath = () => createProductionRequestPath({
  socket, corpus: createTaskCorpus({ file: corpusFile }), library: lib, profileClass: PROFILE_CLASS,
  pullOpts: { fetchImpl: countingFetch },
});

// ── Phase 1: a new task. DIFFERENT → the production hunter pulls for real. ───────
const cold = await newPath().run(TASK);
out({ step: '1-new-task', verdict: cold.identity.verdict, servedFrom: cold.servedFrom, huntFired: cold.huntFired, hunt: cold.hunt, via: cold.via, dispatches: counts.dispatches, traffic: { ...traffic } });
if (cold.identity.verdict !== 'DIFFERENT' || !cold.hunt?.pulled || cold.hunt.bytesMoved !== 1_048_576) {
  throw new Error(`phase 1 failed: expected DIFFERENT + a real 1 MiB production pull, got ${JSON.stringify(cold.hunt)}`);
}

// ── Phase 2: corpus reloaded from disk, FRESH hunter. The repeat serves warm. ────
const path2 = newPath();
out({ step: '2-corpus-reloaded', corpusFile, corpusSize: path2.corpus.size(), persistedBytes: existsSync(corpusFile) ? readFileSync(corpusFile).length : 0 });
const trafficBefore = { ...traffic };
const warm = await path2.run(TASK);
out({ step: '2a-repeat-task', verdict: warm.identity.verdict, via: warm.identity.via, servedFrom: warm.servedFrom, huntFired: warm.huntFired, dispatches: counts.dispatches, trafficDelta: { rangeRequests: traffic.rangeRequests - trafficBefore.rangeRequests, apiRequests: traffic.apiRequests - trafficBefore.apiRequests }, note: 'zero range requests and zero dispatches on the warm repeat — no pull, no draw' });
if (warm.servedFrom !== 'corpus' || warm.huntFired || traffic.rangeRequests !== trafficBefore.rangeRequests || counts.dispatches !== 1) {
  throw new Error('phase 2 failed: the warm repeat must serve from the corpus with no pull and no dispatch');
}

// ── Phase 3: another new task hunts again (this instance has not pulled yet) ─────
const fresh = await path2.run(NEW_TASK);
out({ step: '3-second-new-task', verdict: fresh.identity.verdict, servedFrom: fresh.servedFrom, huntFired: fresh.huntFired, hunt: fresh.hunt, corpusSize: path2.corpus.size(), traffic: { ...traffic }, note: 'a fresh hunter instance pulls the serving brain\'s portion again — the portion cache is per-instance; the corpus is the cross-instance cache' });
if (fresh.identity.verdict !== 'DIFFERENT' || !fresh.huntFired || fresh.hunt?.pulled !== true || fresh.hunt.bytesMoved !== 1_048_576) {
  throw new Error('phase 3 failed: expected DIFFERENT + a second real production pull');
}

// ── Phase 3b: a third new task on the SAME instance — portion now cached ─────────
const THIRD_TASK = { text: 'Draft a short release note announcing the local-first router', role: 'writer' };
const third = await path2.run(THIRD_TASK);
out({ step: '3b-third-new-task', verdict: third.identity.verdict, huntFired: third.huntFired, hunt: third.hunt, traffic: { ...traffic }, note: 'the hunt fired; the serving brain\'s portion was already pulled in this instance, so the puller moved 0 further bytes (portion-level hunt-once)' });
if (third.identity.verdict !== 'DIFFERENT' || !third.huntFired || third.hunt?.cached !== true || traffic.rangeRequests !== 2) {
  throw new Error('phase 3b failed: expected DIFFERENT + hunt fired + instance-cached portion (2 range requests total)');
}

out({ step: 'done', verdicts: { new: 'DIFFERENT → production hunter pulled 1 MiB of the real serving brain from the real private repo', repeat: 'SAME (fingerprint) → corpus warm, measured zero pull traffic', secondNew: 'DIFFERENT → hunt fired, second real pull (fresh instance)', thirdNew: 'DIFFERENT → hunt fired, portion served from the hunter instance cache' }, totals: { dispatches: counts.dispatches, ...traffic } });
