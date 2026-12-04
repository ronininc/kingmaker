import assert from "node:assert/strict";
import test from "node:test";

import { advanceStage, markLost } from "../src/pipeline.js";

const now = new Date("2026-10-05T12:00:00Z");
const deal = (stage, closedAt = null) => ({ id: "d_1", stage, amountCents: 100, discountPct: 0, closedAt });

test("advances one stage per call until won", () => {
  let current = deal("lead");
  const seen = [];
  for (let step = 0; step < 3; step += 1) {
    current = advanceStage(current, now);
    seen.push(current.stage);
  }
  assert.deepEqual(seen, ["qualified", "proposal", "won"]);
});

test("closedAt is set only when the deal becomes won", () => {
  assert.equal(advanceStage(deal("lead"), now).closedAt, null);
  assert.equal(advanceStage(deal("qualified"), now).closedAt, null);
  assert.equal(advanceStage(deal("proposal"), now).closedAt, now.toISOString());
});

test("a won deal stays won", () => {
  const won = deal("won", "2026-01-01T00:00:00.000Z");
  assert.deepEqual(advanceStage(won, now), won);
});

test("advancing a lost deal throws", () => {
  assert.throws(() => advanceStage(deal("lost"), now));
});

test("markLost", () => {
  assert.throws(() => markLost(deal("won"), now));
  const lost = markLost(deal("proposal"), now);
  assert.equal(lost.stage, "lost");
  assert.equal(lost.closedAt, now.toISOString());
});

test("neither function mutates its input", () => {
  const open = deal("proposal");
  const copy = { ...open };
  advanceStage(open, now);
  markLost(open, now);
  assert.deepEqual(open, copy);
});
