# Freebuff helper and free API lane: follow-up map

Current state: items 3, 4, 5, 6, 7, 8 and 9 are done (CLI/MCP free-lane test, zero-cost gate, 429/5xx errors, missing-model list, free-api meter check, readable models table, docs synced). Items 1 and 2 are blocked here: this VM has no Freebuff key, the free API returned HTTP 404, and Ollama is not installed. The rest are open. Each item names what proves it is done.

## 1. Live-test the free lane with a real `fb-free-` key (BLOCKED in this VM: no key, HTTP 404)
- **Why:** the free API base (`https://api.freebuff.page/v1`) comes from the published quickstart. The address returned HTTP 404 from the build VM on 2026-12-27. A real key proves the base URL, model IDs, model list, and reply parsing.
- **Step:** owner joins the waitlist, gets a key, saves `FREEBUFF_API_KEY` in project secrets. Run `kingmaker helper models` and one `kingmaker helper check`.
- **Done when:** `kingmaker helper models` lists the free catalog, one `check` returns a JSON verdict with `lane: "freebuff"`, and the result is written to a small report file.

## 2. Live-test the local Ollama fallback on the Mac (BLOCKED in this VM: no Ollama)
- **Why:** no real Ollama model has been called through `free-helper-lane.mjs`. This is the lane that works today at zero cost.
- **Step:** on the Mac with no `FREEBUFF_API_KEY`, run `kingmaker helper check --question ... --work ...` and `kingmaker helper assist --task ...`. Check the result has `lane: "local"`.
- **Done when:** both calls answer from a local model and the output shows the chosen model tag and `advisory: true`.

## 3. Add one MCP and CLI test for the free lane (DONE)
- **Why:** unit tests cover `freebuffChat` and catalog routing. They do not prove that `kingmaker helper check`, `kingmaker helper models`, and the `kingmaker_helper` MCP tool use the free endpoint and default model with a `fb-free-` key.
- **Step:** add cases to `test/freebuff-helper.test.mjs` with a `fb-free-` key and fake transport.
- **Done when:** `node --test test/freebuff-helper.test.mjs` covers the free lane through CLI and MCP.

## 4. Add a zero-cost check gate for Kingmaker tasks (DONE)
- **Why:** the helper is manual today. An optional step after a task asks the local or free lane to check the result and records the verdict as evidence. That turns the helper into real bill reduction.
- **Step:** design the gate so it never blocks a task and never acts on a `fail`. Record the verdict, model, and lane in the task report.
- **Done when:** one ran task has a saved check result and the report names the lane and zero cost.

## 5. Add a 429 / allowance message for the free lane (DONE)
- **Why:** the free API counts daily plan hours when an invite is granted. A 429 or allowance error should tell the caller to wait or use the local lane, not to check credits.
- **Step:** keep one request and no retry. Map 401, 402, 429, and 5xx to clear free-lane wording in `lib/freebuff-helper.mjs` and `lib/freebuff-brain.mjs`.
- **Done when:** tests show each status maps to a message with no "credits" word for `fb-free-` keys.

## 6. Show valid models when a free model ID is missing (DONE)
- **Why:** free model IDs can change (`deepseek/deepseek-v4-flash-fast` may not exist at invite time). A bad-model error should list valid IDs from `/models`.
- **Step:** on `bad_model` or an HTTP 400 model error, read the model list once and show the IDs. Do not auto-retry the chat call.
- **Done when:** one test shows a bad model ID produces the current ID list.

## 7. Verify the billing meter and reports for `free-api` (DONE)
- **Why:** `meterCloud` now records `billing: "free-api"` for free keys. Ledger, reports, and CLI summaries must handle that value or cost reports will be wrong.
- **Step:** search for `developer-api` and `billing` in the meter and report code. Add handling if any report assumes only paid billing.
- **Done when:** a test or sample meter entry with `billing: "free-api"` appears correctly in the report.

## 8. Make `kingmaker helper models` readable (DONE via `--table`)
- **Why:** the command returns raw JSON. A short table of model IDs would make choosing a free model easier.
- **Step:** add a `--table` option or a short plain-text layout that keeps JSON as the default.
- **Done when:** the CLI prints the model list and default model for the key's lane in a readable form.

## 9. Sync the provider doc and provider lane wording (DONE)
- **Why:** `docs/OPTIONAL-CLOUD-PROVIDERS.md` and `docs/MODEL-EVIDENCE-OWNERSHIP.md` still describe Freebuff as website-only. `lib/optional-cloud-provider.mjs` now has the free API lane.
- **Step:** update both docs to name the two API lanes and the free app pool limit. Keep it short.
- **Done when:** both docs match the code and the doc review has no stale "no API" line.

## 10. Recheck the Freebuff terms when the invite arrives
- **Why:** the terms are new and can change. The free API is new too. Keep a dated note that cites the terms page and what automated use is allowed.
- **Step:** on the day the invite arrives, read the terms and the free API quickstart. Add a dated note to `docs/freebuff-helper.md`.
- **Done when:** the doc has a dated terms note and any rule change has a matching code change.
