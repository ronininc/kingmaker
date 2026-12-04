import assert from "node:assert/strict";
import test from "node:test";

import { createDeal, formatCents } from "../src/deals.js";

test("createDeal rejects fractional cents", () => {
  assert.throws(() => createDeal({ title: "x", contactId: "c_1", amountCents: 10.5 }));
});

test("createDeal rejects an unknown stage", () => {
  assert.throws(() => createDeal({ title: "x", contactId: "c_1", amountCents: 100, stage: "maybe" }));
});

test("formatCents formats dollars and cents", () => {
  assert.equal(formatCents(123456), "$1,234.56");
  assert.equal(formatCents(5), "$0.05");
  assert.equal(formatCents(-250), "-$2.50");
});
