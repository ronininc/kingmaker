# Solomon Mac control (WP3 — governed OS actuators)

Solomon controls the Mac and a browser through **generic, governed catalog tools**. There are no
per-app recipes: a tool reads the frontmost app, the accessibility (AX) tree or the page's ARIA
snapshot, finds a control by its **exact** label, and acts only after the authority spine approves the
call. Everything below is reached **only** through the ToolGate (WP1), which recomputes the risk
verdict and consumes a single-use approval before a provider runs.

- **Mac provider** (`providerId: 'mac'`): ghost-os first (external stdio MCP server), osascript /
  System Events as the fallback. Code: `server/src/runtime/control-surface/providers/mac/`.
- **Browser provider** (`providerId: 'browser'`): one persistent Chromium profile
  (`<data>/browser-profile/solomon`) through `launchWithSlot`; Patchright when it resolves, Playwright
  otherwise. Code: `server/src/runtime/control-surface/providers/browser/`.
- Boot: `registerActuators()` (the `// [WP3]` block in `server/src/index.ts`) registers both providers,
  `CS_KEYS.appDirectory` and the broker continuation `'mac-control'`.

## Tools and tiers (E4)

The tier is the static **floor**; `classifyCall` and the EffectModel may only raise it.
"Private" tools read the owner's screen or data, so even a READ needs an owner who can authorize.

| Tool | Args | Floor | Private | Raised to |
|---|---|---|---|---|
| `mac.list_apps` | — | READ | no | |
| `mac.frontmost` | — | READ | yes | |
| `mac.read_screen` | `app?` | READ | yes | |
| `mac.find_element` | `label, role?, app?` | READ | yes | |
| `mac.screenshot` | — | READ | yes | |
| `mac.ocr` | `imageUrl?` (evidence dir only) | READ | yes | |
| `mac.ground` | `description` | READ (heavy) | yes | |
| `mac.open_app` / `mac.focus_app` / `mac.hide_app` | `app` | GREEN | no | |
| `mac.scroll` | `direction, amount?` | GREEN | no | |
| `mac.media` | `action: play\|pause\|next\|previous` | GREEN | no | |
| `mac.volume` | `level? \| delta? \| mute?` | GREEN | no | |
| `mac.type_text` | `text (≤2000), app?` | GREEN | no | newline → YELLOW; Terminal/iTerm → RED; secure field, Keychain Access, 1Password, Bitwarden, Dashlane, LastPass, System Settings privacy panes → PROHIBITED |
| `mac.undo` | `app` | GREEN | no | |
| `mac.click` | `label, role?, app?, ref?` | YELLOW | no | secure field → PROHIBITED |
| `mac.hotkey` | `keys[]` | YELLOW | no | cmd+option+esc, cmd+shift+delete → RED |
| `mac.menu` | `path[2..3], app?` | YELLOW | no | |
| `mac.quit_app` / `mac.window_close` | `app` | YELLOW | no | |
| `mac.run_shortcut` | `name` (exact Shortcuts name) | YELLOW | no | |
| `browser.open_url` | `url` | GREEN | no | |
| `browser.search` | `query` | GREEN | no | |
| `browser.back` | — | GREEN | no | |
| `browser.fill` | `role?, name, value` | GREEN | no | password / cc-* / one-time-code field → PROHIBITED |
| `browser.snapshot` / `browser.screenshot` | — | READ | yes (untrusted) | |
| `browser.click` | `role, name` | YELLOW | no | |
| `browser.press` | `key` (whitelist) | YELLOW | no | |

Acting mac tools also accept `expectApp` / `expectPid` — what the owner was shown; a step that names an
`app` (click, type, menu, window close, undo) is bound to that app too. **Losing focus is not drift**: if
the owner has since moved to another app, the approved step (no new approval) brings the bound app back —
the same pid, through `ghost_focus` or System Events, never a launch — re-verifies that app and pid are in
front, re-reads the tree and re-binds the target by label and role, and only then acts. If the app quit,
its pid changed, the activation was declined, the target is gone or no longer unique, or (cockpit lane,
which pins a tree hash) the window contents changed, nothing is done: *"The screen changed since I showed you;
nothing was clicked."* (`target_drift`). `mac.open_app` / `mac.focus_app` wait about 2 s for the app to
come forward and ask once more; they report verified only when the app is seen in front, and otherwise
say it is running behind the named front app.

**A click on a background app does not steal focus.** On a Mac in use, bringing an app forward is both
unreliable (live 2026-10-07: macOS declined to bring Calculator forward over Claude, so the re-focusing click
was REFUSED) and rude. So `mac.click` on a control of an app that is NOT in front presses it in place:
the bound app's pid is located without touching it (pinned `expectPid`, else exactly one running app of
that name; a quit app or a pid that changed or now belongs to another app is `target_drift`), that pid's own
window is read, the target re-bound there by label and role (unique, else it asks), pressed with the
accessibility action `AXPress` (the AX C API by pid, `osascript -l JavaScript`; never a mouse event at screen
coordinates, never an activation), and that same pid read again for the before/after. It answers *"Pressed
"Seven" in Calculator without bringing Calculator forward."* An AXError that proves nothing happened is a
refusal; any other (Calculator's SwiftUI keypad answers kAXErrorCannotComplete to presses it performs) is
reported as a press the app did not acknowledge, verified only by the re-read, and never retried. Only a
control with no `AXPress` action falls back to bringing the app forward to click, and says so (*"I brought
Calculator forward to click: …"*). ghost-os has no background press: `ghost_click` auto-focuses and falls
back to a synthetic click at the element's screen point, so it is only used once its app is verified in
front. Typing, key combos and menus still need the app in front (keystrokes go to the front app); they bring
it forward and say so (*"I brought Notes forward to type: keystrokes only go to the app in front."*).

### Invariants every mac call obeys

- A non-READ call without an approval id is **refused before any OS call**.
- Element matching: **exact label > whole word > substring**; a tie at the best level returns
  `NEEDS_DISAMBIGUATION` with candidates. The osascript lane presses ONE element by index after the
  script re-checks its role and label, bound to the target **pid**; the ghost lane clicks the element
  by its **id** and never relies on a server-side contains-match of a label other controls share.
- Secure fields are never read (values omitted) or acted on. Money moves are never performed.
- Typing goes through the clipboard, capped at **2000 characters**; the owner's clipboard is saved
  first and restored afterwards.
- No `do shell script`, no generic AppleScript or shell tool. Every OS call goes through `MacExec`
  (`spawn`, `shell:false`, argv arrays).
- `verified` is true only when a state change was **observed** *and* the call's `expect` text newly
  appeared. Otherwise the reply says "I couldn't confirm it landed."
- Screenshots are written to `getEvidenceScreenshotsDir()` and served as
  `/evidence-screenshots/<file>`. OCR only reads files inside that directory.
- Observations from the screen, the web and OCR are marked `untrusted: true`.

## Enable path

Both providers are **off** by default.

1. Settings UI (WP8) → `POST /api/control-mac/settings {macEnabled?, browserEnabled?}`. This needs an
   **operator_typed** principal (the desktop nonce or a real bearer session) — voice and local
   scripts cannot flip it. Every change is appended to the ledger (`control_mac.settings_changed`).
   Stored in `cs_mac_settings(tenant_id, mac_enabled, browser_enabled, updated_by, updated_at)`.
2. Legacy override: `SOLOMON_DEVICE_MAC_CONTROL_ENABLED=true` pre-enables mac control;
   `=false` forces it off regardless of the table.
3. The provider enable replaces the old env-only gate for the cockpit route
   (`POST /api/device/mac-control`).

## Readiness states (`GET /api/control-mac/readiness`)

| State | Meaning |
|---|---|
| `LIVE` | enabled and a backend (ghost-os or osascript AX) answers |
| `DISABLED` | not enabled for this tenant (or legacy env `false`) |
| `CONFIG_HOLD` | macOS without an effective Accessibility grant; or a ghost-os problem such as `binary_pin_mismatch`; browser: no Chromium found (`UNAVAILABLE`) |
| `UNSUPPORTED` | not macOS and no ghost-os configured — every mac tool reports `enabled:false` |

Readiness also reports ghost-os (`configured`, `live`, tool count, pin state `pinned`/`unpinned`/
`mismatch`), the osascript Accessibility lane, OCR (tesseract) and screen capture.

## Legacy lanes (retrofitted)

- **Cockpit** `POST /api/device/mac-control` is two-phase. `confirmed:true` in a request is refused
  (`400 confirm_via_proposal`). The route runs only the benign steps, then proposes `mac.click` to the
  broker (origin `mac-control`, planner `legacy_lane`, pinned evidence + tree hash). The
  `'mac-control'` continuation brings the pinned app/pid back to the front if the owner moved away,
  re-reads the screen, refuses drift, commits exactly once, ledgers every
  step via `deviceActionLedgerSink(tenant, approver)`, and records the recipe only when verified.
  No broker → `503`.
- **Native-control host tier** (`/api/native-control/host/accessibility/press|type|focus|scroll`):
  `409 host_mutation_disabled` unless `SOLOMON_NATIVE_CONTROL_HOST_ENABLED=1`; then the body's
  `approvalId` must be a broker approval for `native.<op>` bound to
  `argsHashOf({toolId:'native.<op>', args:{op, args}})` (`nativeHostArgsHash`), single use (`403`
  otherwise; `503` without a broker). Every call is ledgered (`native_control.host`).
  `recall-screen-text` only reads images inside the evidence dir (`400` otherwise).
- **ghost-control actuator**: env overrides are role-checked (a benign primitive bound to a
  committing tool refuses the session with `role_mismatch`); `type_draft → ghost_type` (never with a
  newline), `hotkey`, `scroll`, `window`, `find`, `menu` are mapped; committing kinds dispatch to their
  own tools (`hotkey:<combo>`, `window:<action>`, `menu:A > B`, a target-less send/submit presses
  Return); image results go to the evidence dir; an `audit` sink is accepted.
- **ghost MCP client**: server notifications are kept (`recentNotifications()`, logged with
  `SOLOMON_GHOST_DEBUG=1`); `SOLOMON_GHOST_SHA256` pins the launch binary.
- `/api/device/mac-control` and `/api/control-mac` are fail-closed defensive-containment prefixes.

## Env flags

| Flag | Default | Effect |
|---|---|---|
| `SOLOMON_DEVICE_MAC_CONTROL_ENABLED` | unset | `true` pre-enables mac control, `false` forces it off |
| `SOLOMON_GHOST_MCP_CMD` | unset | ghost-os launch command (JSON array or path); unset → osascript only |
| `SOLOMON_GHOST_SHA256` | unset | pin of the ghost-os binary; mismatch → not started |
| `SOLOMON_GHOST_DEBUG` | unset | `1` logs ghost-os notifications |
| `SOLOMON_NATIVE_CONTROL_HOST_ENABLED` | unset | `1` re-opens the legacy host AX routes (still approval-bound) |
| `SOLOMON_BROWSER_EXECUTABLE` | unset | Chromium path; else a Playwright Chromium under `/opt/pw-browsers` |
| `SOLOMON_BROWSER_HEADLESS` | unset | `1` runs the browser headless |
| `SOLOMON_TESSERACT` | unset | OCR binary |
| `SOLOMON_OFFLINE` / `SOLOMON_SAFE_LOCAL` | unset | the browser only opens loopback pages; remote requests are aborted |

## Packaging

- `desktop/entitlements.mac.plist`: `com.apple.security.automation.apple-events`.
- `package.json` `build.mac.extendInfo.NSAppleEventsUsageDescription`.
- `scripts/solomon-mac-tcc-reset.mjs` also resets **Accessibility**, **AppleEvents** and
  **ScreenCapture** (`--services-json` lists them on any host).

## What needs the Mac (not provable in CI)

Hermetic proofs use an injected `MacExec` recorder, a stateful fake ghost-os app over real stdio, and
PATH fakes for the legacy lane; nothing actuates a real machine. On the operator's Mac:

1. Package with the stable identity, grant **Accessibility**, **Automation** (System Events) and
   **Screen Recording** to Solomon.app, and confirm `codesign -d --entitlements` shows apple-events.
2. Verify the real ghost-os output formats this build parses tolerantly. VERIFIED on ghost-os 2.2.1
   (2026-10-07, real bytes in `tests/control-surface-mac/fixtures/ghost-os-2.2.1-calculator.json`):
   `ghost_read` is `{"data":{"content":"…\n[button] Seven\n…"},"success":true}`, one `[role] Label`
   line per control and bare text for everything else, with no ids, values, focus or subroles;
   `ghost_context` is `{"context":{app,window},"data":{app,pid,window,focused_element:{name,role}}}`;
   `ghost_menu` does not exist (menus go to the AX lane). Because the outline has no subroles, ghost
   never types into a focus it cannot prove is not a password field, and never clicks a text field;
   those go to the AX lane. Still unverified live: the `ghost_hotkey` key names (`{keys:["cmd",…]}`
   matches the schema; `option`/`ctrl` spellings are unproven) and `ghost_screenshot` image content.
   VERIFIED read-only (2026-10-07, Claude in front): `ghost_context {app:"Finder"}` answers with
   Finder's OWN pid, and a closed app answers `Application 'X' not found or not running` — the re-focus
   pid check relies on both. Still unverified live: that `ghost_focus` / System Events `set frontmost`
   bring an app forward while the owner is typing in another one (macOS 14+ may decline activations; a
   declined one is refused, never clicked). VERIFIED live 2026-10-07 (macOS 26, Claude pid 14602 in front):
   System Events cannot see inside Calculator's SwiftUI window (7 elements, no keypad), while the AX C API by
   pid reads all 34 (keypad labels are descriptions, "7"; ghost-os shows their AXIdentifiers, "Seven"). One
   approved `mac.click {label:"Seven", app:"Calculator"}` through `MacToolProvider` pressed Calculator's
   Seven in place: the display went from `ln(ln(79))` to `ln(ln(79))×7` (read through `ghost_read`) and
   Claude stayed in front. That press answered AXError -25204 and was then misreported as "did not run";
   fixed after (M15h), and the fixed wording is not yet re-proven live.
3. Prove voice → propose → owner yes → commit → verify on Calculator and Notes through both lanes
   from the installed app; confirm the AX index-press stays stable between snapshot and press.
4. Tune `mac.ground` (Florence) only if `SOLOMON_VISION_GROUNDING=1` and the sidecar is installed;
   it is `UNAVAILABLE` otherwise.

## Known limits

- The tree-hash drift check is strict: any change in the front window between proposal and
  confirmation (a clock, a spinner) refuses the click; the owner re-asks. This is deliberate.
- `mac.media` drives Music or Spotify only (the running one); other players are not controlled.
- Quit/hide/media/volume/Shortcuts/OCR need the osascript lane; on a ghost-only host those tools are
  reported `enabled:false`.
- The legacy `activate-application`, `inspect` and `capture-screen` host routes keep their
  confirmed-flag gate; only press/type/focus/scroll moved to approvals.
