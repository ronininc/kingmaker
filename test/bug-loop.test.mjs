// The bug loop with a scripted model: every step is real (copy, sandbox, test runs, rules, apply) except the thinking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEdits, bugRequest, copyProject, createRunner, failingNames, failureText, findSandbox, isProtected, locate, parseAnswer, projectFiles, signatureOf, solveBug } from '../lib/bug-loop.mjs';
import { captionText, createEvidence, createSorter, loadLearned, matchEdgeCases, passages, plainPage, rememberFix, soundSorter } from '../lib/bug-evidence.mjs';
import { createBugLane, parseFixArgs, pickCoder, projectTest, resultLines } from '../lib/bug-cli.mjs';

const BUGS = JSON.parse(readFileSync(new URL('../catalog/bug-bench.json', import.meta.url), 'utf8')).bugs, bug = (id) => BUGS.find((b) => b.id === id), real = findSandbox(), OPEN = { name: 'none (test)', wrap: () => [] }, box = real ?? OPEN;
const edit = (file, find, replace, cause = 'a cause') => `CAUSE: ${cause}\nFILE: ${file}\n<<<<<<< FIND\n${find}\n=======\n${replace}\n>>>>>>> REPLACE\n`;
const GOOD = {
  'page-count': edit('pages.mjs', 'Math.floor', 'Math.ceil'), 'score-order': edit('scores.mjs', 'scores.sort().reverse()', '[...scores].sort((a, b) => b - a)'),
  'zero-discount': edit('price.mjs', 'options.discount ||', 'options.discount ??') + edit('price.mjs', 'options.tax ||', 'options.tax ??'),
  'lost-saves': edit('save.mjs', '  items.forEach(async (item) => {', '  for (const item of items) {') + edit('save.mjs', '  });', '  }'), 'sticky-regex': edit('check.mjs', '$/gi', '$/i'),
  'shared-default': edit('settings.mjs', '{ ...DEFAULTS }', 'structuredClone(DEFAULTS)'), 'double-charge': edit('pay.mjs', '  const receipt = await bank.take(amount);\n  done.set(orderId, receipt);', '  const receipt = bank.take(amount).catch((e) => { done.delete(orderId); throw e; });\n  done.set(orderId, receipt);'),
  'split-letters': edit('read.mjs', "  let text = '';", "  let text = '';\n  const d = new TextDecoder();") + edit('read.mjs', "chunk.toString('utf8')", 'd.decode(chunk, { stream: true })'),
  'growing-list': edit('cart.py', 'def add(item, cart=[]):', 'def add(item, cart=None):\n    if cart is None:\n        cart = []'), 'late-lambda': edit('buttons.py', 'lambda: press(name)', 'lambda name=name: press(name)'),
  'money-split': edit('split.py', '    share = round(total_cents / people)\n    return [share] * people', '    share, left = divmod(total_cents, people)\n    return [share + (1 if i < left else 0) for i in range(people)]'), 'used-up': edit('stats.py', 'values = readings(lines)', 'values = list(readings(lines))') };
function lay(t, files) { const root = mkdtempSync(join(tmpdir(), 'km-fix-')), dir = join(root, 'p'); t.after(() => rmSync(root, { recursive: true, force: true })); for (const [f, x] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), x); } return { root, dir, state: join(root, 'state') }; }
function play(t, b, answers, o = {}) {
  const at = lay(t, b.files), sent = [], asked = [], lines = []; let i = 0;
  const go = (more = {}) => solveBug({ dir: at.dir, report: b.report, test: b.test, state: at.state, sandbox: box, write: async (m) => { sent.push(m); const a = answers[Math.min(i, answers.length - 1)]; i += 1; return typeof a === 'function' ? a(at) : a; }, ask: async (q) => { asked.push(q); return { ok: o.answer !== 'no' }; }, log: (l) => lines.push(l), timeoutMs: 15_000, maxTries: answers.length, ...o, ...more });
  return { ...at, sent, asked, lines, go, read: (f) => readFileSync(join(at.dir, f), 'utf8') };
}

test('every planted bug fails as planted, and a true fix passes both its shown and its hidden test', async (t) => {
  assert.deepEqual(BUGS.map((b) => b.id).sort(), Object.keys(GOOD).sort());
  await Promise.all(BUGS.map(async (b) => { const p = play(t, b, [GOOD[b.id]], { apply: false }), r = await p.go(); assert.equal(r.status, 'solved', `${b.id}: ${JSON.stringify(r.tries)}`);
    const c = copyProject(p.dir, join(p.root, 'c'), Object.keys(b.files)), run = createRunner({ root: c, sandbox: box }); for (const [f, x] of Object.entries(b.hidden)) writeFileSync(join(c, f), x); assert.notEqual((await run(b.hiddenTest, c)).code, 0, `${b.id}: the hidden test must fail on the bug`); for (const [f, x] of r.changes) writeFileSync(join(c, f), x); const h = await run(b.hiddenTest, c); assert.equal(h.code, 0, `${b.id}: ${h.out}`); }));
});
test('it tries, rules out, tries again, then asks once and applies', async (t) => {
  const p = play(t, bug('score-order'), [edit('scores.mjs', 'scores.sort()', 'scores.sort(undefined)', 'The list is changed'), edit('scores.mjs', 'nothing like this', 'x'), GOOD['score-order']]), learned = [], r = await p.go({ remember: async (x) => learned.push(x) });
  assert.equal(r.status, 'solved'); assert.equal(r.applied, true); assert.equal(r.tries.length, 3); assert.match(p.read('scores.mjs'), /b - a/); assert.equal(p.asked.length, 1); assert.match(p.asked[0].body, /b - a/);
  assert.match(p.sent[1].user, /ALREADY TRIED[\s\S]*The list is changed/); assert.match(p.sent[2].user, /could not be used: The FIND text is not in/); assert.match(p.sent[1].user, /it was undone\. The files are as shown above/); assert.equal(learned.length, 1); assert.ok(existsSync(r.patch)); assert.ok(!existsSync(join(r.home, 'box')));
});
test('a change that fixes some of the tests is kept and built on, and dropped if it leads nowhere', async (t) => {
  const half = edit('scores.mjs', 'scores.sort().reverse()', 'scores.sort((a, b) => b - a)'), p = play(t, bug('score-order'), [half, edit('scores.mjs', 'scores.sort((a, b)', '[...scores].sort((a, b)')]), r = await p.go();
  assert.equal(r.status, 'solved', JSON.stringify(r.tries)); assert.match(r.tries[0].result, /better: 1 of 2 fixed, still failing: the list given/); assert.match(p.sent[1].user, /another cause: the list given is left alone/); assert.ok(!/(ok \d+ -|✔) highest first/.test(p.sent[1].user)); assert.match(p.sent[1].user, /(not ok 2 -|✖) the list given/); assert.match(p.sent[1].user, /scores\.sort\(\(a, b\)/); assert.match(p.read('scores.mjs'), /\[\.\.\.scores\]\.sort/); assert.match(r.diff, /-  return scores\.sort\(\)\.reverse/);
  const lost = play(t, bug('score-order'), [half, ...Array(6).fill('nothing'), GOOD['score-order']]), s = await lost.go(); assert.equal(s.status, 'solved'); assert.match(lost.lines.join('\n'), /led nowhere/);
});
test('a No leaves the files alone; so does a file that changed meanwhile', async (t) => {
  const b = bug('page-count'), p = play(t, b, [GOOD['page-count']], { answer: 'no' }), r = await p.go(); assert.equal(r.applied, false); assert.equal(p.read('pages.mjs'), b.files['pages.mjs']);
  const q = play(t, b, [GOOD['page-count']]), s = await q.go({ ask: async () => { writeFileSync(join(q.dir, 'pages.mjs'), '// mine'); return { ok: true }; } }); assert.equal(s.applied, false); assert.match(s.reason, /changed while I was working/); assert.equal(q.read('pages.mjs'), '// mine');
});
test('a fix that was found but missed is offered again without looking for it again, and so is a test already confirmed', async (t) => {
  const b = bug('page-count'), p = play(t, b, [GOOD['page-count']], { answer: 'no' }), r = await p.go(); assert.match(resultLines(r).join('\n'), /asked again: kingmaker fix --resume bug-/); assert.equal(p.asked[0].timeoutMs, 1_800_000);
  const s = await p.go({ resume: r.id, test: null, report: '', ask: async () => ({ ok: true }), write: async () => { throw Error('it must not think again'); } }); assert.equal(s.applied, true); assert.match(p.read('pages.mjs'), /ceil/); assert.equal(s.tries.length, 1);
  const files = { 'package.json': b.files['package.json'], 'pages.mjs': b.files['pages.mjs'] }, mine = "```js\nimport test from 'node:test'; import assert from 'node:assert/strict'; import { pageCount } from './pages.mjs';\ntest('last page', () => assert.equal(pageCount(11, 5), 3));\n```", q = play(t, { ...b, files, test: null }, [mine, GOOD['page-count']]); let n = 0;
  const one = await q.go({ ask: async () => ({ ok: (n += 1) === 1 }) }), titles = []; assert.equal(one.applied, false); const two = await q.go({ resume: one.id, ask: async (x) => { titles.push(x.title); return { ok: true }; }, write: async () => { throw Error('no'); } }); assert.equal(two.applied, true); assert.deepEqual(titles, ['Apply this fix?']);
});
test('a fix cannot pass by changing the test, the settings or a file it was not shown', async (t) => {
  const p = play(t, bug('page-count'), [edit('main.test.mjs', 'pageCount(11, 5), 3', 'pageCount(11, 5), 2'), 'CAUSE: x\nFILE: package.json\n```json\n{}\n```', edit('../../etc/hosts', 'a', 'b')]), r = await p.go();
  assert.equal(r.status, 'unsolved'); assert.match(r.tries[0].result, /may not be changed/); assert.match(r.tries[1].result, /may not be changed/); assert.match(r.tries[2].result, /may not be changed|not one of the files shown/); assert.equal(p.asked.length, 0);
  for (const f of ['test/a.js', 'a.spec.ts', 'x_test.go', '.github/w.yml', 'jest.config.js', 'tests/x.py', '.env']) assert.ok(isProtected(f), f); for (const f of ['src/contest.js', 'latest.py', 'lib/tester/x.js']) assert.ok(!isProtected(f), f);
});
test('a fix that breaks something else is not a fix', async (t) => {
  const b = { ...bug('page-count'), files: { ...bug('page-count').files, 'other.test.mjs': "import test from 'node:test'; import assert from 'node:assert/strict'; import { page } from './pages.mjs';\ntest('pages still cut', () => assert.deepEqual(page([1, 2, 3], 2, 2), [3]));\n" } };
  const p = play(t, b, [edit('pages.mjs', 'Math.floor', 'Math.ceil') + edit('pages.mjs', '(number - 1)', 'number'), GOOD['page-count']]), r = await p.go({ suite: 'node --test' }); assert.equal(r.tries.length, 2); assert.match(r.tries[0].result, /breaks: pages still cut/); assert.equal(r.status, 'solved');
});
test('repeats are noticed, a hang is a failure, and out of tries it says what it ruled out and can carry on', async (t) => {
  const same = edit('pages.mjs', 'Math.floor(total / size)', 'Math.round(total / size)', 'Rounding'), p = play(t, bug('page-count'), [same, same, edit('pages.mjs', '  return Math.floor(total / size);', '  while (true) {}')], { timeoutMs: 2500 }), r = await p.go();
  assert.equal(r.status, 'unsolved'); assert.match(r.tries[1].result, /same change/); assert.match(r.tries[2].failure, /did not finish/); assert.match(resultLines(r).join('\n'), /Ruled out:[\s\S]*Rounding[\s\S]*--resume bug-/);
  const again = await p.go({ resume: r.id, maxTries: 1, write: async ({ user }) => { assert.match(user, /Rounding/); return GOOD['page-count']; } }); assert.equal(again.status, 'solved'); assert.equal(again.tries.length, 4);
});
test('with no failing test it writes one, and the owner says if it is the bug', async (t) => {
  const b = bug('page-count'), files = { 'package.json': b.files['package.json'], 'pages.mjs': b.files['pages.mjs'] }, mine = "```js\nimport test from 'node:test'; import assert from 'node:assert/strict'; import { pageCount } from './pages.mjs';\ntest('last page', () => assert.equal(pageCount(11, 5), 3));\n```";
  const p = play(t, { ...b, files, test: null, report: 'pageCount in pages.mjs leaves out the last page' }, ["```js\nimport './nope.mjs';\n```", mine, GOOD['page-count']]), r = await p.go(); assert.equal(r.status, 'solved'); assert.equal(p.asked.length, 2); assert.match(p.asked[0].title, /Is this the bug/); assert.match(p.sent[1].user, /it broke instead of failing a check/); assert.ok(!existsSync(join(p.dir, 'kingmaker-repro.test.mjs')));
  const q = play(t, { ...b, files, test: null }, [mine], { answer: 'no' }), s = await q.go(); assert.equal(s.status, 'not-reproduced'); assert.equal((await play(t, { ...b, files: { ...b.files, 'pages.mjs': b.files['pages.mjs'].replace('floor', 'ceil') }, report: '' }, ['x']).go()).status, 'not-reproduced');
});
test('without a sandbox nothing runs until the owner says so', async (t) => {
  const p = play(t, bug('page-count'), [GOOD['page-count']], { answer: 'no' }), r = await p.go({ sandbox: null }); assert.equal(r.status, 'stopped'); assert.equal(p.sent.length, 0); assert.match(p.asked[0].title, /without a sandbox/);
});
test('the sandbox holds: no writes outside, no network, no keys', { skip: real ? false : 'no sandbox on this machine' }, async (t) => {
  const { root } = lay(t, { 'a.txt': 'x' }), out = join(homedir(), `.km-escape-${process.pid}`); process.env.KM_TEST_API_KEY = 'secret'; t.after(() => { delete process.env.KM_TEST_API_KEY; rmSync(out, { force: true }); }); const run = createRunner({ root: join(root, 'p'), sandbox: real });
  await run(`echo x > "${out}"`, join(root, 'p')); assert.ok(!existsSync(out)); assert.equal((await run('echo x > ok.txt && cat ok.txt', join(root, 'p'))).code, 0);
  const net = await run(`"${process.execPath}" -e "fetch('http://127.0.0.1:9').catch(e=>console.log(e.cause.code)); require('net').connect(53,'1.1.1.1').on('error',e=>console.log(e.code)).on('connect',()=>console.log('CONNECTED'))"; env`, join(root, 'p')); assert.ok(!/CONNECTED|KM_TEST_API_KEY|secret/.test(net.out), net.out);
});
test('stopping ends it at once and leaves nothing running', async (t) => { const stop = new AbortController(), p = play(t, bug('page-count'), [() => { stop.abort(); return GOOD['page-count']; }]), r = await p.go({ signal: stop.signal }); assert.equal(r.status, 'stopped'); assert.equal(p.asked.length, 0); });
test('answers are read in the forms small models use, and edits must match one place', () => {
  assert.deepEqual(parseAnswer('CAUSE: off by one\n\n**FILE: `a.js`**\n```js\n<<<<<<< FIND\nx\n=======\ny\n>>>>>>> REPLACE\n```'), { cause: 'off by one', edits: [{ file: 'a.js', find: 'x', replace: 'y' }] }); assert.equal(parseAnswer('CAUSE: z\nFILE: ./a.py\n```python\nx = 1\n```').edits[0].whole, 'x = 1\n');
  const shown = new Map([['src/a.js', { whole: true }]]), read = () => 'if (a) {\n    go(1);\n}\nend();\nend();\n', ap = (e) => applyEdits(e, { read, shown }).get('src/a.js');
  assert.equal(ap([{ file: 'a.js', find: 'go(1);', replace: "go('$&');" }]), "if (a) {\n    go('$&');\n}\nend();\nend();\n"); assert.equal(ap([{ file: 'src/a.js', find: 'if (a) {\n  go(1);\n}', replace: 'if (b) {\n  go(2);\n}' }]).slice(0, 8), 'if (b) {'); assert.throws(() => ap([{ file: 'a.js', find: 'end();', replace: '' }]), /2 times/); assert.throws(() => ap([{ file: 'a.js', find: 'go(1);', replace: 'go(1);' }]), /exactly as it was/);
});
test('what leaves the machine is only the bare error, and failures are read right', () => {
  const s = signatureOf("/Users/ann/secret-app/x.js:4\nTypeError: Cannot read properties of undefined (reading 'cardNumber')\n    at pay (/Users/ann/secret-app/x.js:4:9)"); assert.match(s, /^TypeError: Cannot read properties of undefined/); assert.ok(!/\bann\b|secret|cardNumber|\d/.test(s)); assert.equal(signatureOf('Error: order for Jane Doe at acme_corp failed'), 'Error: order for at failed');
  assert.deepEqual([...failingNames('not ok 1 - a b\nok 2 - c\nnot ok 3 - d # TODO x\nFAILED tests/t.py::q - boom\n--- FAIL: TestX (0.1s)')], ['a b', 'tests/t.py::q', 'TestX']); assert.ok(failureText(`${'noise\n'.repeat(5000)}AssertionError: 1 != 2\n${'noise\n'.repeat(5000)}`).includes('1 != 2'));
});
test('a project copy skips what it should, and links out of it are not followed', (t) => {
  const { dir, root } = lay(t, { 'a.js': '1', '.env': 'KEY=1', 'node_modules/x/i.js': '1', 'src/b.js': "import '../a.js'" }); writeFileSync(join(root, 'out.js'), 'x'); symlinkSync(join(root, 'out.js'), join(dir, 'l.js')); assert.deepEqual(projectFiles(dir), ['a.js', 'src/b.js']);
  assert.equal(locate({ root: dir, files: ['a.js', 'src/b.js'], out: `at x (${dir}/src/b.js:1:1)` }).code[0], 'src/b.js');
});
const EDGE = [{ id: 'z', topic: 'javascript', title: 'Rare thing', langs: ['js'], frequency: 'rare', signals: ['TypeError'], cause: 'c', check: 'k', fix: 'f', within: 2 }, { id: 'a', topic: 'javascript', title: 'Common thing', langs: ['js'], frequency: 'very-common', signals: ['TypeError'], cause: 'c', check: 'k', fix: 'f', within: 0 }, { id: 'p', topic: 'python', title: 'Py', langs: ['py'], frequency: 'very-common', signals: ['TypeError'], cause: 'c', check: 'k', fix: 'f', within: 0 }];
test('known breaks: right language, commonest first; the deeper places are opened only as tries fail', async (t) => {
  assert.deepEqual(matchEdgeCases(EDGE, { failure: 'TypeError: x', lang: 'js' }).map((e) => e.id), ['a', 'z']); const { root } = lay(t, { a: '' }), calls = [], c = { failure: 'TypeError: bad thing happened here', signature: 'TypeError bad thing happened', report: '', lang: 'js', code: '' };
  const ev = createEvidence({ state: root, edgeCases: EDGE, approved: ['https://docs.example.com', 'https://www.youtube.com'], shards: { search: async () => { calls.push('k'); return [{ text: 'from the library' }]; } }, search: async ({ request }) => { calls.push(`w:${request}`); return [{ url: 'https://docs.example.com/x' }]; }, fetchImpl: async () => new Response('<script>bad thing happened</script><p>TypeError when a bad thing happened here: do this</p>', { headers: { 'content-type': 'text/html' } }), videos: async (q) => { calls.push(`v:${q}`); return [{ title: 'V', url: 'u', text: 'the typeerror bad thing happened here is solved so' }]; } });
  const kinds = async (depth, turn) => (await ev.at({ ...c, depth, turn })).map((x) => x.kind.split(' ')[0]); assert.deepEqual(await kinds(0, 0), ['very-common', 'rare']); assert.equal(calls.length, 0); assert.ok((await kinds(1, 2)).includes('knowledge')); assert.deepEqual(calls, ['k']); assert.ok((await kinds(2, 4)).includes('web')); assert.ok((await kinds(3, 6)).includes('video')); await kinds(3, 8); assert.deepEqual(calls, ['k', 'w:js TypeError bad thing happened', 'v:js TypeError bad thing happened fix']);
  const lines = [], shut = createEvidence({ state: root, edgeCases: EDGE, approved: [], fetchImpl: async () => { throw Error('no network'); }, videos: async () => { throw Error('no'); }, log: (l) => lines.push(l) }); await shut.at({ ...c, depth: 3, turn: 6 }); assert.match(lines.join('\n'), /no sites are approved[\s\S]*YouTube is not approved/);
});
test('a page cannot lead off the approved sites', async (t) => { const { root } = lay(t, { a: '' }), went = [], lines = [], ev = createEvidence({ state: root, edgeCases: EDGE, approved: ['https://ok.example'], search: async () => [{ url: 'https://ok.example/a' }], fetchImpl: async (u) => { went.push(String(u)); return new Response(null, { status: 302, headers: { location: 'https://evil.example/b' } }); }, log: (l) => lines.push(l) }); await ev.at({ failure: 'TypeError', signature: 'TypeError', lang: 'js', depth: 2, turn: 4, report: '' }); assert.deepEqual(went, ['https://ok.example/a']); assert.match(lines.join(), /not approved/); });
test('what was solved here comes first next time', async (t) => { const { root } = lay(t, { a: '' }), f = { signature: 'TypeError bad', cause: 'It was null', diff: '+fix', lang: 'js' }; rememberFix(root, f); rememberFix(root, f); assert.equal(loadLearned(root)[0].seen, 2); assert.equal((await createEvidence({ state: root, edgeCases: EDGE }).at({ failure: 'TypeError', signature: 'TypeError bad', lang: 'js', depth: 0, turn: 0, report: '' }))[0].kind, 'solved here before'); });
const jev = (answer) => async (_u, o) => { const m = JSON.parse(o.body), l = answer(m); return Response.json({ message: { content: l }, logprobs: [{ top_logprobs: [{ token: l, logprob: -0.1 }] }] }); };
test('the sorter is checked before it is trusted, and only ever changes the order', async () => {
  const lines = [], answer = (m) => (m.model.includes('jev') ? 'itz' : /nine/.test(m.messages[1].content) ? 'B' : 'A'); assert.equal(await soundSorter(['open-jev-2b:x', 'coder:7b'], { fetchImpl: jev(answer), fallback: 'coder:7b', log: (l) => lines.push(l) }), 'coder:7b'); assert.match(lines[0], /failed a two-question check/);
  assert.deepEqual((await createSorter({ model: 'm', fetchImpl: jev(() => 'B') }).likeliest('x', EDGE)).map((e) => e.id), ['a', 'z', 'p']); assert.deepEqual((await createSorter({ model: 'm', fetchImpl: async () => { throw Error('down'); } }).likeliest('x', EDGE)).map((e) => e.id), ['z', 'a', 'p']);
});
test('pages and captions become plain words', () => { assert.equal(plainPage('<style>x</style><p>a &lt; b</p>'), 'a < b'); assert.equal(captionText('WEBVTT\n\n00:01 --> 00:02\n<c>hello</c>\n\n00:02 --> 00:03\nhello\nworld'), 'hello\nworld'); assert.equal(passages('nothing\n', 'one two three four').length, 0); });
test('the command: options, the model it picks, and a bug named in plain words', (t) => {
  assert.deepEqual([parseFixArgs(['it', 'breaks', '--test', 'npm t']).report, parseFixArgs(['x']).tries, parseFixArgs(['--self-test']).tries], ['it breaks', 40, 8]); for (const bad of [[], ['x', '--tries', '0'], ['x', '--wat'], ['x', '--dir']]) assert.throws(() => parseFixArgs(bad));
  assert.equal(pickCoder([{ name: 'big-chat:70b', size: 40 }, { name: 'coder:1b', size: 1 }, { name: 'coder:7b', size: 5 }, { name: 'open-jev-coder', size: 9 }]), 'coder:7b'); assert.throws(() => pickCoder([{ name: 'nomic-embed-text' }]), /no model here/);
  const { dir } = lay(t, { a: '' }); assert.equal(bugRequest(`fix the crash in ${dir}.`).dir, dir); assert.equal(bugRequest(`"${dir}" is broken, please fix it`).dir, dir); for (const no of ['fix the crash', `open ${dir}`, `fix the bug in ${homedir()}`]) assert.equal(bugRequest(no), null);
});
test('in the app: it asks with a card and only a yes applies; one bug at a time; it can be stopped', async (t) => {
  const b = bug('page-count'), at = lay(t, { ...b.files, 'package.json': '{"type":"module","scripts":{"test":"node --test main.test.mjs"}}' }), said = [], cards = []; assert.equal(projectTest(at.dir), 'npm test --silent');
  const lane = (word) => createBugLane({ paths: { state: at.state }, desk: { holdForOwner: (kind, yes, o) => { cards.push([kind, o.title]); setTimeout(word === 'yes' ? yes : o.no, 5); } }, say: async (l) => { said.push(l); }, open: async () => ({ about: '', write: async () => GOOD['page-count'], evidence: () => ({ at: async () => [] }) }), solve: (o) => solveBug({ ...o, sandbox: box }) });
  const no = await (await lane('no').start({ dir: at.dir, report: b.report })); assert.equal(no.applied, false); assert.match(readFileSync(join(at.dir, 'pages.mjs'), 'utf8'), /floor/);
  const L = lane('yes'), first = L.start({ dir: at.dir, report: b.report }); assert.equal(await L.start({ dir: at.dir, report: 'x' }), null); assert.equal((await first).applied, true); assert.match(readFileSync(join(at.dir, 'pages.mjs'), 'utf8'), /ceil/); assert.deepEqual(cards.at(-1), ['bug-fix', 'Apply this fix?']); assert.equal(L.busy(), false); assert.equal(bugRequest(`do not fix the bug in ${at.dir}`), null);
});
