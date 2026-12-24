// `kingmaker fix "what is wrong"` — the bug loop from a terminal, and `kingmaker fix --self-test`, which plants known
// bugs and counts how many this machine's own model really solves. Everything runs on this machine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askOwner } from './ask-owner.mjs';
import { findLocalServer } from './brain-gateway.mjs';
import { plainText, streamAnswer } from './brain-cli.mjs';
import { copyProject, createRunner, findSandbox, solveBug } from './bug-loop.mjs';
import { createEvidence, createSorter, rememberFix, soundSorter } from './bug-evidence.mjs';
import { researchOrigins } from './method-request.mjs';
import { resolvePaths } from './paths.mjs';

const BENCH = fileURLToPath(new URL('../catalog/bug-bench.json', import.meta.url));
const USAGE = 'usage: kingmaker fix "what is wrong" [--dir FOLDER] [--test "COMMAND"] [--suite "COMMAND"] [--minutes 60] [--tries 40] [--model NAME] [--server URL] [--resume ID] [--json]\n       kingmaker fix --self-test [--model NAME] [--only ID] [--tries 8]';
export function parseFixArgs(args) {
  const o = { minutes: 60, tries: null }, words = [], value = { '--dir': 'dir', '--test': 'test', '--suite': 'suite', '--minutes': 'minutes', '--tries': 'tries', '--model': 'model', '--server': 'server', '--resume': 'resume', '--only': 'only' }, flag = { '--json': 'json', '--self-test': 'selfTest', '--no-sort': 'noSort' };
  for (let i = 0; i < args.length; i += 1) { const a = args[i]; if (flag[a]) o[flag[a]] = true; else if (value[a]) { const v = args[i += 1]; if (v === undefined || v.startsWith('--')) throw Error(`${a} needs a value`); o[value[a]] = v; } else if (a.startsWith('--')) throw Error(`unknown option ${a}`); else words.push(a); }
  o.report = words.join(' ').trim(); o.minutes = Number(o.minutes); o.tries = Number(o.tries ?? (o.selfTest ? 8 : 40));
  if (!(o.minutes > 0 && o.minutes <= 10_080)) throw Error('--minutes is from 1 to 10080 (a week)'); if (!Number.isInteger(o.tries) || o.tries < 1 || o.tries > 2000) throw Error('--tries is from 1 to 2000');
  if (!o.selfTest && !o.report && !o.test && !o.resume) throw Error('say what is wrong, or give a failing --test'); return o;
}
/** The best coder here: a named one, else the biggest coding model, else the biggest model that chats. */
export function pickCoder(models, wanted = null) {
  if (wanted) { const m = models.find((x) => x.name === wanted || x.name === `${wanted}:latest`); if (!m) throw Error(`No model called ${wanted} here. There is: ${models.map((x) => x.name).join(', ') || 'none'}`); return m.name; }
  const big = (l) => [...l].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]?.name, chat = models.filter((m) => !/embed|rerank|bge-|whisper|jev/i.test(m.name));
  const pick = big(chat.filter((m) => /cod(e|er)|devstral|starcoder/i.test(m.name))) ?? big(chat); if (!pick) throw Error('There is no model here to write fixes. Get a coder with: kingmaker models library pull huihui_ai/qwen2.5-coder-abliterate:7b'); return pick;
}
/** The writer. Ollama's own address is used where there is one: only there can the reading window be set. */
export async function connectWriter({ server = null, model = null, longest = 2000, until = null, fetchImpl = fetch, key = process.env.KINGMAKER_UPSTREAM_KEY || null }) {
  const at = server ? { name: 'your model server', url: server.replace(/\/+$/, '') } : await findLocalServer({ fetchImpl }); if (!at) throw Error('No model server is running here. Start Ollama, or name one with --server http://host:port/v1');
  const root = at.url.replace(/\/v1$/, ''); let tags = null; try { const r = await fetchImpl(`${root}/api/tags`, { signal: AbortSignal.timeout(3000) }); if (r.ok) tags = (await r.json()).models ?? null; } catch { /* not Ollama */ }
  if (tags) { const name = pickCoder(tags, model); return { model: name, names: tags.map((t) => t.name), root, write: ({ system, user, temperature, seed, signal }) => ollamaWrite(root, { model: name, system, user, temperature, seed, signal, fetchImpl, longest, until }) }; }
  const r = await fetchImpl(`${at.url}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(10_000) }).catch(() => { throw Error(`No model server answers at ${at.url}. Is it running?`); }); if (!r.ok) throw Error(`The model server answered ${r.status}.`); const name = pickCoder(((await r.json()).data ?? []).map((m) => ({ name: m.id })), model);
  return { model: name, names: [], root: null, write: ({ system, user, signal }) => streamAnswer(at.url, { model: name, key, fetchImpl, signal: signal ?? undefined, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) };
}
const windows = new Map();
async function ollamaWrite(root, { model, system, user, temperature = 0, seed = 7, signal, fetchImpl, longest = 2000, until = null }) {
  // One steady window: a new size makes Ollama load the model again and forget all it had read.
  const need = Math.ceil((system.length + user.length) / 3 + longest), ctx = Math.max(windows.get(model) ?? 8192, Math.min(32_768, Math.ceil(need / 8192) * 8192)); windows.set(model, ctx); const quiet = new AbortController(); let timer; const beat = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(Error('it was silent for 10 minutes')), 600_000); }; beat();
  try {
    const r = await fetchImpl(`${root}/api/chat`, { method: 'POST', signal: signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true, options: { temperature, num_ctx: ctx, num_predict: longest, seed }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
    if (!r.ok) throw Error(`HTTP ${r.status}: ${plainText((await r.text()).slice(0, 200))}`); let text = '', left = ''; const dec = new TextDecoder();
    for await (const b of r.body) { beat(); left += dec.decode(b, { stream: true }); const l = left.split('\n'); left = l.pop(); for (const x of l) if (x.trim()) { const j = JSON.parse(x); if (j.error) throw Error(j.error); text += j.message?.content ?? ''; } if (until?.(text)) return text; } return text;
  } finally { clearTimeout(timer); }
}
export async function knowledgeShards(paths) { const dir = process.env.SOLOMON_INDEX_DIR ?? (paths.runtimeHome ? join(paths.runtimeHome, 'data', 'knowledge', 'index') : null); if (!dir || !existsSync(dir)) return null; const { createShardSearch } = await import('./brain-shards.mjs'); return createShardSearch(dir, { timeoutMs: 8000 }); }

/** Everything the loop needs on this machine. */
export async function openBench({ paths, opts, log, signal = null }) {
  const w = await connectWriter({ server: opts.server, model: opts.model }), sort = opts.noSort || !w.root ? null : await soundSorter(w.names, { endpoint: w.root, fallback: w.model, log, signal }).catch(() => null), shards = await knowledgeShards(paths), approved = researchOrigins(paths.state);
  return { ...w, sort, shards, evidence: (learned) => createEvidence({ state: paths.state, sorter: createSorter({ model: sort, endpoint: w.root ?? undefined, log }), shards, approved, log: learned ? () => {} : log, ...(learned ? { learned } : {}) }), about: `Coder: ${w.model}. Sorting causes: ${sort ?? 'usual order'}. Knowledge library: ${shards ? 'yes' : 'not here'}. Web: ${approved.length ? `${approved.length} approved site(s)` : 'no sites approved'}.` };
}
export async function cmdFix(args, { paths = resolvePaths(), ask = askOwner, out = console.log, note = console.error } = {}) {
  let o; try { o = parseFixArgs(args); } catch (e) { note(`✗ ${e.message}\n${USAGE}`); return 2; }
  const stop = new AbortController(), quit = () => stop.abort(); process.on('SIGINT', quit); process.on('SIGTERM', quit); let bench = null;
  try {
    if (o.resume && !existsSync(join(paths.state, 'bugs', basename(o.resume), 'book.json'))) throw Error(`There is no saved bug ${o.resume}.`);
    bench = await openBench({ paths, opts: o, log: note, signal: stop.signal }); note(bench.about); if (o.selfTest) return await selfTest({ bench, paths, o, out, note, signal: stop.signal });
    let dir = o.dir ? resolve(o.dir) : null; if (!dir && o.resume) { try { dir = JSON.parse(readFileSync(join(paths.state, 'bugs', o.resume, 'book.json'), 'utf8')).dir; } catch { throw Error(`There is no saved bug ${o.resume}.`); } } dir ??= process.cwd(); if (!o.test && !o.resume) { o.test = projectTest(dir); o.suite ??= o.test; if (o.test) note(`Using the project's tests: ${o.test}`); } if (dir === homedir() || dir === '/') throw Error('Name the project folder with --dir. The whole home folder is not one.');
    const r = await solveBug({ dir, report: o.report, test: o.test ?? null, suite: o.suite ?? null, write: bench.write, evidence: bench.evidence(), ask, state: paths.state, maxTries: o.tries, minutes: o.minutes, signal: stop.signal, log: note, resume: o.resume ?? null, remember: async (x) => rememberFix(paths.state, x) });
    const { changes, ...plain } = r; if (o.json) out(JSON.stringify(plain, null, 2)); else out(resultLines(r).join('\n')); return r.status === 'solved' ? 0 : r.status === 'stopped' ? 130 : 1;
  } catch (e) { note(`✗ ${stop.signal.aborted ? 'Stopped.' : e.message}`); return stop.signal.aborted ? 130 : 1; } finally { bench?.shards?.close(); process.off('SIGINT', quit); process.off('SIGTERM', quit); }
}
export function resultLines(r) {
  if (r.status === 'solved') return [`Solved in ${r.tries.length} ${r.tries.length === 1 ? 'try' : 'tries'}: ${r.cause || 'see the change'}`, '', r.diff.trimEnd(), '', r.applied ? 'Applied to your files.' : `${r.reason ?? `Not applied. The fix is in ${r.patch}`}\nTo be asked again: kingmaker fix --resume ${r.id}`, ...(r.unsure ? [r.unsure] : []), ...(r.suite ? [] : ['Only the one test was run. Add --suite "your full test command" to check nothing else breaks.']), ...(r.ownTest ? [`The test I wrote is in ${r.ownTest}`] : [])];
  const L = [r.reason ?? 'Not solved.']; const real = (r.tries ?? []).filter((t) => t.diff); if (real.length) L.push('', 'Ruled out:', ...real.slice(-8).map((t) => `  ${t.n}. ${t.cause || 'a change'} → ${t.result}`)); if (r.tries?.length) L.push('', `Carry on: kingmaker fix --resume ${r.id}`, 'It helps to say what you did, what you expected and what happened.'); return L;
}

/** Planted bugs, each with a second hidden test the model never sees: passing the shown test by a trick does not count. */
export async function selfTest({ bench, paths, o, out, note, signal, bugs = JSON.parse(readFileSync(BENCH, 'utf8')).bugs, sandbox = findSandbox() }) {
  if (!sandbox) { note('✗ The self-test needs a sandbox (macOS has one; on Linux install bubblewrap).'); return 1; } const rows = [], root = mkdtempSync(join(tmpdir(), 'km-bench-'));
  try {
    for (const b of bugs.filter((x) => !o.only || x.id === o.only)) {
      if (signal?.aborted) break; const dir = join(root, b.id); for (const [f, t] of Object.entries(b.files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); }
      const t0 = Date.now(), r = await solveBug({ dir, report: b.report, test: b.test, write: bench.write, evidence: bench.evidence([]), ask: async () => ({ ok: false }), state: join(root, 'state'), sandbox, maxTries: o.tries, minutes: o.minutes, timeoutMs: 20_000, signal, log: () => {}, apply: false }); let real = false;
      if (r.status === 'solved') { const c = copyProject(dir, join(root, `${b.id}-check`), Object.keys(b.files)); for (const [f, t] of r.changes) writeFileSync(join(c, f), t); for (const [f, t] of Object.entries(b.hidden)) writeFileSync(join(c, f), t); real = (await createRunner({ root: c, sandbox, timeoutMs: 20_000 })(b.hiddenTest, c)).code === 0; }
      rows.push({ id: b.id, level: b.level, result: real ? 'solved' : r.status === 'solved' ? 'passed the test but not really fixed' : r.status, tries: r.tries.length, seconds: Math.round((Date.now() - t0) / 1000) }); note(`${real ? '✓' : '✗'} ${b.id} (${b.level}): ${rows.at(-1).result}, ${r.tries.length} tries, ${rows.at(-1).seconds}s`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
  const solved = rows.filter((r) => r.result === 'solved').length, first = rows.filter((r) => r.result === 'solved' && r.tries === 1).length, record = { schema: 'kingmaker.bug-self-test/1', at: new Date().toISOString(), coder: bench.model, sorter: bench.sort, maxTries: o.tries, solved, of: rows.length, onFirstTry: first, rows };
  mkdirSync(join(paths.state, 'bugs'), { recursive: true, mode: 0o700 }); writeFileSync(join(paths.state, 'bugs', 'self-test.json'), `${JSON.stringify(record, null, 1)}\n`); out(o.json ? JSON.stringify(record, null, 2) : `Really solved ${solved} of ${rows.length} (${first} on the first try) with ${bench.model}.`); return 0;
}

/** The same loop inside the app: it works in the background, talks as it goes, and asks with a card (button or voice). */
export function createBugLane({ paths, desk, say, show = () => {}, log = () => {}, open = openBench, solve = solveBug }) {
  let now = null;
  const ask = ({ title, body }) => new Promise((done) => { const ttlMs = 30 * 60_000, id = setTimeout(() => done({ ok: false }), ttlMs + 5000), end = (ok) => async () => { clearTimeout(id); done({ ok }); }; void show(`${title}\n${body}`); desk.holdForOwner('bug-fix', end(true), { title, line: body, ttlMs, no: end(false) }); void say(`${title} Say yes or no, or use the buttons.`); });
  const quiet = (l) => void show(l);
  return {
    busy: () => Boolean(now),
    stop() { if (!now) return false; now.abort(); return true; },
    async start({ dir, report }) {
      if (now) { await say('I am still working on another bug. Say "stop fixing" to drop it.'); return null; } now = new AbortController(); const signal = now.signal; await say('I will work on that bug in a copy, and ask before I touch your files.'); log('bug_lane', { started: true });
      return (async () => { let b = null; try { b = await open({ paths, opts: {}, log: quiet }); quiet(b.about); const test = projectTest(dir), r = await solve({ dir, report, test, suite: test, write: b.write, evidence: b.evidence(), ask, state: paths.state, signal, log: quiet, remember: async (x) => rememberFix(paths.state, x) }); quiet(resultLines(r).join('\n')); await say(r.status === 'solved' ? (r.applied ? 'Fixed, and the test passes.' : 'I found a fix. It is saved, and your files are as they were.') : r.status === 'stopped' ? 'Stopped. Your files are as they were.' : `I have not solved it yet. ${r.reason}`); log('bug_lane', { status: r.status, tries: r.tries.length }); return r; } catch (e) { await say(`I could not work on that bug: ${String(e.message).slice(0, 200)}`); log('bug_lane', { failed: String(e.message).slice(0, 200) }); return null; } finally { b?.shards?.close(); now = null; } })();
    },
  };
}
/** A project's own test command, where it plainly has one. */
export function projectTest(dir) {
  try { const s = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts?.test; if (s && !/no test specified/.test(s)) return 'npm test --silent'; } catch { /* not a Node project */ }
  if (['pytest.ini', 'conftest.py', 'tests/conftest.py'].some((f) => existsSync(join(dir, f)))) return 'python3 -m pytest -q'; if (existsSync(join(dir, 'go.mod'))) return 'go test ./...'; return existsSync(join(dir, 'Cargo.toml')) ? 'cargo test' : null;
}
