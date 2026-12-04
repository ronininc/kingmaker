# DEBUG REPORT — Finish God's Eye (scrub + vault broker + Cesium/canvas evidence renderer + sovereign OSM cables)

Branch: `cloud/gods-eye-finish` (base: `feature/gods-eye-integration`)
Scope: additive + governed only. The 84MB upstream is **not** committed.

## What changed

| # | Deliverable | Files |
|---|-------------|-------|
| 1 | **Vendor + scrub** a minimal MIT-only God's Eye subset; commit only a governed manifest + tool schema; gitignore the bulky tree | `scripts/vendor-gods-eye.mjs`, `contracts/gods-eye-vendor-manifest.json`, `contracts/gods-eye-voice-tool-schema.json`, `.gitignore` |
| 2 | **Egress broker → vault**: a governed geospatial fetch seam reusing the SSRF-pinned `fetchPublicJson` lane; keyed sources refused to the existing credential vault (no new key store) | `server/src/runtime/gods-eye-geospatial-fetch.ts` |
| 3 | **Evidence-box globe**: a keyless canvas orthographic globe renderer inside the Evidence Square, registered in the renderer registry | `app/src/dashboard/evidence-renderers/GeospatialEvidenceRenderer.tsx`, `registry.tsx`, `types.ts`, `match-predicates.ts` |
| 4 | **Sovereign submarine-cable layer** from OSM (ODbL, commercial-clean), replacing the excluded NonCommercial TeleGeography source; pure parser + generator + small governed GeoJSON | `server/src/runtime/gods-eye-submarine-cables.ts`, `scripts/build-sovereign-cables.mjs`, `scripts/fixtures/overpass-submarine-cables.sample.json`, `app/src/dashboard/evidence-renderers/data/submarine-cables.osm.geojson.json` |
| 5 | **Unit tests** for the new pure logic (cable parse + fetch gate + match predicate) | `tests/gods-eye-geospatial/run.ts`, `package.json` |

Full diff: **15 files, +1264 / −1** (the −1 is the `EvidenceRendererKind` union gaining `'geospatial'`). Fully additive.

### The scrub (personal-program / commercial-output boundary — see `gods-eye-provider.ts`)
- **EXCLUDED** `src/data/local_data/telegeography_submarine_cables/` (CC BY-NC-SA 3.0 — NonCommercial).
- **EXCLUDED** `src/voice/gevRealtime.js` (OpenAI Realtime transport — an attached untrusted brain).
- **KEPT** `src/voice/gevActions.js` (the intent→verb tool schema; 28 verbs extracted into the committed decoupled schema).
- The vendor script **asserts** both exclusions held; re-verified this run (`OK: no OpenAI transport`, `OK: no NC cable folder`).

### Egress broker → vault (no new key store)
`fetchGovernedGeospatial()` routes **keyless, commercial-clean** sources (e.g. `osm-overpass`) through Solomon's one governed egress lane — `fetchPublicJson` — which resolves-then-**pins** the address (no DNS rebinding), **rejects** redirects to a new origin / private range, egress-scans the outbound URL, and honours Online Mode. **Keyed** sources (`google-3d-tiles`, `tomtom-flow`, `aisstream`) are **refused** with `REQUIRES_VAULT_CREDENTIAL`, pointing at the existing `server/src/storage/credentials-vault.ts` — the upstream `/api/*` key broker is folded into the vault lane, not rebuilt.

### Evidence-box-only doctrine + keyless terrain
The renderer is a pure 2-D canvas globe (no Cesium dependency added — none exists in the app, and the directive was to avoid heavy deps). It draws only **keyless, cacheable** data (the OSM/ODbL cable layer) so the frame is a **storable** proof — **not** Google 3D tiles, which are live-only and uncacheable. It renders entirely inside the Evidence Square and prints the layer's own ODbL attribution + provenance as the cite-line.

## What passed — with REAL output

```
server tsc (npm run build:server) .................... EXIT 0 (0 errors)
app tsc (tsc --noEmit -p app/tsconfig.json) ......... EXIT 0 (0 errors)
npm run test:gods-eye-provider ...................... GOD'S EYE PROVIDER: 31/31 passed
npm run test:gods-eye-geospatial (NEW) .............. GOD'S EYE GEOSPATIAL: 26/26 passed
npm run test:engine-installation .................... SOLOMON ENGINE INSTALLATION: 15/15 passed
SOLOMON_REALITY_GATE_STATIC_ONLY=1 reality-gate ..... REALITY GATE: PASS (2/2)
    ✅ desktop module closure — 17 modules reached, all allow-listed
    ✅ server compile closure — 699 reachable server modules all compiled to dist
```

The new `test:gods-eye-geospatial` proves, with no network touched (injected fetcher):
- the pure Overpass→GeoJSON parse (ways→LineString, relations→MultiLineString, landing nodes→Point; single-vertex ways, non-cable ways, untagged nodes, and out-of-range coords all dropped; empty/garbage → zero features, never a throw; ODbL + OSM attribution carried);
- the fetch gate (keyless allowed, keyed refused to the vault, unknown source refused);
- the renderer match predicate (geospatial intent/label/URL match; pricing + website-build queries do **not** hijack it).

**Idempotency re-checked this run:** re-running `vendor-gods-eye.mjs --offline` and `build-sovereign-cables.mjs` produced **no diff** on the committed manifest, schema, or GeoJSON.

**Real visual render (headless):** the committed cable GeoJSON was drawn through the renderer's exact orthographic projection via the pre-installed Chromium (`--headless --screenshot`, zero new deps). Output: an ocean globe with graticule, **3 glowing cyan Atlantic cable runs**, and **4 amber landing points** (Virginia Beach / Bilbao / Bude / Saint-Hilaire) — confirming the projection + real data draw correctly. (Capture is a build-time artifact; not committed, as `artifacts/proofs/` is gitignored.)

## What is host/UI-bound or environment-limited (NO FAKE PASS)

1. **Live OSM Overpass pull is egress-denied here.** This environment's org policy returns `403 CONNECT` for `overpass-api.de`, `overpass.kumi.systems`, and `openstreetmap.org` (confirmed via the proxy status endpoint; I did **not** route around the denial). The committed `submarine-cables.osm.geojson.json` was therefore produced from a **bounded, hand-curated Overpass-format fixture** of publicly-documented transatlantic cables, and its `metadata.provenance` says exactly that: `"BOUNDED_FIXTURE"`. Coordinates are approximate great-circle vertices between well-known landing stations. **Regenerate from live OSM** where egress is allowed with `node scripts/build-sovereign-cables.mjs --live` — the governed live path is wired and unit-covered (`FETCH-06`), it simply cannot reach the network from this container.
2. **Live in-app canvas globe render** (inside the running Evidence Square, auto-rotating, in the packaged app) is UI-bound — the headless capture above proves the projection + data, but the live React/Electron surface is not screenshotted in this static CI. The reality gate's live boot+exercise step is likewise `--static-only` here (no display).
3. **Runtime wiring of the geospatial fetch seam into the answer engine** is intentionally out of scope: the seam and the sovereign layer are additive, governed building blocks. The renderer already draws the committed layer (bundled import); calling the live fetch seam from a runtime turn is a follow-up, not part of this PR's additive scope.

## Governance notes
- Repo stays lean: bulky vendored tree gitignored; only ~10KB of committed governed artifacts + seam code.
- No lockfile churn committed (npm-install drift reverted each build).
- Truth boundary preserved: a rendered globe proves bytes were fetched/drawn from a declared source, not any real-world claim; the sovereign layer carries its ODbL/OSM attribution end-to-end.
