// Task identity (lib/task-identity.mjs) — FIXTURE-GRADE suite: the corpus is in-memory or
// in a temp dir; no model, hunt or network is involved, because the signal itself is pure
// deterministic machinery (canonicalization, hashing, token cosine). What is proven: the
// signature's three components, fingerprint stability under surface variation, the
// similarity gate and its guards (class, refs, lane, role, token floor, threshold), and
// corpus persistence/write-back semantics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalIntent, tokenCounts, tokenCosine, inputsSignature, taskSignature, taskFingerprint,
  createTaskCorpus, DEFAULT_NEAR_THRESHOLD, MIN_TOKENS_FOR_SIMILARITY,
} from '../lib/task-identity.mjs';

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };
const OUTCOME = { via: 'lib:lib-writer:8b', kind: 'library', model: 'lib-writer:8b', text: 'filed answer', usage: { prompt: 9, generated: 4 } };

test('canonicalization: case, punctuation and spacing do not mint a new task', () => {
  assert.equal(canonicalIntent('Write  a SUMMARY, please!'), 'write a summary please');
  assert.equal(
    taskFingerprint({ text: 'Write a one-paragraph summary of the routing design', role: 'writer' }),
    taskFingerprint({ text: 'write a one paragraph summary of the routing design.', role: 'writer' }),
  );
});

test('the signature carries the three spec components: intent, inputs class, method affinity', () => {
  const sig = taskSignature({ ...TASK, inputs: [{ kind: 'file', ref: 'notes.md' }] });
  assert.equal(sig.intent, canonicalIntent(TASK.text));
  assert.deepEqual(sig.inputs.class, 'file');
  assert.ok(sig.inputs.refsHash, 'named inputs contribute a refs hash');
  assert.equal(sig.method.role, 'writer');
  assert.equal(sig.method.lane, 'write'); // the fast route's own rule verdict for this text
});

test('inputs class: none / text / single kind / mixed, and refs separate same-class tasks', () => {
  assert.deepEqual(inputsSignature(undefined), { class: 'none', refsHash: null });
  assert.equal(inputsSignature('some text').class, 'text');
  assert.equal(inputsSignature([{ kind: 'url', ref: 'https://x' }, { kind: 'file', ref: 'a' }]).class, 'mixed');
  const a = taskFingerprint({ text: 'Summarize this file', inputs: [{ kind: 'file', ref: 'a.md' }] });
  const b = taskFingerprint({ text: 'Summarize this file', inputs: [{ kind: 'file', ref: 'b.md' }] });
  assert.notEqual(a, b);
  assert.throws(() => inputsSignature([{ kind: 'smoke-signal' }]), /unknown task input kind/);
});

test('token cosine: identical token sets score 1, disjoint sets score 0', () => {
  const a = tokenCounts('local first routing keeps data local');
  assert.ok(Math.abs(tokenCosine(a, a) - 1) < 1e-12, 'identical token sets score ~1');
  assert.equal(tokenCosine(a, tokenCounts('desert rain over phoenix tonight')), 0);
  const near = tokenCosine(a, tokenCounts('local first routing keeps the data local'));
  assert.ok(near > 0.9 && near < 1, `near phrasing scores high but not 1 (got ${near})`);
});

test('corpus: an unrecorded task is DIFFERENT; after record, the repeat is SAME by fingerprint', () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  assert.equal(corpus.lookup(TASK).verdict, 'DIFFERENT');
  corpus.record(TASK, OUTCOME);
  const hit = corpus.lookup(TASK);
  assert.equal(hit.verdict, 'SAME');
  assert.equal(hit.via, 'fingerprint');
  assert.equal(hit.score, 1);
  assert.equal(hit.entry.result.text, 'filed answer');
});

test('corpus: an honest rephrasing is SAME by similarity, with the score attached', () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  corpus.record(TASK, OUTCOME);
  const rephrase = { text: 'Write a one paragraph summary of why local first routing keeps the owner data on their machine', role: 'writer' };
  const hit = corpus.lookup(rephrase);
  assert.equal(hit.verdict, 'SAME');
  assert.equal(hit.via, 'similarity');
  assert.ok(hit.score >= DEFAULT_NEAR_THRESHOLD && hit.score < 1, `score in [threshold, 1): ${hit.score}`);
});

test('similarity guards: different role, lane, inputs class or refs defeat a near match', () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  corpus.record({ ...TASK, inputs: [{ kind: 'file', ref: 'a.md' }] }, OUTCOME);
  const nearText = 'Write a one paragraph summary of why local first routing keeps the owner data on their machine';
  // different role
  assert.equal(corpus.lookup({ text: nearText, role: 'coder', inputs: [{ kind: 'file', ref: 'a.md' }] }).verdict, 'DIFFERENT');
  // different inputs (no file at all)
  assert.equal(corpus.lookup({ text: nearText, role: 'writer' }).verdict, 'DIFFERENT');
  // same class, different file ref
  assert.equal(corpus.lookup({ text: nearText, role: 'writer', inputs: [{ kind: 'file', ref: 'b.md' }] }).verdict, 'DIFFERENT');
  // a genuinely different task under identical guards
  assert.equal(corpus.lookup({ text: 'Write a haiku about desert rain falling over Phoenix at night', role: 'writer', inputs: [{ kind: 'file', ref: 'a.md' }] }).verdict, 'DIFFERENT');
});

test('similarity floor: very short tasks match only by fingerprint', () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  corpus.record({ text: 'Summarize this', role: 'writer' }, OUTCOME);
  assert.ok(tokenCounts(canonicalIntent('Summarize this')).size < MIN_TOKENS_FOR_SIMILARITY);
  assert.equal(corpus.lookup({ text: 'Summarize that', role: 'writer' }).verdict, 'DIFFERENT');
  assert.equal(corpus.lookup({ text: 'Summarize this', role: 'writer' }).verdict, 'SAME');
});

test('record refreshes an existing fingerprint instead of duplicating it', () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  corpus.record(TASK, OUTCOME);
  corpus.record(TASK, { ...OUTCOME, text: 'refreshed answer' });
  assert.equal(corpus.size(), 1);
  assert.equal(corpus.lookup(TASK).entry.result.text, 'refreshed answer');
});

test('the corpus persists to disk and reloads with its verdicts intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'km-corpus-'));
  try {
    const file = join(dir, 'tasks.json');
    const first = createTaskCorpus({ file });
    first.record(TASK, OUTCOME);
    first.noteServed(first.lookup(TASK).entry);
    const second = createTaskCorpus({ file });
    const hit = second.lookup(TASK);
    assert.equal(hit.verdict, 'SAME');
    assert.equal(hit.entry.hits, 1);
    assert.equal(second.size(), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
