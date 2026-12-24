// The coding edge-case index: its shape, and proof that every demo really breaks and is really fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../catalog/edge-cases/', import.meta.url));
const FREQUENCY = ['very-common', 'common', 'occasional', 'rare'];
const LEVELS = ['basic', 'intermediate', 'advanced'];
const LANGS = ['js', 'ts', 'py', 'sh', 'sql', 'go', 'rust', 'java', 'c', 'cpp', 'swift', 'any'];
const FIELDS = ['id', 'title', 'langs', 'frequency', 'level', 'signals', 'code', 'cause', 'check', 'fix', 'demo'];
// Demos are run as files with these names, so node demos are ES modules.
const RUNNERS = {
  node: { bin: process.execPath, file: 'demo.mjs' },
  python3: { bin: 'python3', file: 'demo.py' },
  bash: { bin: 'bash', file: 'demo.sh' },
};
const DEMO_TOPICS = ['javascript', 'python', 'shell', 'sql'];
const PARALLEL = 4;
const TIMEOUT_MS = 15_000; // generous for a loaded machine; each demo is meant to take well under 5 s

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
const index = readJson('index.json');
const topics = index.files.map((file) => ({ file, ...readJson(file) }));
const entries = topics.flatMap((t) => t.entries.map((e) => ({ ...e, topic: t.topic })));

test('index lists every topic file', () => {
  assert.equal(index.schema, 'kingmaker.edge-cases/1');
  assert.ok(index.basis.length > 0);
  const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
  assert.deepEqual([...index.files].sort(), onDisk);
  for (const t of topics) assert.equal(`${t.topic}.json`, t.file);
});

test('entries have the full schema and unique ids', () => {
  const seen = new Set();
  for (const e of entries) {
    const at = `${e.topic}/${e.id}`;
    assert.match(e.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, at);
    assert.ok(!seen.has(e.id), `duplicate id ${at}`);
    seen.add(e.id);
    for (const key of Object.keys(e)) assert.ok(key === 'topic' || FIELDS.includes(key), `${at}: unknown field ${key}`);
    for (const key of ['title', 'cause', 'check', 'fix']) {
      assert.ok(typeof e[key] === 'string' && e[key].trim(), `${at}: ${key}`);
      assert.ok(e[key].length <= 320, `${at}: ${key} is too long for a small model`);
    }
    assert.ok(e.langs.length && e.langs.every((l) => LANGS.includes(l)), `${at}: langs`);
    assert.ok(FREQUENCY.includes(e.frequency), `${at}: frequency`);
    assert.ok(LEVELS.includes(e.level), `${at}: level`);
    assert.ok(Array.isArray(e.signals), `${at}: signals`);
    assert.ok(e.signals.length || e.code?.length, `${at}: nothing to match on`);
    if (e.demo) {
      assert.ok(RUNNERS[e.demo.run], `${at}: demo.run`);
      for (const side of ['bad', 'good']) {
        assert.ok(e.demo[side].trim().split('\n').length < 15, `${at}: ${side} demo is too long`);
      }
      assert.notEqual(e.demo.bad, e.demo.good, at);
    }
  }
});

test('each topic runs from most to least common', () => {
  for (const t of topics) {
    const ranks = t.entries.map((e) => FREQUENCY.indexOf(e.frequency));
    ranks.forEach((r, i) => assert.ok(i === 0 || r >= ranks[i - 1], `${t.topic}: ${t.entries[i].id} is out of order`));
  }
});

test('every pattern compiles, is specific, and is fast', () => {
  // Long runs that make a badly nested pattern blow up.
  const hostile = ['a', ' ', '\n', '(', '[', "'", '{a ', '=a ', 'for a in ', '0', '.a'].map((s) => `${s.repeat(3000)}!`);
  const ordinary = 'ok 12 - adds two numbers\nerror: test failed\n# pass 3\nTests: 4 passed\nerror\nfailed';
  for (const e of entries) {
    for (const source of [...e.signals, ...(e.code ?? [])]) {
      const re = new RegExp(source, 'i');
      assert.ok(!re.test(''), `${e.id}: ${source} matches empty text`);
      const start = performance.now();
      for (const text of hostile) re.test(text);
      assert.ok(performance.now() - start < 1500, `${e.id}: ${source} is slow`);
    }
    for (const source of e.signals) {
      assert.ok(!new RegExp(source, 'i').test(ordinary), `${e.id}: ${source} matches ordinary test output`);
    }
  }
});

test('script and SQL topics are mostly backed by demos', () => {
  for (const t of topics.filter((x) => DEMO_TOPICS.includes(x.topic))) {
    const withDemo = t.entries.filter((e) => e.demo).length;
    assert.ok(withDemo / t.entries.length >= 0.8, `${t.topic}: ${withDemo} of ${t.entries.length} have demos`);
  }
});

function runDemo(run, source) {
  const { bin, file } = RUNNERS[run];
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-case-'));
  fs.writeFileSync(path.join(cwd, file), source);
  // A child must not inherit this test runner's reporting mode or the caller's interpreter options.
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONSAFEPATH', 'PYTHONWARNINGS', 'BASH_ENV', 'FORCE_COLOR']) delete env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [file], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { output += s; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, TIMEOUT_MS);
    const finish = () => { clearTimeout(timer); fs.rmSync(cwd, { recursive: true, force: true }); };
    child.on('error', (err) => { finish(); reject(err); });
    child.on('close', (code) => { finish(); resolve({ code, output, timedOut }); });
  });
}

test('demos: bad fails with a matching signal, good passes', { concurrency: PARALLEL }, async (t) => {
  const missing = new Set(Object.keys(RUNNERS).filter((r) => spawnSync(RUNNERS[r].bin, ['--version']).status !== 0));
  await Promise.all(entries.filter((e) => e.demo).map((e) => (
    t.test(e.id, { skip: missing.has(e.demo.run) && `${e.demo.run} is not installed` }, async () => {
      const bad = await runDemo(e.demo.run, e.demo.bad);
      assert.ok(!bad.timedOut, 'bad demo hung');
      assert.ok(typeof bad.code === 'number' && bad.code !== 0, `bad demo should exit non-zero, got ${bad.code}\n${bad.output}`);
      if (e.signals.length) {
        assert.ok(e.signals.some((s) => new RegExp(s, 'i').test(bad.output)), `no signal matches the bad output:\n${bad.output}`);
      }
      const good = await runDemo(e.demo.run, e.demo.good);
      assert.ok(!good.timedOut, 'good demo hung');
      assert.equal(good.code, 0, `good demo should pass:\n${good.output}`);
    })
  )));
});
