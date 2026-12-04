Implement and export `weeklyDigest(deals, now = new Date())` in `src/digest.js`.

The digest covers the 7 days before `now`: a timestamp is in the window when it is at or after `now - 7 days` and at or before `now`.

Return exactly these four lines joined with `"\n"` (no trailing newline):

```
Weekly digest (week ending YYYY-MM-DD)
New deals: N
Won: N worth $X
Open pipeline: N deals worth $Y
```

- The date is `now` in UTC.
- New deals counts deals whose `createdAt` is in the window.
- Won counts deals with stage `won` whose `closedAt` is in the window; `$X` is the sum of their `dealValue`.
- Open pipeline counts every open deal (stage `lead`, `qualified` or `proposal`, whatever its dates); `$Y` is the sum of their `dealValue`.
- Format money with `formatCents` from `src/deals.js`.

Add tests to `test/digest.test.js`. Run `npm test` before you finish.
