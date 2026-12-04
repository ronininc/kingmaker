import assert from "node:assert/strict";
import test from "node:test";

import { dealValue } from "../src/deals.js";

const deal = (amountCents, discountPct) => ({ amountCents, discountPct });

test("hidden: the reported case", () => {
  assert.equal(dealValue(deal(100000, 10)), 90000);
});

test("hidden: no discount and full discount", () => {
  assert.equal(dealValue(deal(12345, 0)), 12345);
  assert.equal(dealValue(deal(12345, 100)), 0);
});

test("hidden: rounds to whole cents", () => {
  assert.equal(dealValue(deal(12345, 15)), 10493);
  assert.equal(dealValue(deal(333, 50)), 167);
  assert.ok(Number.isInteger(dealValue(deal(999, 33))));
});
