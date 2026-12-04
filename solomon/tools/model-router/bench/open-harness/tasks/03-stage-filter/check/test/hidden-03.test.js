import assert from "node:assert/strict";
import test from "node:test";

import * as pipeline from "../src/pipeline.js";

const d = (id, stage, amountCents) => ({ id, stage, amountCents, discountPct: 0 });

test("hidden: dealsInStage is exported", () => {
  assert.equal(typeof pipeline.dealsInStage, "function");
});

test("hidden: filters case-insensitively and sorts by value, stable on ties", () => {
  const deals = [d("a", "won", 100), d("b", "lead", 900), d("c", "won", 500), d("e", "won", 100), d("f", "lost", 700)];
  assert.deepEqual(pipeline.dealsInStage(deals, "Won").map((deal) => deal.id), ["c", "a", "e"]);
  assert.deepEqual(pipeline.dealsInStage(deals, "LEAD").map((deal) => deal.id), ["b"]);
  assert.deepEqual(pipeline.dealsInStage(deals, "proposal"), []);
});

test("hidden: unknown stage throws", () => {
  assert.throws(() => pipeline.dealsInStage([], "maybe"));
});

test("hidden: input is not mutated", () => {
  const deals = [d("a", "won", 100), d("c", "won", 500)];
  const before = deals.map((deal) => deal.id);
  pipeline.dealsInStage(deals, "won");
  assert.deepEqual(deals.map((deal) => deal.id), before);
});
