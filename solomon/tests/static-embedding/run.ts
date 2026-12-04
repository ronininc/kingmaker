#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import {
  loadStaticModel, embed, similarity, tokenize, wordpiece,
  buildRoutingTable, routeQuestion, ROUTE_THRESHOLD,
} from '../../server/src/intelligence/static-embedding.js';

// A model2vec model is a frozen matrix plus a tokenizer — no forward pass. This
// is what puts semantic routing at the CHEAP end of the ladder. But it is a bag
// of token vectors: it cannot see negation or word order, so every decision here
// is advisory and must refuse rather than guess.

const MODEL_DIR = join(homedir(), 'solomon-models', 'potion-base-8M');

function main(): void {
  let passed = 0;

  // SE-01: a missing model is reported, never faked.
  const absent = loadStaticModel('/nonexistent/path');
  assert.equal(absent.ok, false);
  assert.match(absent.reason, /deterministic routing still applies/i, 'must say what still works');
  console.log('PASS SE-01 a missing model degrades to deterministic routing and says so');
  passed += 1;

  // SE-01b: a TRUNCATED safetensors (valid header that over-declares its payload — e.g. an interrupted
  // download) must be REJECTED, never loaded as ok:true with a short/zero-padded matrix. Runs with no
  // real weights: we synthesize a header declaring a 10x2 F32 tensor (80 bytes) but write only 8.
  const badDir = mkdtempSync(join(tmpdir(), 'se-trunc-'));
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [10, 2], data_offsets: [0, 80] } }), 'utf8');
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(header.length));
  writeFileSync(join(badDir, 'model.safetensors'), Buffer.concat([lenBuf, header, Buffer.alloc(8)])); // 8 of 80 declared bytes
  const truncated = loadStaticModel(badDir);
  assert.equal(truncated.ok, false, 'a truncated safetensors must NOT load as ok:true');
  console.log('PASS SE-01b a truncated safetensors (header over-declares payload) is rejected, not loaded');
  passed += 1;

  const loaded = loadStaticModel(MODEL_DIR);
  if (!loaded.ok) {
    console.log(`SKIP remaining — weights not present at ${MODEL_DIR}`);
    console.log(`static embedding PASS (${passed}/2, model absent)`);
    return;
  }
  const model = loaded.model!;

  // SE-02: the matrix parsed correctly out of safetensors.
  assert.equal(model.dim, 256);
  assert.equal(model.matrix.length, 29528 * 256, 'the full vocab matrix must be loaded');
  assert.ok(model.vocab.size > 29000);
  console.log(`PASS SE-02 safetensors parsed: ${model.vocab.size} vocab x ${model.dim} dims`);
  passed += 1;

  // SE-03: WordPiece splits unknown words rather than discarding them.
  assert.deepEqual(wordpiece('the', model.vocab, model.unkId).length, 1);
  const split = wordpiece('unbelievably', model.vocab, model.unkId);
  assert.ok(split.length > 1, 'a long word should split into pieces, not become UNK');
  assert.ok(tokenize('should I raise prices', model).length >= 4);
  console.log('PASS SE-03 WordPiece splits unknown words into pieces instead of discarding them');
  passed += 1;

  // SE-04: THE POINT. Paraphrases are close; unrelated questions are far.
  const paraphrase = similarity(embed('should I raise prices', model), embed('is it time to increase my prices', model));
  const unrelated = similarity(embed('should I raise prices', model), embed('what is the weather tomorrow', model));
  assert.ok(paraphrase > 0.6, `paraphrases must be close, got ${paraphrase.toFixed(3)}`);
  assert.ok(unrelated < 0.3, `unrelated must be far, got ${unrelated.toFixed(3)}`);
  assert.ok(paraphrase > unrelated * 3, 'the gap must be decisive, not marginal');
  console.log(`PASS SE-04 paraphrase ${paraphrase.toFixed(2)} vs unrelated ${unrelated.toFixed(2)} — a decisive gap`);
  passed += 1;

  // SE-05: routing matches real phrasings the operator would actually use.
  // NOTE: there is deliberately no 'calculation' route — rung 1's parser answers
  // arithmetic exactly at 0.10ms, so a semantic route for it would be worse.
  const table = buildRoutingTable([
    { name: 'pricing', examples: ['should I raise prices', 'how do I price my menu', 'what should I charge customers', 'is my pricing right', 'price increase strategy'] },
    { name: 'supplier', examples: ['how do I negotiate with my supplier', 'find a cheaper vendor', 'supplier contract terms', 'my vendor raised costs', 'sourcing and procurement'] },
    { name: 'margin', examples: ['what is a good profit margin', 'how do I improve margin', 'gross margin benchmark', 'my costs are eating profit'] },
  ], model);
  assert.equal(routeQuestion('is it time to put my prices up', table).route, 'pricing');
  assert.equal(routeQuestion('my vendor keeps raising costs', table).route, 'supplier');
  assert.equal(routeQuestion('can I get a better deal from my wholesaler', table).route, 'supplier');
  assert.equal(routeQuestion('what margin should I be making', table).route, 'margin');
  console.log('PASS SE-05 real paraphrasings route correctly across pricing, supplier and margin');
  passed += 1;

  // SE-06: THE REFUSAL. An unrelated question claims no route.
  for (const q of ['who won the world cup in 1998', 'what is the weather tomorrow', 'how do I fix my car']) {
    const decision = routeQuestion(q, table);
    assert.equal(decision.route, null, `"${q}" must claim no route, got ${decision.route}`);
    assert.match(decision.reason, /threshold|ambiguous/i);
  }
  console.log('PASS SE-06 unrelated questions claim no route and explain why');
  passed += 1;

  // SE-07: an AMBIGUOUS winner is refused too. A near-tie is not a decision.
  const confusable = buildRoutingTable([
    { name: 'a', examples: ['pricing strategy for products'] },
    { name: 'b', examples: ['product pricing strategy'] },
  ], model);
  const tie = routeQuestion('strategy for pricing products', confusable);
  assert.equal(tie.route, null, 'two near-identical routes must produce no decision');
  assert.match(tie.reason, /ambiguous/i);
  console.log('PASS SE-07 a near-tie between routes is refused rather than broken arbitrarily');
  passed += 1;

  // SE-08: speed. This must be cheap or it does not belong at this rung.
  const started = Date.now();
  for (let i = 0; i < 300; i += 1) routeQuestion('should I raise my prices this quarter', table);
  const perCall = (Date.now() - started) / 300;
  assert.ok(perCall < 3, `routing must be sub-3ms, measured ${perCall.toFixed(2)}ms`);
  assert.equal(ROUTE_THRESHOLD, 0.50);
  console.log(`PASS SE-08 routing costs ${perCall.toFixed(2)}ms per decision with no model inference`);
  passed += 1;

  console.log(`static embedding PASS (${passed}/9)`);
}
main();
