# Kingmaker Rewards Plugin — Build & Test Receipt

Built 2026-12-25 (America/Phoenix). Sovereign Ronin build of the generic
XP/quest/streak mechanism: local-only, zero egress, no external dependencies.
Nothing was committed anywhere; the plugin's own `ledger.json` was never
touched by the tests (all test state lived in `/tmp/kmr-test/state/` via the
documented env overrides).

## Files

| File | What it is |
|---|---|
| `rewards.py` | Engine + CLI in one file, Python 3 stdlib only, no network calls. |
| `config.json` | XP values, level ladder (L1 10 … L8 3000), rewards table (placeholder Ronin goods/services), daily/weekly quests, `notify.command` (null by default). |
| `tool-manifest.json` | Kingmaker tool registration — 9 tools with name, purpose, parameter schema, invocation: `rewards_award`, `rewards_balance`, `rewards_status`, `rewards_quests_list`, `rewards_quests_complete`, `rewards_redeem`, `rewards_history`, `rewards_notify_list`, `rewards_notify_ack`. |
| `SKILL.md` | What it is, how Kingmaker calls it headless, config surface, mechanics, notification surface, doctrine lines. |
| `RECEIPT.md` | This file. |

## End-to-end test run

Driver: `bash /tmp/kmr-test/test.sh` (isolated ledger + outbox in
`/tmp/kmr-test/state/`; "today" simulated with the documented
`KINGMAKER_REWARDS_TODAY` override). Final result: **17 passed, 0 failed.**

Exact commands run (all as `python3 rewards.py …`, `--json` unless noted):

Day 1 — `KINGMAKER_REWARDS_TODAY=2026-12-25`:

1. `balance` → 0 XP, Level 0 — **PASS**
2. `award message` → 2 XP — **PASS**
3. (outbox check) plain award below the L1 threshold produced **no**
   notification; the outbox file did not exist — **PASS**
4. `award task_completed` → 27 XP, Level 1; exactly one `prize_unlocked`
   notification, naming the prize — **PASS**
5. `award streak_day` → streak 1, 42 XP, no notification (below L2) — **PASS**
6. `award streak_day` again same day → 0 XP, streak unchanged (no-op) — **PASS**
7. `quests` (human-readable list) → 3 daily + 2 weekly quests shown — **PASS**
8. `quests complete d-first-task` → +30 XP = 72, Level 2; exactly one
   `prize_unlocked` notification for L2 — **PASS**
9. `quests complete d-first-task` again → already-completed no-op — **PASS**

Day 2 — `KINGMAKER_REWARDS_TODAY=2026-12-26`:

10. `award streak_day` → streak 2 across the two simulated days, 87 XP — **PASS**
11. `redeem 1` → claim recorded; exactly one `prize_redeemed` notification — **PASS**
12. `redeem 1` again → refused, exit 1 ("level 1 reward already redeemed") — **PASS**
13. `redeem 5` (unreached) → refused, exit 1 — **PASS**
14. `notify list` → 3 pending — **PASS**
15. `notify ack 1` → 2 pending remain — **PASS**
16. `notify list --all` → all 3 records still shown — **PASS**
17. `history` → full event + redemption trail printed — **PASS**

Notification channels:

18. With a temp config setting `notify.command` to a local file-append
    command, an L1-crossing award invoked it with the prize text —
    **PASS** (default config ships with the command unset: outbox only).
19. Source check: `rewards.py` contains no network libraries or calls
    (no urllib/requests/socket/http.client/ftplib/smtplib) — **PASS**

### Notification records produced by the test run (verbatim texts)

```
#1 prize_unlocked L1 Ronin welcome credit    | Prize unlocked: Ronin welcome credit (Level 1) — you reached 27 XP.
#2 prize_unlocked L2 Ronin priority queue pass | Prize unlocked: Ronin priority queue pass (Level 2) — you reached 72 XP.
#3 prize_redeemed  L1 Ronin welcome credit    | Prize redeemed: Ronin welcome credit (Level 1) — claimed at 87 XP.
```

### Bug found and fixed during testing

First run: 11 passed, 6 failed — `--json` placed after a nested subcommand
(`quests complete <id> --json`, `notify list --json`) was rejected by
argparse. Fixed by accepting `--json` on the leaf subcommands as well
(`SUPPRESS` defaults, so either position works); re-run: 17/17 pass.

## Not proven / open

- The rewards table holds **placeholder** Ronin goods/services entries — the
  real offers are Robbie's to name before this ships.
- The notify-command channel was proven with a local file-append command
  only; no desktop pop-up notifier was wired (none is configured by default).
- Registration is the manifest file in the plugin folder, per the wiring
  doctrine; folding it into Kingmaker's central registry is main's
  serialization step, not done here.
