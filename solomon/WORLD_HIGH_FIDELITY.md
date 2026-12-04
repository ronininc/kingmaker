# World Model — High-Fidelity Workstream

Isolated worktree (`feat/world-highfidelity`, based at the merged world-model work on `main`) for the
four big-ticket items. These are multi-session and several are hardware/key-gated; this charter states
the honest approach + blocker for each, so work here never overclaims.

Prime directive (unchanged): **construction-first, no fabrication, prove-before-speak.** Every asset
carries honest provenance; a placeholder is never presented as a real mesh; a blocked capability is
named, not faked.

---

## 1. Full high-quality asset preloading — the library's real payload  ·  STARTABLE NOW

**Goal.** Upgrade the `render_asset` seed placeholders (procedural-kind + dims) to real glTF meshes so
the "as-we-go" layering pulls high-quality parts instead of generating them — lower compute, higher
quality, consistent.

**Two supply paths (both keyless / commercial-clean):**
- **Author** base meshes with Blender (installed, 8 GB): a script builds each part (building shells with
  podium/body/crown, gable house, vehicles, trees, street furniture, a generic humanoid), exports `.glb`,
  and registers it as provenance `authored` — an INSERT OR REPLACE upgrade of the seed id (the store's
  re-seed uses INSERT OR IGNORE, so authored meshes stick).
- **Acquire** CC0/commercial-clean OSS asset packs (e.g. Kenney, Quaternius) via the
  OSS-acquisition/quarantine lifecycle → register as provenance `acquired` with the license recorded.

**First step (this worktree):** a Blender asset-authoring script + a TS lane that runs it and registers
the produced `.glb`s as authored upgrades — proving the authoring pipeline end-to-end on one real mesh,
then widening to the full base set. Assets live in Solomon's asset store; meshes on disk under the data dir.

**Not fabrication:** an asset with no real mesh keeps `format:'procedural'`; only a produced+verified
`.glb` is marked `authored`/`acquired`.

## 2. DIMOS camera SLAM — room-scale perception  ·  HARDWARE/PERMISSION-GATED (multi-session)

**Done already (on main):** the governed acquisition target (`dimensionalOS/dimos`), and the honest
observe-and-propose adapter (`dimos-runtime.ts`, CONFIG_HOLD until a managed venv, never actuates).

**Approach.** (a) provision the managed Python/MuJoCo venv (a bounded installer); (b) run the governed
acquire→quarantine→threat-scan→STAGED of the repo; (c) camera perception (VLM + SLAM) — **needs the
packaged app + a user TCC camera grant**, which a CLI cannot obtain, so this is the multi-session,
device-bound part. **Startable slice without a camera:** the spatio-temporal spatial-memory + object-
permanence layer as a data structure (the room-scale analog of the tile cache) — remember objects +
positions over time from injected/synthetic observations, no sensor required.

**Blocker:** live camera SLAM = camera/TCC + the packaged app.

## 3. Photoreal GPU tier — Nanite/Lumen/RT  ·  HARDWARE-GATED

**Approach.** The construction lane already produces the real geometry (`geo_city .glb`). On a GPU box
(Mac Studio 128–256 GB / an NVIDIA box), feed that SAME `.glb` into a real-time RT renderer — Unreal 5
(Nanite/Lumen) for games, Blender Cycles / UE Movie Render Queue path-trace for film stills, Godot-4
PBR/SDFGI as the OSS GPU tier — swapping the renderer by hardware (already the doctrine). Materials
(shipped on main) are the 8 GB precursor.

**Blocker:** this 8 GB Mac cannot run Nanite/Lumen/RT. Design + document the renderer-tier swap here;
run it on the GPU box. **Not runnable on this machine — will not be faked as such.**

## 4. Google Photorealistic 3D Tiles  ·  KEY-GATED (ingestion buildable now)

**Done already (on main):** the keyless gate correctly refuses `google-3d-tiles` →
`REQUIRES_VAULT_CREDENTIAL` (routes to the credential vault, no new key store).

**Approach.** (a) **Buildable without the key:** a Cesium-3D-Tiles ingestion — `tileset.json` traversal +
a `b3dm`→glTF parser → the construction/render lane (the tiles are glTF-based, so they join the existing
`.glb` pipeline). (b) **Key-gated:** the operator's Google Maps key in the credential vault supplies the
actual tile fetch (live-only, no cache per Google ToS).

**Blocker:** live tiles need the operator's Google key. The b3dm ingestion parser is key-independent and
can start here.

---

## Sequencing
1. **Asset authoring pipeline** (#1) — most value, fully startable. ← starting here.
2. **DIMOS spatial-memory** (#2 slice) — camera-independent, startable.
3. **b3dm ingestion parser** (#4 slice) — key-independent, startable.
4. GPU renderer-tier design (#3) + camera SLAM (#2) + live Google tiles (#4) — hardware/key/multi-session.
