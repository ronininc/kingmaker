# CRM twin

A small, dependency-free CRM core used to benchmark coding harnesses on routine
work. Contacts, deals, a sales pipeline and a weekly digest.

- `src/contacts.js` contact records and lookups
- `src/deals.js` deal records and money math
- `src/pipeline.js` pipeline stages and filters
- `src/digest.js` the weekly summary sent to the owner

Run the tests with `npm test` (Node 20+, no install step).

Money is kept in integer cents. Dates are ISO strings.
