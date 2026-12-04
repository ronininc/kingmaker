In `src/pipeline.js`, add and export `dealsInStage(deals, stage)`:

- It returns the deals whose `stage` equals `stage`, compared case-insensitively (`"Won"` matches `"won"`).
- The result is sorted by `dealValue(deal)` (from `src/deals.js`) from highest to lowest; deals with equal value keep their input order.
- It throws an `Error` when `stage` is not one of `STAGES` (compared case-insensitively).
- It does not mutate the input array.

Add tests to `test/pipeline.test.js` (create it if it does not exist). Run `npm test` before you finish.
