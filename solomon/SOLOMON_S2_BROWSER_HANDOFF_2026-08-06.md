# S2 · BROWSER & CONNECTOR — handoff 2026-08-06 (line-lead authored; station predated the protocol)

**Job:** harden the governed browser lane against Cloudflare/bot-detection with Patchright (Apache-2.0 drop-in Playwright-Chromium fork) + persistent profiles. Fixes the verified headless-blocked / headed-passes gap on Clover & Shopify.

| Change | File | Effect |
|---|---|---|
| `loadChromium()` prefers Patchright (runtime-computed specifier so tsc/bundler never hard-resolve it) → falls back to Playwright | `server/src/runtime/governed-browser-write-runtime.ts` | leak-closed browser when installed; unchanged behavior when not |
| resolver test seam `__setPortalBrowserModuleResolverForTests` (+ `__setPortalChromiumForTests` wins first) | same | patchright-preferred / playwright-fallback path is provable with neither installed |
| add `patchright` 1.61.1 dep (+ lockfile) | `server/package.json`, `server/package-lock.json` | anti-bot fork available |
| cf_clearance doc comment at persistent-context launch | same runtime | documents cf_clearance = IP+UA+TLS-bound → reuse from same egress only |
| new proof | `tests/governed-portal-patchright/run.ts` | patchright preferred; clean playwright fallback; override wins first |

**Merge note (line lead):** S2 branched off a stale base; I kept HEAD's keep-alive `liveContexts` logic + reset and grafted S2's patchright resolver into it. Two conflicts resolved in `loadChromium` + `driveGovernedWrite`.

**Verified (merged tree):** `governed-portal-patchright` PASS, `governed-portal-keepalive` 19/19, `vault-credential-login` 8/8, `credential-login-turn` 6/6, `tsc` 0.

**Ethics:** reliability for the operator's OWN consented logins only — no CAPTCHA-solving / proxy-rotation / fingerprint-impersonation.

**Operator one-time step:** `npm i` then `npx patchright install chromium` (falls back to Playwright until then).

**Next S2 pickups:** thread patchright through the headed `openLoginPortalSession` path too (not just the headless write reopen); build the generic form-detection cascade (autocomplete `username`/`current-password`/`one-time-code` → ARIA/role locators → Chromium autofill heuristics) so the universal connector logs into arbitrary sites without hand-written selectors.
