# Ronin CRM — Audit Clearance Dispositions (2026-12-26)

Scope: Ronin CRM only (ronininc/ronininc-crm), NOT OroSolu. Sources of record, both pulled
read-only as tarballs; no pushes, no merges, no deploys, no live CRM data touched. The CRM
muse seat was not needed and not written to.
- Standard build: GitHub main `cd1d1a08` (2026-12-26T08:20Z) — `mobile-app/` v1.0.0.
- Strict build: branch `dot/dedicated-crm-strict-pqc-102-20261226` — `mobile-app/` v1.0.2
  with the native `ronin-secure-transport` module (strict hybrid TLS, isolated cookie
  store). Its `public/` and `test/` web files are byte-identical to main's, so the R06/R07
  fixes cover both branches; only `mobile-app/` diverges.

Fix vehicles: local git repo `repo/` in this folder, two branches, nothing pushed
(applying upstream is the owner's call):
- `fix/audit-2026-12-26-ronin-crm` — commit `b007d96` on baseline `cb7980b` (= main
  subtrees). Patch: `audit-2026-12-26-ronin-crm.patch` (14 files, +477/−64).
- `fix/audit-2026-12-26-ronin-crm-strict` — commit `cb34af8` on strict baseline `67c73d6`.
  Fix-only patch: `audit-2026-12-26-ronin-crm-strict-fix-only.patch` (7 files).

Evidence labels: "proven" = executed in this VM against the patched code; "source" =
read and verified in source only. Baseline comparisons were run against the unpatched
main extract (`main/`) kept in this folder; patched working copies in `work/`.

---

## R01 — P1 — Malformed successful responses look like login or crash on Today — FIXED

Root cause (source, main): `mobile-app/src/lib/crm.ts` parsed every body with
`res.json().catch(() => ({}))` and no shape check; `me()` caught every error and returned
null. A 200 with a wrong-shaped body therefore became either a null user (the sign-in
screen — a logout that never happened) or a brief object missing fields, which Today
dereferenced (`brief.needs_tap.length`, `brief.glance.*`) and crashed on. The Wall screen
had the same exposure (`wall.states.map`, `wall.columns[state].map`).

Fix (commit b007d96):
- `crm.ts`: error taxonomy — `SignedOut` (401 only), `OfflineError`, `ServerError`,
  `MalformedResponse`; `api()` accepts a schema validator and throws `MalformedResponse`
  on a non-JSON or wrong-shaped 2xx body.
- Exported validators `isUser`/`isMeResponse`, `isBrief`, `isWall`; Today and Wall now
  load through them. A malformed brief/wall renders a named error ("came back in a shape
  the app could not read. Nothing was changed."), never a crash, never an empty screen.
- `me()` returns null only on a proven 401; every other failure throws its real type.
- Root gate (`app/_layout.tsx`): when the launch session check fails for a non-401 reason
  and there is no user, it shows that error with a retry instead of the sign-in screen.

Evidence (proven): `proofs/app-logic.proof.mjs` — 17/17 checks against the transpiled
patched `crm.ts` with a scripted fetch (malformed /me → MalformedResponse, non-JSON 200 →
MalformedResponse, network failure → OfflineError, real 401 → null, brief/wall schema
accept/reject). The same proof run against unpatched main fails at the first check
(me() swallows the malformed body). `npx tsc --noEmit` clean and `npx expo lint` exit 0
on the patched app (baseline lint also clean).

Strict build (FIXED there too, commit `cb34af8`): the 1.0.2 source had the identical
defects over the protected transport — `me()` caught everything into null, no schema
checks anywhere, and every native transport failure surfaced as the generic
"connection unavailable" error that `me()` then swallowed into a sign-out. The strict
fix adds a typed `ProtectedTransportError` in `transport.ts` (generic message preserved;
no path/payload/cookie/TLS detail exposed), the same taxonomy and validators in its
`crm.ts`, and the same Today/Wall treatment. Evidence (proven):
`proofs/strict-app-logic.proof.mjs` — 14/14 checks against the transpiled patched
transport + crm with a scripted native module; the same proof fails at the first check
on the unpatched strict source. tsc + lint clean on the patched strict app.

## R02 — P1 — Logout UI may clear while the persistent session remains — FIXED (with a SEAT follow-on)

Server side verified sound (source, main): `worker/auth.ts handleLogout` deletes the
session row from D1 and returns a clearing cookie. The defect was client-side:
`crm.ts signOut()` fired the POST with `.catch(() => {})` and `session.tsx` immediately
cleared the user — so an offline or dropped logout left the server session (14-day
lifetime, `worker/http.ts SESSION_DAYS = 14`) and the shared native cookie fully live
while the UI claimed the owner was signed out.

Fix (commit b007d96):
- `crm.ts signOut()` now returns `'revoked' | 'unverified'`: it posts the logout, then
  proves the session is gone by requiring `/api/auth/me` to answer 401, retrying up to
  3 times with backoff. Anything short of that proof is `unverified`.
- `session.tsx`: the user is cleared only on `revoked`. On `unverified` the session stays
  on screen with `signOutPending` set and the message "Sign out did not finish. You are
  still signed in on the server…"; Today renames the button "Sign out (not finished)".
- The pending revoke retries itself when the app returns to the foreground (AppState),
  the usual moment connectivity is back, and on manual refresh.

Evidence (proven): proof script R02 checks — logout + proven 401 → `revoked`; logout
accepted but session still live → `unverified`; logout unreachable (offline) →
`unverified`. tsc + lint clean as above.

Strict build (FIXED there too, commit `cb34af8`): its `signOut()` already guaranteed the
local half — the native session is cleared in a `finally` — but the server-side revoke
was a single swallowed POST with no verification and no report. The strict fix verifies
first (logout POST, then /me must answer 401, retried) BEFORE clearing, because clearing
first would destroy the only credential that can ask for the revoke; it then clears
unconditionally, preserving this build's guarantee, and returns `'revoked' |
'local-only'`. A local-only sign-out is stated on the sign-in screen ("Signed out on
this device. The server could not be reached to end its copy of the session, so that
copy ends when it expires on its own. Its credential no longer exists on this device.")
— accurate, because once the native cookie store is cleared, no device holds a usable
copy of that session. Evidence (proven): strict proof R02 checks (revoked / local-only
with session still live server-side / local-only with transport down; native clear
executed in all three). tsc + lint clean.

SEAT follow-on (standard build only; exact work order): if the standard app is
force-killed while offline with a revoke still unverified, no in-app retry survives the
restart, and the server session lives out its 14 days. Durable fix at the seat that
builds the app: (1) `npx expo install expo-secure-store`, persist a `pendingRevoke`
flag in `signOut()` before the first attempt and clear it only on `revoked`; (2) in
`SessionProvider`'s launch effect, if the flag is set, run the verified sign-out before
the first `me()` and only then check the session; (3) clear the WebView/native cookie
store for the CRM origin on verified revoke (react-native-webview CookieManager or the
platform store) so the in-app pages cannot ride a stale cookie; (4) verify on a dev
build (`npx expo run:android` / `run:ios`) — kill-app-mid-sign-out-offline is the
acceptance case. Not done here: it adds a native module and cannot be verified from
this VM. (The strict build does not need this follow-on: its native clear is
unconditional, so a killed app holds no usable session.)

## R03 — P1 — Native in-app navigation trust needs exact origin verification — FIXED

Root cause (source, main): `mobile-app/src/ui/crm-web.tsx` admitted a navigation when
`url.startsWith(ORIGIN)` — a string prefix, not an origin. `https://www.ronininc.org.evil.example/…`,
`https://www.ronininc.org@evil.example/…` and `https://www.ronininc.org:443@evil.example/`
all pass that test and would load a hostile host inside the WebView that runs with
`sharedCookiesEnabled` — i.e. holding the CRM session cookie.

Fix (commit b007d96): the URL is parsed and `u.origin` must equal the parsed ORIGIN
exactly (scheme + host + port); `about:`/`blob:`/`data:` remain allowed as before;
any other http(s) URL still opens in the system browser; an unparseable URL never
loads in-app.

Evidence (proven): `proofs/r03-origin-check.txt` — old vs new predicate over 5 URLs:
the real origin admitted by both; the three lookalike hosts admitted by the old check,
rejected by the new one; plain-http rejected by both. tsc + lint clean.

Strict build: not applicable, and stronger by construction (source): its `crm-web.tsx`
mounts no WebView at all — every web surface renders the strict-mode unavailable screen
and no session cookie is ever shared with a web engine. No change made or needed.

## R04 — P2 — Offline/server errors confused with logout or stale data — FIXED

Root cause (source, main): one undifferentiated failure path — `me()` returned null for
every failure (offline looked exactly like logout), screens rendered whatever arrived
last with no ordering guarantee, and a failed refresh replaced good on-screen data
with an error (or worse, left stale data unlabeled).

Fix (commit b007d96):
- The R01 taxonomy is the mechanism: only a 401 is a sign-out anywhere in the app;
  offline, server and malformed failures each surface as themselves.
- Refresh fencing (`fence()` in `crm.ts`): Today, Wall and the session provider tag
  every load with a sequence token; only the newest load may publish, so a slow older
  response can never overwrite newer state.
- Explicit stale state: when a refresh fails offline (or returns an unreadable body)
  while a brief/wall is already on screen, the data stays up under a visible label
  ("Offline. Showing the last brief the phone received; it may be out of date." /
  "The newest brief could not be read. Showing the last good one."). With nothing on
  screen, the failure shows as an error, not as empty data.

Evidence (proven): proof script R04 checks (offline throws OfflineError rather than
returning null; fence makes the older token non-current). tsc + lint clean. The strict
build received the same treatment in its own idiom (transport failure =
ProtectedTransportError, distinct from sign-out; fencing and stale labels on Today and
Wall) — strict proof R04 checks pass.

## R05 — P1 GAP — Strict hybrid transport preview lacks Money, Seeker and other WebViews — GAP CONFIRMED, safe path already in place; parity itself is SEAT product work

Disposition: the gap is real and stands exactly as the audit states. Nothing in this
lane weakens the strict transport to close it, per the audit's own instruction — and
no change was needed to make the gap honest, because the strict build already takes
the safe path.

Evidence (source): the strict build lives on branch
`dot/dedicated-crm-strict-pqc-102-20261226` (`mobile-app/` v1.0.2, native module
`modules/ronin-secure-transport`: strict hybrid TLS + isolated cookie store). In the
standard build, Money and Seeker are pure WebView screens
(`app/(tabs)/money.tsx` → `CrmWeb path="/companion/"`, `app/(tabs)/seeker.tsx` →
`CrmWeb path="/m/#seeker"`). In the strict build, `src/ui/crm-web.tsx` mounts no
WebView at all: every web surface renders an explicit screen — "Money unavailable in
strict mode" / "Seeker unavailable in strict mode" — stating that the page's web
engine has no verified hybrid TLS, that it is blocked in this build, that no web
session has been opened, and that native Today, Wall and the CRM directory remain
available. That is the safe path (explicit unavailable screen, no silent tab drop, no
WebView fallback inside the strict transport), already implemented by the build's own
authors.

What remains is feature parity itself, which is a product build, not a clearance fix:
SEAT work order — implement Money and Seeker natively in the strict app against the
same CRM APIs the web pages use (Money: the companion money surface's endpoints;
Seeker: the voice surface, which additionally needs a protected-transport story for
its audio channel), OR keep the unavailable screens and ship the strict build
explicitly labeled a transport preview. Until one of those is chosen and done, the
strict build must not be described as feature-parity with the standard build.
Acceptance evidence for the native route: Money and Seeker functioning in the strict
build with the audit's synthetic hybrid-transport and cookie-lifecycle checks
re-run green, and no WebView mounted.

## R06 — P2 — Cloud-agent Connect: malformed status handling; connection unverified — FIXED (status handling); live verification is not a code state

What was already true on main (source): commit `bc7a72e0` (2026-12-25, PR #467) routed
Connect to the exact credential and the panel copy already refuses to call an issued
key a connection ("Key issued · never used · live connection not verified"; only a
verified readiness record lights a bot).

What remained (source, main): `public/admin/connectors.js model()` walked status
answers without shape checks — a non-array `providers` or `agents` threw inside
`.filter`/`.find` and killed the whole panel; a null entry in the token list threw;
a non-object `live` or non-array `reasons` was trusted. And `read()` let a non-JSON
200 reject the whole `Promise.all`, leaving the panel stuck on "Checking your
connections…".

Fix (commit b007d96): every list the model walks is shape-checked first
(`Array.isArray` on providers/agents/token entries/reasons; object check on
`stripe.live`); a wrong-shaped social answer now reads "Could not check. Try again in
a moment." like a missing one; `read()` maps a JSON parse failure to null (same
"Could not check" path). No state is guessed in either direction.

Evidence (proven): `test/connectors-malformed.test.mjs` (in the fix commit) — 5 tests
over malformed shapes plus a well-formed control: 5/5 pass on the patched file, 3/5
fail on unpatched main. Existing `test/connectors.test.mjs`: 4/5 pass both before and
after the patch; the one failure ('a bot is connected only while it holds a live key')
fails identically on unpatched main — it predates the Dec 25 readiness doctrine and
was not touched. `node --check` clean on the patched file.

Not a code state: whether any cloud agent is actually connected right now can only be
proven by that agent's live readiness heartbeat against the production CRM. This lane
is read-only against live systems by its rules, and an issued key is not readiness —
so the honest current statement remains the panel's own: unverified until a readiness
record says otherwise. No disposition stronger than that is available from this VM.

## R07 — P2 — PWA offline readiness differs between admin and companion — FIXED

Root cause (source, main): the companion PWA has a real offline story (cached shell,
network-first, plain-text offline fallback in `public/companion/sw.js`) but the page
itself never says it is showing a saved copy; the admin PWA is installability-only
(`public/admin/sw.js` never intercepts a fetch — always live network) and likewise
never says anything when the connection drops. Neither register script listened for
online/offline at all. Same event, two different silent behaviors.

Fix (commit b007d96): both register scripts now show and clear an explicit offline
banner, worded to each app's actual behavior, in the same visual shape:
- Admin (`public/admin/sw-register.js`): "You are offline. The admin always loads live
  from the server and keeps no cached copy, so this screen cannot refresh until you
  reconnect."
- Companion (`public/companion/sw-register.js`): "You are offline. You are seeing the
  last saved copy of this screen; it may be out of date, and changes cannot sync until
  you reconnect."
Cache-bust versions bumped so installed PWAs pick the change up: admin panel.html
`sw-register.js?v=20261226-r07`; companion index.html and the SW shell list
`sw-register.js?v=4`.

Evidence (proven): `test/pwa-offline-state.test.mjs` (in the fix commit) — 4/4 pass:
both scripts carry the listeners and the correct wording; the admin SW still contains
no cache/respondWith interception (the wording is the truth); the version bumps are
in place. `node --check` clean on both patched scripts. Not run here: an installed-PWA
device pass (needs a phone/browser seat); the banner code is the same DOM pattern as
the pre-existing update bars in both files.

---

## Summary

- FIXED: R01 (both builds), R02 (both builds; standard build keeps one SEAT follow-on
  for the force-killed-offline case), R03 (standard build; strict build mounts no
  WebView by design), R04 (both builds), R06 (status handling; the web files are
  identical on both branches), R07 (both branches, same files).
- SEAT: R05 native Money/Seeker parity for the strict build (work order above; the
  explicit-unavailable safe path is already in place and protection was not weakened),
  and the R02 standard-build durable-revoke follow-on.
- OWNER-ONLY: none. Applying the local branches/patches upstream (push/PR/deploy) is
  the owner's tap, per this lane's rules — it has not been done.
- WALLED: none.

Reproduce the evidence: after `npm ci` in `work/mobile-app` (the proofs borrow its
TypeScript), `node proofs/app-logic.proof.mjs` and
`node proofs/strict-app-logic.proof.mjs`; in `repo/`:
`node --test test/connectors-malformed.test.mjs test/pwa-offline-state.test.mjs`;
in `work/mobile-app` and `strict-work` after `npm ci`:
`npx tsc --noEmit && npx expo lint`.
