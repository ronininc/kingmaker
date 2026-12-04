In `src/contacts.js`, add and export `normalizeEmail(email)`:

- It returns the address trimmed and lowercased.
- It returns `null` when the input is not a string, is empty after trimming, or does not contain exactly one `@` with at least one character on each side.

Then:

- `createContact` stores the normalized email (`null` when the email is missing or invalid).
- `findByEmail(contacts, email)` matches on the normalized form, so `"  Ada@Example.COM "` finds the contact stored as `"ada@example.com"`, and an invalid search email finds nothing.

Keep the existing tests passing and add tests for `normalizeEmail` to `test/contacts.test.js`. Run `npm test` before you finish.
