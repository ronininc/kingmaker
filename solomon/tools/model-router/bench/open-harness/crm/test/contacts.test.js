import assert from "node:assert/strict";
import test from "node:test";

import { contactsAtCompany, createContact, findByEmail } from "../src/contacts.js";

test("createContact trims the name and stamps createdAt", () => {
  const contact = createContact({ name: "  Ada Lovelace ", email: "ada@example.com" }, new Date("2026-01-02T03:04:05Z"));
  assert.equal(contact.name, "Ada Lovelace");
  assert.equal(contact.createdAt, "2026-01-02T03:04:05.000Z");
});

test("createContact needs a name", () => {
  assert.throws(() => createContact({ name: " " }));
});

test("contactsAtCompany filters by company", () => {
  const a = createContact({ name: "A", company: "Acme" });
  const b = createContact({ name: "B", company: "Globex" });
  assert.deepEqual(contactsAtCompany([a, b], "Acme"), [a]);
});

test("findByEmail finds an exact match", () => {
  const a = createContact({ name: "A", email: "a@example.com" });
  assert.equal(findByEmail([a], "a@example.com"), a);
});
