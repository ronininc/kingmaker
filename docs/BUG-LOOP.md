# The bug loop

```
kingmaker fix "the last page of orders is missing" --dir ~/shop --test "npm test"
```

In the app, say or type: *fix the missing page bug in ~/shop*. `kingmaker ask` does the same when no ready-made method fits.

It keeps working until a test proves the bug is gone, or the time runs out.

## What it does

1. **Sees it fail.** It runs your test in a copy of the project. With no failing test, it writes one and asks you: is this the bug?
2. **Looks for causes, quickest place first.**
   - Known breaks, commonest first (`catalog/edge-cases`), and bugs it solved here before.
   - After 2 failed tries: the knowledge library on this machine.
   - After 4: pages from sites you approved.
   - After 6: what is said in videos, if you approved YouTube.
3. **Tries one change** in a fresh copy and runs the test.
4. **Rules it out** if it fails, writes down why, and goes again. If it fixed some of the failing tests, it keeps that part and works on the rest.
5. **Checks it properly** when it passes: once more in a clean copy, then all the other tests.
6. **Asks you, with a button or by voice,** before it touches your files. The fix is remembered for next time.

## What it cannot do

- Change your files without your yes.
- Change a test or a settings file to make a test pass.
- Use the network, write outside its copy or see your keys while testing a fix. macOS does this itself; on Linux install `bubblewrap`. With no sandbox, it asks you before running anything.
- Send your code anywhere. A web or video search gets the plain words of the error only, with names, values and paths taken out.

## The models

- **The coder** writes the fixes: the biggest coding model on this machine, or `--model NAME`. It runs locally.
- **The sorter** puts the likeliest cause first and throws out pages that do not help. That is Open JEV's job. It is asked two easy questions first; if it gets them wrong it is not used, and the next model does the sorting.

## Options

| Option | What it does |
|---|---|
| `--test "COMMAND"` | the failing test. Without it, the project's own test command is used. |
| `--suite "COMMAND"` | everything that must still pass |
| `--minutes N`, `--tries N` | how long to go on (60 minutes, 40 tries) |
| `--resume ID` | carries on, remembering what was ruled out. If a fix was found but you missed the button, it asks again. |
| `--model NAME`, `--server URL` | another coder, or another model server |

## How good is it here?

```
kingmaker fix --self-test
```

This plants 12 known bugs and counts how many your own model really solves. Each has a second, hidden test, so passing by a trick does not count.

Measured on December 24, 2026 with `qwen2.5-coder-abliterate:7b`, a small coder, at most 6 tries a bug: **7 of 12 really solved**, 5 on the first try. It solved 3 of 4 basic, 3 of 4 intermediate and 1 of 4 advanced bugs. One more passed its test without being right, and the hidden test caught it. A bigger coder should do better; run the self-test to see.

## Approving sites

Web and video search are off until you list sites in `abilities/research-origins.json` in Kingmaker's folder:

```json
["https://stackoverflow.com", "https://developer.mozilla.org", "https://www.youtube.com"]
```

Page search also needs the local search service Kingmaker's research uses. Video search needs `yt-dlp`. If either is missing it says so and goes on without.

## Limits

- It needs a test that fails. A bug nobody can reproduce cannot be proved fixed.
- "Solved" means the tests pass. Read the change before you say yes.
- Tests that need the network will fail in the sandbox.
- It cannot fix a bug that is in a settings file.
