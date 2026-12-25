# test-os — TypeScript suites consolidated from kingmaker-os

The kingmaker-os test set, moved here (2026-10-23) so it collides with neither
`test/` nor `tests/`. `npm run test:os` runs all of it; every file exercises a
module that is in this repository:

- `federation-collector.test.ts`: `runtime/solomon-federation-collector.ts`
- `record-of-dissent.test.ts`: `contracts/record-of-dissent.ts`
- `model-pin-registry.test.ts`: `contracts/model-pin-registry.ts`
- `hardening.test.ts` (audit chain, ingestion and egress guards) and
  `darkweb-search.test.ts`: `stack/darkweb-search/runtime/`

Two suites came over without their modules and never ran here. Their TypeScript
originals are not in this repository; the JavaScript that ships is tested where
the rest of it is:

- the decision router, `lib/decision-router.mjs`: `test/decision-router.test.mjs`
  and `tests/reflex-*.test.mjs`
- altering a model and the gate in front of it, `lib/abliterate-model.mjs` and
  `lib/governance-spine.mjs`: `test/heretic-contract.test.mjs`
