`src/pipeline.js` has `advanceStage(deal, now)` and `markLost(deal, now)` but no tests.

Create `test/pipeline.test.js` with `node:test` tests that pin their current behavior:

- A deal advances lead → qualified → proposal → won, one stage per call.
- `closedAt` is set (to `now`) only when the deal becomes won; earlier steps keep it as it was.
- A won deal stays won when advanced.
- Advancing a lost deal throws.
- `markLost` on a won deal throws; on an open deal it sets stage `lost` and `closedAt` to `now`.
- Neither function mutates the deal passed in.

Do not change anything under `src/`. Run `npm test` before you finish.
