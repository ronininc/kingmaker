import assert from "node:assert/strict";
import test from "node:test";

import * as contacts from "../src/contacts.js";

test("hidden: normalizeEmail is exported", () => {
  assert.equal(typeof contacts.normalizeEmail, "function");
});

test("hidden: normalizeEmail trims and lowercases", () => {
  assert.equal(contacts.normalizeEmail("  Ada@Example.COM "), "ada@example.com");
  assert.equal(contacts.normalizeEmail("bob@acme.io"), "bob@acme.io");
});

test("hidden: normalizeEmail rejects invalid input", () => {
  for (const bad of [undefined, null, 42, "", "   ", "no-at-sign", "@acme.io", "bob@", "a@b@c"]) {
    assert.equal(contacts.normalizeEmail(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test("hidden: createContact stores the normalized email", () => {
  assert.equal(contacts.createContact({ name: "Ada", email: " ADA@Example.com" }).email, "ada@example.com");
  assert.equal(contacts.createContact({ name: "Bob", email: "nope" }).email, null);
  assert.equal(contacts.createContact({ name: "Cy" }).email, null);
});

test("hidden: findByEmail matches on the normalized form", () => {
  const ada = contacts.createContact({ name: "Ada", email: "ada@example.com" });
  const bob = contacts.createContact({ name: "Bob" });
  assert.equal(contacts.findByEmail([bob, ada], "  Ada@Example.COM "), ada);
  assert.equal(contacts.findByEmail([bob, ada], "nope"), null);
  assert.equal(contacts.findByEmail([bob, ada], "zed@example.com"), null);
});
