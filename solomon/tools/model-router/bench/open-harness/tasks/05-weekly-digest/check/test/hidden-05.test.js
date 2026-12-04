import assert from "node:assert/strict";
import test from "node:test";

import * as digest from "../src/digest.js";

const now = new Date("2026-10-05T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const at = (offsetDays) => new Date(now.getTime() - offsetDays * day).toISOString();
const deal = (stage, amountCents, createdDaysAgo, closedDaysAgo = null) => ({
  id: `${stage}-${amountCents}`,
  stage,
  amountCents,
  discountPct: 0,
  createdAt: at(createdDaysAgo),
  closedAt: closedDaysAgo === null ? null : at(closedDaysAgo),
});

test("hidden: weeklyDigest is exported", () => {
  assert.equal(typeof digest.weeklyDigest, "function");
});

test("hidden: the four lines, window edges included", () => {
  const deals = [
    deal("lead", 10000, 1),
    deal("qualified", 25050, 30),
    deal("proposal", 100000, 7),
    deal("won", 50000, 20, 2),
    deal("won", 70000, 40, 7),
    deal("won", 99900, 40, 8),
    deal("lost", 12300, 3, 1),
  ];
  assert.equal(
    digest.weeklyDigest(deals, now),
    ["Weekly digest (week ending 2026-10-05)", "New deals: 3", "Won: 2 worth $1,200.00", "Open pipeline: 3 deals worth $1,350.50"].join("\n"),
  );
});

test("hidden: an empty week", () => {
  assert.equal(
    digest.weeklyDigest([], now),
    ["Weekly digest (week ending 2026-10-05)", "New deals: 0", "Won: 0 worth $0.00", "Open pipeline: 0 deals worth $0.00"].join("\n"),
  );
});
