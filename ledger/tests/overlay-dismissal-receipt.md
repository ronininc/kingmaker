# RECEIPT — kingmaker-overlay-dismissal

Built 2026-12-25 (America/Phoenix) under `~/workspace/kingmaker-overlay-dismissal/`.
No commits made. No live site, ad network, or third-party service was
touched at any point — all proof is against local `file://` fixtures.

## Files built

- `src/dismiss-overlay.mjs` — core module: `dismissOverlay(page, opts)`,
  `dismissUrl(url, opts)`, `launchBrowser()`, `appendLog()`. Detection
  heuristics, timer waiting, offered-control-only clicking, post-click
  verification, JSON-lines event logging.
- `src/cli.mjs` — standalone CLI (`--url`, `--timeout`, `--wait`, `--log`,
  `--no-log`); exit 0 = dismissed/none, 2 = blocked, 1 = error.
- `tool-manifest.json` — Kingmaker tool registration: name
  `dismiss_blocking_overlay`, purpose, parameter schema, return schema,
  boundaries.
- `SKILL.md` — capability description, hard boundaries, invocation.
- `fixtures/ad-timer.html` — ad interstitial, X revealed after a 3 s
  mandatory view timer, plus a "Learn More" ad CTA (must never be clicked).
- `fixtures/cookie-banner.html` — cookie banner with "Accept all" consent
  button and a dismiss X.
- `fixtures/modal-no-close.html` — modal with no close control; only an
  engagement link ("See Offer").
- `fixtures/plain.html` — ordinary page, no overlay (false-positive guard).
- `tests/run-tests.mjs` — end-to-end suite driving the module against the
  fixtures; every fixture records all clicks into `window.__clickLog` so
  the suite proves exactly what was and was not clicked.
- `logs/dismissals.jsonl`, `logs/test-dismissals.jsonl` — event logs from
  the runs below.
- `package.json` — depends only on `playwright-core` (installed: 1.66.1);
  Chromium is the locally cached Playwright build
  (`chromium_headless_shell-1208`), resolved explicitly by the module.

## Commands run

```
npm install --no-audit --no-fund     # playwright-core 1.66.1
npm test                             # node tests/run-tests.mjs
node src/cli.mjs --url "file://$PWD/fixtures/cookie-banner.html" --log logs/dismissals.jsonl
```

## Test results — `npm test`: 17/17 checks passed

```
PASS  ad-timer: status is dismissed — status=dismissed
PASS  ad-timer: classified as ad-interstitial — ad-interstitial
PASS  ad-timer: waited for the timer-gated close control — waitedMs=3113 (timer=3000, wall=3548)
PASS  ad-timer: overlay actually gone
PASS  ad-timer: exactly one click, on the close control only — clicks=[{"id":"ad-close","tag":"BUTTON","text":"×","aria":"Close ad"}]
PASS  ad-timer: ad CTA was never clicked
PASS  cookie: status is dismissed — status=dismissed
PASS  cookie: classified as cookie-banner — cookie-banner
PASS  cookie: banner actually gone
PASS  cookie: exactly one click, on the dismiss control only — clicks=[{"id":"cookie-dismiss","tag":"BUTTON","text":"×","aria":"Dismiss cookie banner"}]
PASS  cookie: consent (Accept) button was never clicked
PASS  no-close: status is blocked — status=blocked reason=no-close-control
PASS  no-close: reason is no-close-control — reason=no-close-control
PASS  no-close: zero clicks issued — clicks=[]
PASS  no-close: modal left untouched on screen
PASS  plain: status is none — status=none
PASS  plain: zero clicks issued — clicks=[]

17/17 checks passed
```

Key proofs:

- **Timer respected, not spoofed:** the ad fixture's close control is
  revealed at 3,000 ms; the module clicked at waitedMs=3,113 — after the
  timer, via the revealed control, with a normal Playwright click.
- **Engagement never touched:** in the ad fixture the only recorded click
  is `#ad-close`; the "Learn More" CTA (`#ad-cta`) was never clicked. In
  the cookie fixture the only click is the dismiss X; the "Accept all"
  consent button was never clicked.
- **BLOCKED is honest:** the no-close modal returned
  `blocked / no-close-control` with a click log of exactly `[]` and the
  modal still on screen.
- **No false positives:** the plain page returned `none` with zero clicks.

## CLI proof

`node src/cli.mjs --url file://…/fixtures/cookie-banner.html` printed the
structured result (`status: "dismissed"`, overlay `div#cookie-banner`
classified `cookie-banner`, control `button#cookie-dismiss
[aria-label="Dismiss cookie banner"]`, waitedMs=25), exited 0, and
appended the matching line to `logs/dismissals.jsonl`. The test run's four
outcomes (dismissed ×2, blocked, none) are in
`logs/test-dismissals.jsonl`.

## Unproven / out of scope

- Not tested against any live website or real ad stack (by design —
  fixtures only). Real-world overlays vary; the heuristics cover the
  common shapes (fixed high-z interstitials, edge banners, dialogs,
  aria-labelled close controls, skip-ad style controls) but a site with
  unconventional markup may return BLOCKED where a human could find an X.
- Shadow-DOM-encapsulated overlays and overlays inside cross-origin
  iframes are not scanned by the current in-page pass.
- Mid-session integration (Kingmaker calling `dismissOverlay(page)` on a
  live driven session) is implemented by the module's primary API but was
  exercised here only through fresh fixture pages, not against a real
  Kingmaker session.
