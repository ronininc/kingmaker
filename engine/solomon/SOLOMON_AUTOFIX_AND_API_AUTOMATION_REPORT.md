## Executive summary

This pass made Solomon easier to set up without changing its core safety rules.

The biggest improvements are:

- a simpler paste-first connector flow
- an optional local-only key finder
- clearer support routing to `www.ronininc.org`
- real fixes for update payload compatibility and quick provider detection

Solomon still stays fail-closed, keeps deterministic governance in control, and does not send discovered secrets off the device.

## Real issues found and fixed

1. First-run setup still asked for too much manual detail.
   Fix: the first-run connector step now starts with one main paste box and only opens manual details when Solomon still needs them.

2. Quick Connect and first-run onboarding were not sharing the same low-friction connector help.
   Fix: both now use the same paste-first recognition helpers and the same local key assist flow.

3. Users had no visible, consent-based way to look for a likely local API key.
   Fix: Solomon now offers an explicit local-only helper that searches only approved config locations and shows masked results until the user chooses one.

4. Raw pasted API keys were not always strong enough to identify the provider safely.
   Fix: key-shape recognition was improved so supported Anthropic and OpenAI style keys can draft the right connector with less typing.

5. Update/help messaging still had uneven routing and older support wording.
   Fix: update, entitlement, config, and UI help paths now point users to `www.ronininc.org`.

6. The update check flow had a compatibility gap between client and route payload names.
   Fix: update routes and client calls now accept both `bundleJson` and `bundle`.

## What changed in API onboarding

Solomon now aims for this flow:

1. Paste an API key, endpoint, or service info.
2. Solomon tries to detect the service.
3. Solomon drafts the connector.
4. Solomon explains what is missing in simple words.
5. Solomon lets the user test and activate it when safe.

If Solomon cannot tell what the service is with enough confidence, it stays blocked and points the user to Advanced Options instead of guessing.

## How local key discovery works

The local key helper is optional and visible.

It works like this:

1. The user chooses to search.
2. Solomon explains that the search stays on this device.
3. Solomon looks only in approved places.
4. Solomon shows masked matches.
5. The user must choose a match before Solomon uses it.

Nothing found by this helper is sent to Ronin or any outside service automatically.

## What is searched and what is NOT searched

### Searched

- current Solomon runtime environment variables
- Solomon config locations
- supported local app config files for OpenAI and Anthropic style keys
- optional bounded developer env files in common development roots when the user chooses the wider search

### Not searched

- browser passwords
- email
- chat logs
- password managers
- arbitrary personal documents
- vague full-disk scraping

## How update/help routing now works

If an update, setup step, or validation step fails, Solomon now gives a clear help path:

- `www.ronininc.org`

The wording is simple on purpose:

- Need help with Solomon? Go to `www.ronininc.org`.
- If this update or setup fails, go to `www.ronininc.org` and contact us.

Solomon still does not send logs off-device automatically.

## What stayed unchanged in core behavior

These core behaviors were preserved:

- deterministic governance
- universal connector architecture
- guided activation and lifecycle states
- SAFE_MODE defaults
- action approval and HIGH_RISK_MODE gating
- replay safety
- audit chain and ledger integrity
- licensing and activation boundaries
- first-run install, Terms, and onboarding flow

## Validation performed

- Server build passed.
- App build passed.
- Packaged desktop smoke run passed.
- `test:first-run` passed.
- `test:drift-lock` passed.
- `test:autofix` passed.

Live checks passed:

- `GET /api/health`
- `GET /api/health/status`
- `GET /api/config`
- `GET /api/onboarding/status`
- `GET /api/entitlement`
- `POST /api/config/recognize-service`
- `POST /api/config/discover-local-keys`
- `POST /api/evaluate`
- standard-mode action execution rejection
- replay determinism check
- update-check support routing on failure

Specific live proof:

- local key search without consent was blocked
- local key search with consent returned masked summaries
- raw Anthropic-style key input was recognized without manual provider entry
- unlicensed high-risk mode still failed closed
- replay still returned a deterministic match when called correctly
- final runtime was reset to clean first-run `SAFE_MODE`

## Remaining limitations

- Real outside provider proof still needs real third-party credentials.
- The local key helper only checks approved bounded locations. That is intentional for safety.
- The helper redacts by default, so a power user may still need Advanced Options for deeper local troubleshooting.
- Windows packaging still shows normal unsigned-app warnings until the installer is signed.

## Exact next best improvement path

The next best improvement is a small guided “Use this found key” confirmation step inside the first-run wizard that shows the detected provider, the masked key, and the exact next test Solomon will run before activation.

## What this proves

This pass proves that Solomon can now:

- guide a user into first connector setup with less typing
- help find likely local keys safely and only with consent
- keep safety boundaries intact while becoming easier to use
- point users to a clear human support path when something goes wrong
