Bug report from sales: a $1,000.00 deal with a 10% discount shows a value of $999.90 instead of $900.00.

Fix `dealValue(deal)` in `src/deals.js`. `discountPct` is a percentage from 0 to 100. The function must return the amount after that percentage discount, in integer cents, rounded to the nearest cent (halves round up, like `Math.round`).

Add a regression test to `test/deals.test.js`. Run `npm test` before you finish.
