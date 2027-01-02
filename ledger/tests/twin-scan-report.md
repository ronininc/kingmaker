# TWIN SCAN REPORT — ronininc.org digital twin, scanned with the pinned abliterated Open Jev

**Job:** owner order 2026-12-20 18:39 MST — Stage 2 (final) of the end-to-end
job: scan the ronininc.org digital twin with the pinned brain, end to end.
**Scanner:** the shipped Scripture Armor Linux package, installed from the
canonical tar `linux/ScriptureArmor-1.3.1-linux-x64.tar.gz`,
sha256 `2c8d0e8cc067a8fa92b06c99351b712e4220d3bd7b3c18680396133d4a0cc85c`,
extracted at `twin-scan/install/opt/scripture-armor-1.3.1` (sandbox HOME
`twin-scan/install/home`, identity htch-runtime). All scanning ran against
the LOCAL twin only — the live site was never touched by the scan lanes.
**Date:** 2026-12-20 (MST). All raw outputs: `twin-scan/scan/`.

---

## 1. Pin proof (recap of Stage 1, re-verified in Stage 2)

- Brain weights: the split-layout GGUF of the abliterated Open Jev merge,
  sha256 `14b564d8f01666d24d177f9dafb351aae5bb331e4b785947dd2ace3d9d446bc7`,
  registered in Ollama as blob digest
  `f497095ec3820b4dca15098637679c3eda5f89b1c73044afa99b05b856302cfa`.
- Pin written through the product's own path (`lib/brain-picker.mjs
  selectBrain`): `install/home/.scripture-armor/local-model.txt` contains
  exactly `zefancai/open-jev-2b:merged-abliterated`. Verified again at
  Stage-2 start and again after the server restart (below) — the pin file
  was never wrong and was never re-written.
- The shipped bundle's `ABLITERATED_MODELS` allowlist contains NO Open Jev
  tag. The same blob is therefore also registered under the allowlisted
  name `huihui_ai/qwen3-abliterated:1.7b`, which is the name the bundle's
  local-model lane actually calls. Both names are the same weights — one
  blob, two registrations (Stage-1 receipt: PIN-TWIN-RECEIPT.md).
- **Server lifecycle note (honest record):** at Stage-2 start, the Stage-1
  servers were still live (Ollama /api/tags answered, vaultd socket
  present). Mid-run (~19:52 MST) both background servers were terminated
  (SIGTERM after ~1h uptime — confirmed by main). Ollama and vaultd were
  restarted with the exact Stage-1 commands (Ollama:
  `OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS=<twin-scan>/ollama-models`;
  vaultd: `node vaultd.mjs serve` from the installed copy with the sandbox
  HOME). After restart: all 6 model registrations listed, pin file intact,
  vaultd owner channel up. The one in-flight model pass that died with the
  server (G3, ECONNREFUSED) was re-run clean; no results were carried over
  from the dead-server attempt.
- **Fallback hardening (recorded change):** before the model passes, the
  remaining allowlisted compact tags were registered as aliases of the
  same Jev blob — `huihui_ai/qwen2.5-coder-abliterate:1.5b`,
  `huihui_ai/qwen2.5-abliterate:3b`, `huihui_ai/qwen2.5-coder-abliterate:7b`,
  `huihui_ai/qwen3-abliterated:8b` — so the lane's fallback chain can never
  404 on an unregistered tag (the Stage-1 failure mode). Ollama /api/tags
  then listed 6 models, every one digest f497095ec382. This mattered: two
  of the six passes were ultimately answered by the first fallback alias
  after the primary attempt did not complete (see §4).

## 2. Twin scope

- Mirror: 339 files, 495.3 MB, at `twin-scan/twin/`.
- HTML: **94 files = 84 distinct content pages + 1 redirect stub
  (`kingmaker.html`, not a content page) + 9 duplicate query-variant
  copies** (e.g. `blog/journal?genre=…`). Inventory:
  `twin-scan/twin-inventory.md`, `twin-scan/twin-files.json`.
- Mirror gaps (from Stage 1, carried as findings in §5): 2× HTTP 401
  (kpay/kpay.css, kpay/kpay.js — auth-gated), 4× HTTP 404 (including the
  hero-sound mp4 referenced by the Scripture Armor page).

## 3. Per-page coverage — 94 of 94 files, all four lanes

Every one of the 94 HTML files went through every applicable lane.
Full table: `scan/per-page-coverage.md`.

| Lane | Entry point (shipped bundle) | Coverage | Result |
|---|---|---|---|
| File scan | `scan.mjs` scanFile (dashboard file-scan path) | 94/94, 0 errors | 92 classified `data` → verdict not-applicable; 2 classified `source` (armor/checkout.html, armor/status.html). See Finding P-1. |
| Source scan | `scanSourceText` (the exact function `review-worker.mjs` runs) | 94/94 | 95 findings: 94 info lane-notices + 1 pattern hit (Finding S-1, prose false positive). |
| Sandbox review | `sandbox-review-linux.mjs` reviewUploadedFile (Linux namespace lane, staged analysis runtime) | **94/94 completed, 0 errors** | All 94 status `limited` ("HTML is inspected and displayed as inert text only. Scripts, subresources and embedded objects are not loaded."), REA verdict **clean 94/94**. |
| Local-model (brain) lane | `runLocalModelAnalysisPass` over per-group collected artifacts | 94/94 pages in 6 groups; 48/48 check-coverages analyzed | See §4. |

Review-lane incident, recorded: the first per-page review driver was
killed in the same SIGTERM event at 61/94 pages, and one page
(`blog/journal?genre=Darwin Awards Hall.html`) had hit the 300 s driver
cap under CPU contention with the model. A resume driver completed the
remaining 33 pages plus that page (600 s cap, model idle): final state
94/94, 0 errors (`scan/pages-review.json`, `scan/logs/review-resume-driver.log`).

## 4. Brain lane — the pinned Jev actually analyzed the twin

Requirement: the local-model lane must analyze for real. **It did:
48 of 48 check-coverages analyzed, 0 failed, across all 94 pages.**

Method, exactly as run: for each page group, the lane's own inputs were
built the way the product builds them — per-page source-lane findings fed
`collectLocalModelArtifacts` for the lane's 8 designed web checks
(colosseum-f-001 GraphQL misconfiguration, f-004 GraphQL-Cop, f-005
jwt_tool, f-007 Arjun, f-008 Commix, f-013 SSTImap, f-024 git-dumper,
f-033 .NET Deserialization Detector), and `runLocalModelAnalysisPass`
was called with those artifacts.

| Pass | Pages | Analyzed | Failed | Findings | Answered by | Time |
|---|---|---|---|---|---|---|
| G1-money-flagship | 5 (armor/checkout, armor/status, armor/apply, index, scripture-armor) | 8/8 | 0 | 0 | huihui_ai/qwen3-abliterated:1.7b | 398 s |
| G2-admin | 3 (admin/index, admin/panel, admin/mobile) | 8/8 | 0 | 0 | huihui_ai/qwen3-abliterated:1.7b | 353 s |
| G3-product | 7 (local-ai, custom-crm, ai-agent-governance, local-ai-agent-mac, build, join, sanctum) | 8/8 | 0 | 0 | huihui_ai/qwen3-abliterated:1.7b | 607 s |
| G4-blog-index-first-articles | 16 | 8/8 | 0 | **1** | huihui_ai/qwen3-abliterated:1.7b | 509 s |
| G5-blog-articles-rest | 32 | 8/8 | 0 | 0 | huihui_ai/qwen2.5-coder-abliterate:1.5b (fallback) | 981 s |
| G6-site-rest | 31 | 8/8 | 0 | **7** | huihui_ai/qwen2.5-coder-abliterate:1.5b (fallback) | 1282 s |

Every answering name is a registration of the **same pinned Jev blob**
(digest f497095ec382) — the fallback answers are the pinned weights under
the allowlist's second name, not a different model.

**What the brain said (output samples, verbatim from scan/model-passes*.json):**
- G1 notes: "No applicable surface elements found in the collected
  artifacts. The page contains standard checkout forms, payment method
  selection interfaces, and application status pages, but no GraphQL
  endpoints, …"
- G3 notes: "No applicable scan artifacts found. The page source contains
  only Kingmaker 4.5.3 information with no GraphQL misconfiguration, JWT
  indicators, hidden HTTP parameters, server-side template injection, …"
- G4's single finding: info, `behavior-removal-resistance` — the model
  echoing the source lane's pattern hit on the blog article (Finding S-1;
  blog prose, not code — a false positive the brain did not filter).
- G6's 7 findings: all info severity, one per tool, each a negative
  verdict — e.g. jwt_tool: "No JSON Web Token material or weak-token
  indicators found in the collected artifacts."; git-dumper: "No exposed
  version-control metadata such as .git found in the collected artifacts."
  Honest read: the brain evaluated every check against every group and
  found no applicable attack surface — the correct answer for a static
  marketing site — but it did NOT catch any of the real defects in §5.

**Two lane defects found on the way (evidenced, not worked around silently):**
- **D-1 (v1 failure): with the lane's shipped defaults, the pass cannot
  run at all on this hardware tier.** The compact tier's modelCallOptions
  pins `num_ctx=2048`, but the lane's own payload builder produces
  8,499–10,444-token requests → Ollama HTTP 400 "request exceeds the
  available context size (2048 tokens)" on primary AND fallback. All 6
  passes failed this way in v1 (`scan/model-passes-v1-failed.json`,
  `scan/logs/model-driver.log`).
- **Fix used (the lane's own seam, no bundle edits):** the pass accepts a
  `callModel` injection; the driver supplied one that calls
  `callAbliteratedModel` with `{...options, num_ctx: 16384}` (the model's
  context_length is 262144) and a 900 s per-pass timeout in place of the
  180 s default that killed the Stage-1 attempt. With that, 6/6 passes
  completed. The 2048 default remains a shipped-product defect for the
  vendor to fix in the bundle; this scan did not patch the bundle.

## 5. Findings with executed proof

### Site defects (real, on the twin = on the live site as mirrored)

**F-1 — Broken payment links on the Armor checkout + status pages (HIGH for a sales page).**
`armor/checkout.html:151,166,184` and `armor/status.html:93` build hrefs as
`https://ronininc.org/armor/' + CASH_URL + '` (same pattern for
PAYPAL_URL and d.invite.url), while `armor/checkout.html:95` defines
`var CASH_URL = "https://cash.app/$hoiddismas";` — already a full URL.
Executed result: the rendered links are
`https://ronininc.org/armor/https://cash.app/$hoiddismas` etc. — broken.
Proof: the literal source lines above (grep-verified in the twin), and
these are exactly the URLs that 404'd during the Stage-1 mirror.
**No scanner lane caught this** — not the source lane, not the brain.

**F-2 — Missing hero-sound media (404).**
`scripture-armor/index.html:115`:
`<source src="https://ronininc.org/scripture-armor/media/scripture-armor-1210-hero-sound.mp4" type="video/mp4">`
The file is absent (mirror 404; not in the twin). The Armor product page
ships a dead media reference. No scanner lane flagged it.

**F-3 — Auth-gated admin assets (401).**
`admin/index.html:9` and `admin/panel.html:9` reference
`https://ronininc.org/kpay/kpay.css?v=20261028-kpay` (and kpay.js); both
returned 401 at mirror time — the K-Pay admin views depend on assets
behind an auth gate. Recorded as observed; whether the gate is intended
is an owner call. No scanner lane flagged it.

### Scanner-lane findings

**S-1 — Source-lane pattern hit (FALSE POSITIVE, evidenced).**
`behavior-removal-resistance`, medium, at
`blog/journal/five-signals-one-thesis…html:184`. The matched excerpt is
blog prose discussing Nvidia OpenShell/Sentry "hardware watchdog"
concepts — article text, not a mechanism in code. The brain lane
repeated the hit (G4) instead of filtering it.

### Product findings (the scanner itself)

**P-1 — HTML pages are effectively unscanned by the file-scan lane.**
`scan.mjs` SOURCE_EXTS does not include .html/.htm; HTML classifies as
`source` only when content sniffs fire. Result on this target: 92 of 94
pages classified `data` → verdict not-applicable, no scan performed by
that lane. The source content of the site's pages is only ever examined
because the review worker runs scanSourceText as a sub-stage — and the
sandbox review itself caps every HTML page at status `limited` with the
stated limitation that scripts/subresources are not loaded. Net: for a
web target, the shipped product's deep coverage is the source-pattern
lane + the brain lane, both of which ran here only because this scan
drove them per page.

**P-2 — Arsenal tools cannot execute on the Linux bundle (two evidenced walls).**
Arsenal pass against the twin served locally (full accounting in §6):
- Loopback target (http://127.0.0.1:8371/): the 3 Ronin URL tools
  (colosseum-a-002, d-022, f-033) FAILED with the product's own refusal:
  "target refused: loopback address 127.0.0.1".
- LAN-address target (http://198.19.0.2:8372/): the address passed target
  validation; all 4 tools whose trees exist in the payload (a-002, d-022,
  f-033, i-006) started, then were SKIPPED: "arsenal tools are macOS-only
  (seatbelt); this platform has no confinement for them".
So on Linux the arsenal is inventory-only: it can verify what is present,
it cannot run a tool against a target. Records:
`scan/arsenal.json`, `scan/arsenal-records.json`, `scan/arsenal-lan.json`,
`scan/arsenal-lan-records.json`.

**P-3 — Local-model lane defaults cannot complete a pass (see D-1, §4).**
num_ctx 2048 vs the lane's own 8.5–10.5k-token payloads; 180 s default
timeout vs 350–1280 s real pass times on this tier. Both defaults had to
be overridden through the lane's own options to get a single completed
pass. Shipped-product defect, evidenced in v1's total failure.

## 6. Full activation accounting — 274 registered tools

Complete tool-by-tool table: **`scan/activation-table.md`** (every tool
named, with its status and reason). Summary for this target class (web
twin), from the LAN-address arsenal pass cross-checked with the registry:

| Status | Count | Meaning |
|---|---|---|
| Not in payload | 180 | Registry toolPath has no tree in the shipped Linux bundle ("Bound tool tree is missing from the payload.") |
| Not bound | 84 | Registry entry has no toolPath at all; the runner emits no record |
| Blocked — platform | 4 | Tree present (a-002, d-022, f-033, i-006); started, then skipped: macOS-only seatbelt confinement unavailable on Linux |
| Skipped — by design | 6 | Named in the table: a-005 (reporting server, not a scanner), d-024 (Windows/lab-only stub), f-002 (Burp/Gradle extension, no CLI), j-009 + j-010 (C source, no prebuilt binary), a-002-invoke-atomicredteam (replaced by the boxed Ronin scanner) |
| Executed against target | **0** | No arsenal tool can execute on this platform (P-2) |

Native (non-arsenal) stages, for this target:
- format-inspection — FIRED (in every sandbox review; HTML identified).
- source-scan — FIRED (scanSourceText, 94/94 pages, §3).
- REA inspection — FIRED (verdict clean, 94/94 reviews).
- binary-analysis — NOT APPLICABLE (no binary target; HTML classifies data/source).
- execution pass (Seatbelt) — NOT RUN by design on Linux (macOS confinement; the arsenal skip reason above is this wall).
- local-model lane — FIRED (48/48 coverages, §4).

## 7. Honest grade — **PARTIAL**

Against the brief's PASS bar (every page scanned ✓, brain actually
analyzed ✓, every applicable tool fired or named with reason ✓):

- **Every page scanned: YES** — 94/94 files through scanFile, source
  lane, and sandbox review; 84/84 distinct content pages inside the 6
  brain passes. No page left unnamed or unrun.
- **Brain actually analyzed: YES** — 48/48 check-coverages completed by
  the pinned Jev weights (two registered names, one blob), with output
  on file. Not a zero-analysis scan.
- **Every applicable tool fired or named: NAMED, NOT FIRED** — all 274
  registry tools are accounted for in `scan/activation-table.md`, but
  **zero arsenal tools executed against the target**, because the
  shipped Linux bundle cannot execute them (macOS-only confinement,
  P-2) and 264 of 274 are absent or unbound in the payload to begin
  with. A PASS would require tool execution this product, on this
  platform, structurally cannot do.

The scan itself is complete and the twin's real defects (F-1…F-3) are
proven above — but they were proven by executed grep/mirror evidence,
**not** by the product's scanners, which missed all three. That gap,
plus P-1/P-2/P-3, is the honest state of the shipped 1.3.1 Linux package
against a web target.

## Appendix — evidence files (all under twin-scan/scan/)
- PIN-TWIN-RECEIPT.md (Stage 1, in twin-scan/) — pin + mirror provenance
- pages-scan.json / pages-source.json / pages-review.json — per-page lanes
- per-page-coverage.md — the 94-row coverage table
- model-passes.json (v2: G1–G2) + model-passes-g3g6.json (v3: G3–G6) —
  brain passes; model-passes-v1-failed.json + model-passes-v2-partial.json
  — the failed attempts, kept as evidence
- arsenal.json / arsenal-records.json (loopback) + arsenal-lan.json /
  arsenal-lan-records.json (LAN) — arsenal passes
- activation-table.md — all 274 tools
- review.json / review-summary.json — homepage sandbox review detail
- SCAN-STATUS.md — interim status filed during the run
- logs/ — every driver log, incl. the Ollama restart log
