# Solomon — Evidence Spine + Knowledge Base: Desktop Binding & Bootstrap Plan

**Prime directive:** nothing counts until it rides into every packaged install and provisions itself on first launch. Browser-preview verification is a step, never the finish line. This plan binds the evidence spine (authority → live source render → cross-source synthesis → confidence) and the local knowledge base (per-field SQLite nodes) to the desktop app, bootstrapped on every install — and states the reusable doctrine the rest of the system already follows.

## 0. The three-lane binding doctrine (how ANY capability reaches every install)

Grounded in the real pipeline (`desktop/build-desktop-assets.mjs`, `desktop/run-electron-builder.mjs`, `desktop/main.mjs`):

| Lane | What rides it | Mechanism | Presence-gate? |
|---|---|---|---|
| **CODE** | server (`server/src` → tsc) + app (`app/src` → vite) | staged into `desktop/build/runtime/{server,app/dist}` → `extraResources` `solomon-runtime` | no — always in |
| **ASSET** | large runtime data (voice-runtime, guardrails, models, **knowledge nodes**) | `scripts/solomon-build-*.mjs` stages `desktop/build/<asset>` → `extraResources` entry | **yes** — bundle-if-staged |
| **PROVISION** | first-run registration, DB seeding, host tools | `main.mjs ensureRuntimeBootstrap()` → `solomon-bootstrap-*.mjs` on launch | idempotent, verify-once |

**Rule for every new capability, forever:** decide which lane(s) it uses. Pure logic → CODE (automatic). Bundled data → ASSET (presence-gated `extraResources` in `run-electron-builder.mjs`, NOT `package.json` — the override drops package.json entries, per the electron-builder override hazard). Anything that must exist in the writable data dir at runtime → PROVISION on launch.

## 1. Evidence spine → desktop (≈90% already on the path)

The server + client evidence work from this session (`domain-authority.ts`, `source-quality.ts` OFFICIAL tier, `answer-evidence.ts` lead+synthesis+highlightSpan, `grounded-answer.ts` lead reorder, contract fields, `DiffEvidenceBoard` LeadSourceLive) is **pure CODE** — it rides `build:server` + `build:app` → `build:desktop` into `solomon-runtime` with zero extra packaging. What remains:

1. **Delete the dev-harness scaffolding** so it never ships: `app/lead-preview.html`, `app/src/dev-preview.tsx`, `app/public/mock-source.html`.
2. **Finish #11** (renderActualFrom source-render branch, `observe` route → `observePublicPage`, narrow the Titan render regex, voice live-iframe) — all CODE lane.
3. **Multi-source voice display (#13)** — CODE lane (client + the voice command router).
4. **In-app verification (the real "make it real"):** a packaged smoke (`desktop/run-packaged-smoke.mjs` sibling) that launches the built `.app`, runs one grounded turn, and asserts the lead source renders live in the center box **in the packaged app** — replacing the browser harness as the proof of record. Gated behind `SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH`.

## 2. Knowledge base → desktop

### CURRENT STATE — VERIFIED 2026-08-17 (much is already built + WIRED; correcting the earlier "genuinely new" framing)
**Already built and wired — do NOT rebuild:**
- `local-corpus.ts` — corpus search (`findInCorpus`) over `SOLOMON_CORPUS_DIR` (= `SOLOMON_DATA_DIR/knowledge/sources`). The seed-corpus directory seam exists.
- `corpus-first-research.ts` (`researchCorpusFirst`, Coverage FULL/PARTIAL/NONE) — **WIRED into `inquiry-engine.ts`** (+ source-capture, monthly-maintenance). Corpus-before-web is live, not dark.
- `corpus-verification.ts` — verify-once. `node-packs.ts` / `node-registry-runtime.ts` — governed node install/execute. `knowledge-engine.ts`, `sovereign-knowledge-base.ts`.
- `build-desktop-assets.mjs` already stages a **`knowledge-runtime`** (relocatable CPython + docling + MediaPipe) AND **`knowledge-foundation`** — per-engine expertise docs indexed into per-engine **LanceDB/DuckDB shards on first startup**.
- **`docs/corpus-bootstrap-plan.md`** — a prior 13-agent licence-gated sweep already picked the Tier-1 corpora (~15.2 GB): IETF/WHATWG/ECMA/lang-docs, Wikisource, Kaikki multilingual dict, multi-tradition scripture *in original languages with variant apparatus*, Perseus Greek/Latin *pinnable to citation*, GovInfo law, primary economic data, FRUS. Its epistemics already match the operator's (primary > secondary, "the contest is carried, not settled").

**NOT done — the genuinely missing work:**
1. **The corpus DOWNLOADER** — no script fetches the Tier-1 corpora; the local corpus dir is EMPTY on this machine. Build `scripts/solomon-bootstrap-corpus.mjs` per `corpus-bootstrap-plan.md` (licence-gated, hash-keyed verify-once, 8GB-aware, resumable).
2. **Per-FIELD nodes** — today it's per-ENGINE expertise shards; add per-knowledge-field nodes + register in node-registry.
3. **Multilingual + cross-lingual keyword routing** (see §7).
4. **Claim-level credibility + primacy/propaganda epistemics** (see §7).
5. **Wire corpus results INTO the evidence spine** — a corpus hit must become an `EvidenceSource` and render in the center box with the cite-the-line + translation-highlight treatment (§7). Verify `inquiry-engine` → `answer-evidence` carries corpus sources.

No Postgres — local `node:sqlite` + the existing corpus dir + LanceDB/DuckDB shards, per the locked decision. This section is DESKTOP BINDING; **`docs/corpus-bootstrap-plan.md` owns WHICH corpora** — keep them cross-referenced, not duplicated.

### 2a. Seed nodes — ASSET lane (ships with every install)
- New `scripts/solomon-build-knowledge-nodes.mjs`: builds small, curated, high-value **seed** SQLite corpora (one file per field, more for big fields) into `desktop/build/knowledge-nodes/<field>.db` — read-only baseline education.
- Add a **presence-gated** `extraResources` entry in `run-electron-builder.mjs` (mirrors the voice-runtime block): `{ from: 'desktop/build/knowledge-nodes', to: 'knowledge-nodes' }` when staged.
- Wire `solomon:build-knowledge-nodes` into `package:prep` / `build:all` so seeds stage before packaging.

### 2b. First-run provisioning — PROVISION lane
- New `scripts/solomon-bootstrap-knowledge-nodes.mjs`, invoked from `main.mjs ensureRuntimeBootstrap()` on launch:
  1. Copy the read-only seed corpora from `Resources/knowledge-nodes/<field>.db` into the **writable** data dir (`getSqliteDir()` / `SOLOMON_DATA_DIR/nodes/<field>.db`).
  2. Register each node in `node-registry-runtime` with `nodeKind='knowledge'`, capabilities, and field authority.
  3. Seed the keyword-router TRIGGERS for each field.
  4. **Verify-once** (hash the seed) so re-launch is idempotent and cheap.

### 2c. Large corpora — on-demand growth (deferred, license-gated)
- Fields too big to bundle grow at runtime via the ingestion pipeline pulling **legit-open** sources (arXiv, PubMed Central OA subset, public-domain, gov/.edu) on first use or an explicit "grow the library" action — quarantined + permissive-license-gated + verify-once. Presence-gate: use bundled seed until grown.

### 2d. Ingestion pipeline — the legally-clean substance-extractor
- New `scripts/solomon-ingest-knowledge.mjs`: reads a source and writes **structured knowledge** — `{claims, method, reasoning-pattern, conclusion, failure-modes, provenance, primacy-tier}` — **never the verbatim prose** (copyright protects expression, not ideas/facts/methods/conclusions). Patent check rides at product-BUILD time, not ingestion. Runs at build time (seed nodes) and runtime (growth).

## 3. Routing unification + epistemics (CODE lane)

- **One keyword classifier**: unify `detectQuestionDomain()` (`domain-authority.ts`) with `engine-knowledge-router` TRIGGERS so a question's words select — in one pass — the engine + the authority profile + **the knowledge node to open** + the tools. Keywords nominate; governance finalizes.
- **Corpus-first retrieval**: open the local field node BEFORE web; web fills gaps + verifies. This is the latency + quality win (skip the slow search-fetch-verify loop when the node covers it; verify-once keeps trust-nothing cheap).
- **Primacy + propaganda-aware confidence**: add a provenance/primacy tier (contemporaneous primary > mass-printed secondary) above the domain-authority tier, and a confidence penalty on Solomon's own base knowledge — feeding the existing synthesis/confidence engine.

## 4. Bootstrap-to-every-install wiring (the concrete edits)

1. `run-electron-builder.mjs` — add the presence-gated `knowledge-nodes` extraResources entry.
2. `build-desktop-assets.mjs` / `package:prep` — call `solomon:build-knowledge-nodes` so seeds stage.
3. `main.mjs ensureRuntimeBootstrap()` — add the `solomon-bootstrap-knowledge-nodes.mjs` step in the launch sequence (alongside sovereign-services).
4. `contracts/solomon-engine-catalog.json` — declare the `knowledge.*` capability so `engine-installation` reports readiness honestly (no fake PASS).

## 5. Verification — PACKAGED, not dev

- Extend the declared-proof-matrix + `validate:clean-install` + `installed-parity`:
  - **Packaged knowledge proof**: after a clean install, the seed nodes register and a field query hits the LOCAL node corpus-first (no web) in the packaged app.
  - **Packaged evidence-render proof**: a real turn shows the live lead source in the center box in the packaged `.app` (the in-app replacement for the browser harness).
  - **Parity**: packaged behavior == dev behavior for evidence + knowledge.
- Honor the ROOT-wall + 8GB constraints: keep seeds small, grow on demand, and run supervised-launch proofs behind the existing gate.

## 6. Sequencing (so flagship gates never regress)

1. **Now:** finish #11 + multi-source voice (CODE), delete dev scaffolding, add the packaged evidence-render smoke. → the live surface is bound + proven in-app.
2. **Next:** unify the keyword classifier + corpus-first retrieval (CODE) — the router the nodes ride.
3. **Then:** knowledge-base ASSET+PROVISION lanes — build-knowledge-nodes + bootstrap-knowledge-nodes + extraResources + one proven field (start narrow).
4. **Then:** ingestion pipeline + on-demand growth + primacy/propaganda epistemics.
5. **Throughout:** every step ends with a PACKAGED proof, not a dev one.

## Hazards to respect (from prior scars)
- **extraResources override** — add entries in `run-electron-builder.mjs`, never rely on `package.json`.
- **ESM globals / native closures** — the packaged server bundle must shim `__dirname`/`__filename`; native deps (sharp, sqlite) need their closure staged.
- **Bundle size** — seeds ship, corpora grow; never bundle a multi-GB library.
- **No fake PASS** — a `knowledge.*` capability reports MANAGED_INSTALL_REQUIRED until its node truly provisions.
