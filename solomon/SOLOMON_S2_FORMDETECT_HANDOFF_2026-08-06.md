# SOLOMON S2 — LOGIN-FORM FIELD DETECTION HANDOFF (2026-08-06)

Station: **S2 (Browser & Connector)** of the Solomon factory line.

## JOB

Build the generic login-FORM field-detection cascade so the universal connector can
locate the **username / password / 2FA** fields on an ARBITRARY site with **no
hand-written selectors**. Must be **deterministic + auditable (NO ML)** so it fits the
governed lane. Pure, browser-free, unit-testable: it consumes a plain array describing
a DOM snapshot, so no real browser is needed to prove it.

## THE VERIFIED CASCADE (layered, first match wins, strongest layer reported)

1. **autocomplete + input-type (PRIMARY)** — `input[autocomplete=username]`,
   `input[type=email]`, `input[type=password]` anchor (nearest preceding visible
   text/email/tel input = username), `input[autocomplete=current-password]`,
   `input[autocomplete=one-time-code]` (2FA, usually `inputmode=numeric` + short
   `maxlength`). `autocomplete=new-password` is treated as sign-up, NOT a login password.
2. **ARIA / role fallback** — a textbox whose accessible-name matches
   `/email|user|login|account/i`; password by `type=password`.
3. **Chromium-style autofill heuristics** — multilingual regex over
   name/id/placeholder/label text classifying username / password / otp.

Fail-closed: null selectors + low confidence when unsure. Hidden fields are never
selected. Selectors are built from the most STABLE attribute (semantic `autocomplete`
first, then a clean `id`, then `name`), so obfuscated forms with randomised name/id
per load still resolve via `autocomplete`.

## CHANGES

| File | Type | Purpose |
| --- | --- | --- |
| `server/src/connectors/login-form-detection.ts` | NEW | Pure `detectLoginFields(inputs)` implementing the 3-layer cascade. Exports `LoginFieldSnapshot`, `LoginFieldDetection`, `LoginDetectionMethod`. Returns `{ usernameSelector, passwordSelector, otpSelector?, method: 'autocomplete'\|'aria'\|'heuristic'\|'none', confidence: 0..1, twoStep }`. |
| `tests/login-form-detection/run.ts` | NEW | House-pattern proof (`check()` + PASS/FAIL summary + non-zero exit on failure). 18 assertions across all 5 required scenarios + ARIA layer + hidden-field guard. |
| `server/package.json` | APPEND-ONLY | Added `"test:login-form-detection"` script (one new line + trailing comma on the prior line; no other edits). |

No edits to `governed-browser-write-runtime.ts`, `login-portal-registry.ts`, or any
voice/model/vault/UI files (out of scope per station rules).

## API

```ts
detectLoginFields(inputs: readonly LoginFieldSnapshot[]): LoginFieldDetection
// LoginFieldSnapshot: { type, name?, id?, autocomplete?, placeholder?, ariaLabel?, inputmode?, maxlength?, visible }
```

`method` label `'autocomplete'` denotes the whole PRIMARY layer (autocomplete tokens
AND `input[type]` anchoring), per the spec's layer-1 definition. `confidence` is
bounded by the WEAKEST resolved signal, with a small bonus when a full
username+password pair is resolved.

## VERIFIED

- `cd server && npx tsc --noEmit` → **0 errors** (baseline was also 0; no regressions).
- `npm run test:login-form-detection` → **18/18 PASSED | 0 FAILED**. Covers:
  1. Shopify-style two-step (email → next → password) → `twoStep:true`, password null.
  2. Bare username+password → both selectors (`#username` / `#password`), `twoStep:false`.
  3. Obfuscated name/id → resolved via `input[autocomplete="username"]` / `input[autocomplete="current-password"]`.
  4. 2FA OTP → token path (`input[autocomplete="one-time-code"]`) AND numeric-heuristic path.
  5. Ambiguous form → `method:'none'`, null selectors, confidence 0.1 (< 0.5).
  6. (bonus) ARIA accessible-name fallback resolves a username via layer 2.
  7. (bonus) Hidden honeypot password ignored → two-step.

### Note on tooling

This worktree had no `server/node_modules`; a temporary symlink to the main
checkout's `node_modules` was used to run `tsc`/`tsx`, then **removed**. It was never
staged. The working tree contains only the three files above.

## NEXT PICKUPS

1. **Wire into the governed browser runtime.** Have the browser-write lane snapshot the
   live page's inputs into `LoginFieldSnapshot[]` (serialise `type/name/id/autocomplete/
   placeholder/aria-label/inputmode/maxlength/visible` via `document.querySelectorAll('input')`),
   call `detectLoginFields`, and drive the resolved selectors. Keep the operator-types-own-
   password doctrine — Solomon fills the username, the operator types the secret. This module
   only LOCATES fields; it never fills them.
2. **Two-step continuation:** on `twoStep:true`, submit the identifier, wait for the step-2
   DOM, re-snapshot, and re-run `detectLoginFields` for the password.
3. **Confidence gate:** define the minimum `confidence` the connector will act on
   (recommend ≥ ~0.7 for autonomous fill; below that, surface to the operator).
4. **Optional label association:** the caller should resolve `<label for=...>` / wrapping
   `<label>` text into `ariaLabel` before snapshotting so the ARIA/heuristic layers see it.
5. **Extend heuristic regex** with more locales as real sites are encountered (patterns are
   a compact multilingual subset today).
