# Solomon System Foundation Audit

**Updated:** 2026-07-20 (America/Phoenix)  
**Branch:** `claude/overnight-engines`  
**Worktree:** `/Users/robbiebrown/Projects/TSS/.claude/worktrees/orb-console-primary-ui`

## Current verdict

The missing **source/tool foundation is now installed, staged, and linked**. The remaining work in this foundation pass is installed-product and operator acceptance testing, plus three items that macOS/Apple will not allow Solomon to self-grant: protected privacy permissions, full Xcode installation, and release signing/notarization credentials.

This does **not** claim the full product is proven. “Present,” “wired,” and “packaged” are deliberately distinct from “proven.” No live app, voice, device, or workflow acceptance testing was performed after the operator requested that incomplete-system testing stop.

Machine-readable records:

- host/bootstrap inventory: `artifacts/foundation/bootstrap-manifest.json`;
- package capability inventory: `desktop/build/foundation-capabilities.json`;
- reproducible installer: `npm run solomon:bootstrap-foundation`;
- inventory-only refresh: `npm run solomon:foundation-inventory`.

## Status vocabulary

- **Present:** source, executable, model, or managed runtime exists.
- **Wired:** an active Solomon route or execution adapter calls it.
- **Packaged:** required internal files relocate with the desktop app, or the capability is truthfully declared as a managed external runtime.
- **Proven:** the installed app completed a representative workflow and emitted inspectable evidence.

Only an installed-product proof can upgrade a capability to proven.

## Host foundation inventory

| Tool | Current state | Solomon use / boundary |
|---|---|---|
| Node 26.4.0 / npm 12 | Present | App, server, desktop, and packaging builds |
| Python 3.12.13 / uv 0.11.29 | Installed | Dedicated DimOS runtime; isolated from Python 3.14 voice/build environments |
| CMake 4.3.4 / Rust 1.96.1 / Ninja 1.13.2 / Go 1.26.5 | Installed | Reproducible native/tool builds |
| Godot 4.7 stable | Installed | External executable; renderer project and contracts are packaged |
| Blender 5.2.0 LTS | Installed | External bounded mesh/render tool |
| FreeCAD 1.1.1 | Installed | External engineering/CAD tool |
| OpenSCAD 2021.01 | Installed | External deterministic CAD generator; real enclosure adapter wired |
| Playwright Chromium headless shell 1228 | Installed | Pinned packaged isolated browser; Gatekeeper-incompatible full Chromium apps are excluded |
| Playwright 1.61.1 / Chromium BiDi 0.6.0 | Installed | Structured public-page observation and evidence screenshots |
| Android platform-tools 37.0.1 | Installed | `adb` available; no Android action is silently authorized |
| Docker Desktop/CLI 29.6.1 | Installed | Optional development runtime; product does not depend on its daemon |
| Podman 6.0.1 | Installed and VM initialized | 4 CPU / 8 GiB / 50 GiB rootless VM; optional development runtime |
| FFmpeg 8.1.2 / Tesseract 5.5.2 / SoX | Installed | Media/OCR/audio utility foundations |
| Ollama 0.31.1 + local models | Installed external runtime | Local reasoner; package records an external health requirement |
| Rosetta 2 | Installed | Compatibility foundation for adopted binaries that require it |
| Xcode Command Line Tools | Installed | Partial native toolchain |
| Full Xcode | **Manual blocker** | App Store/admin install was attempted; Apple requires an interactive password/approval |

Homebrew remains a bootstrap mechanism, not a hidden runtime dependency.

## Capability closure matrix

| Capability | Present | Wired | Packaged | Proof remaining |
|---|---:|---:|---:|---|
| sherpa-onnx clap/wake/KWS | yes | yes | yes | Installed wake/session acceptance and latency |
| Silero VAD | yes | yes | yes | Speech endpoint/clipping acceptance |
| whisper.cpp STT | yes | yes | yes | Installed P50/P95 transcript latency |
| macOS `say` + Kokoro fallback | yes | yes | yes/system | First-audio and barge-in acceptance |
| CAM++ speaker personalization | yes | yes | yes | Installed enrollment/match/rejection proof |
| NeMo semantic guardrails + deterministic rails | yes | yes | yes | Installed adversarial/workflow proof |
| Ollama local reasoning | yes | yes | external | Startup, model warm, fallback, P50/P95 |
| Godot digital-twin renderer | yes | yes | project yes; executable external | Installed render/artifact round trip |
| Solomon compact spatial loop | yes | yes | yes | Installed focus/delta/render workflow |
| dimensionalOS / DimOS | yes | yes | managed external | Runtime/MCP and simulated observation proof |
| OpenSCAD / FreeCAD / Blender | yes | yes | managed external | Bounded CAD/render and format validation proof |
| Playwright browser runtime | yes | yes | yes | Installed public-page observation proof |
| Native macOS control | yes | yes | yes/system | Operator-granted Accessibility, Screen Recording, Automation |
| Settings/foundation inventory | yes | yes | yes | Installed UI interaction proof |

## DimOS installation and integration

DimOS is cloned at the canonical ignored upstream cache and pinned to:

- repository: `dimensionalOS/dimos`;
- commit: `29f35555284bfb0b45567fce6680efd249bb0e19`;
- package: `dimos==0.0.14b1`;
- license: Apache-2.0;
- runtime: `~/Library/Application Support/solomon-desktop/runtimes/dimos-venv`;
- interpreter: Python 3.12.13;
- installed distributions: 356.

The managed runtime includes the upstream `all`, `mapping`, `scene`, `dds`, and `unitree-dds` profiles: Open3D, perception models, Chroma spatial memory, CPU inference, MuJoCo, Rerun, USD/scene processing, GTSAM mapping, WebRTC, drone, manipulation/arm, Unitree WebRTC, CycloneDDS, and Unitree DDS libraries.

Solomon links DimOS through two deliberately separate boundaries:

1. `server/src/runtime/dimos-runtime.ts` exposes bounded runtime, blueprint, and MCP inventory.
2. `server/src/spatial/dimos-scene-adapter.ts` converts observation frames into Solomon's compact `SceneGraph`, retaining sensor/frame/time/confidence provenance.

`POST /api/spatial/dimos/observation` imports observations only. It cannot invoke hardware. Physical skills remain unavailable until they enter Solomon's proposal → explicit confirmation → governed executor → receipt path.

## Digital twin and Evidence Dashboard

The prior missing spatial/render connection is now implemented:

- compact spatial state converts to the validated Godot contract through `spatial-godot-adapter.ts`;
- `POST /api/spatial/environment/:id/render` requires an explicit render request and starts a bounded headless capture;
- only verified artifacts are served by `/api/godot/artifacts/:runId/:filename`;
- the Godot renderer constructs a real 3D viewport from spatial objects and labels it as a derived visualization;
- the universal display store accepts verified render artifacts;
- “show the render” or the explicit render control requests the active workspace renderer and replaces the orb with the returned artifact;
- a missing active renderer or failed artifact is shown truthfully, never replaced by a fake preview.

The renderer project and contracts are copied into `solomon-runtime` during desktop build. The Evidence Dashboard remains on demand and can also display sources, settings/permissions, CodeGen, progress, and workflow state.

## Browser foundation

Playwright 1.61.1 and its matching Chromium headless-shell revision are installed. Chromium BiDi 0.6.0 is explicitly pinned because the Playwright core bundle references its CommonJS mapper paths. The packaged desktop includes only the isolated headless shell and FFmpeg, while the server bundle carries the required Playwright code. The Homebrew Chromium cask was removed because Homebrew marks it as failing macOS Gatekeeper; the full Chrome for Testing `.app` is also excluded from package staging.

The first browser adapter is intentionally read-only:

- public HTTP(S) targets only;
- DNS re-resolution and private/link-local/loopback blocking;
- isolated context, downloads disabled, service workers blocked;
- title, bounded body text, links, and verified screenshot capture;
- no persistent signed-in profile;
- no silent page writes.

Authenticated browser writes require a later governed connector-specific action path, not a relaxation of this observer.

## Fabrication foundation

OpenSCAD, FreeCAD, and Blender are installed and detected by `fabrication-toolchain.ts`. Solomon can generate a real dimension-bounded OpenSCAD enclosure source, STL, optional preview image, hashes, and a non-manufacturing disclosure. The existing fabrication capability registry now reports the local CAD/render engines as active when their executables resolve.

This closes the missing-tool foundation; it does not claim that an STL is safe to manufacture. Toolpaths, machine control, material behavior, tolerances, and engineering approval remain separate governed stages.

## Voice foundation

The staged package now includes the previously missing speaker runtime and model in addition to wake, VAD, STT, TTS, and guardrails. Canonical asset resolution works from the primary checkout and nested worktrees. The selected macOS hot path is:

`single clap → passive session context → “Hey Solomon” + direct task or contextual task → sherpa/Silero/whisper.cpp → governed task → immediate acknowledgement → native say → double clap closes session`

Kokoro remains a packaged fallback, not the latency-critical macOS narrator. Absolute zero latency is impossible; release acceptance must use measured installed-app budgets and percentiles.

## Packaging and reproducibility

The packaging pipeline now:

1. builds app/server/desktop source;
2. resolves ignored dev assets canonically across worktrees;
3. rebuilds voice and guardrails staging;
4. stages the exact Playwright browser revision;
5. copies the Godot project and contracts into the runtime;
6. generates a machine-readable capability manifest and checksum;
7. packages each internal runtime through Electron Builder.

App and server production builds completed successfully after the integrations. The desktop runtime bundle and unsigned macOS package also completed successfully:

- unpacked `Solomon.app`: approximately 1.3 GiB;
- unsigned/not-notarized DMG: approximately 943 MiB;
- unsigned/not-notarized ZIP: approximately 935 MiB;
- packaged resources inspected: voice speaker executable/model, guardrails, Godot project, capability manifest, and the Playwright headless shell are present.

These are compile/package results and static package inspection, not live acceptance tests. `desktop/dist/MAC_BUILD_DISCLOSURE.txt` records the signing truth state beside the artifacts.

## Intentionally external or excluded

- DimOS is 4.5 GiB with all hardware profiles and remains a managed external runtime rather than inflating the desktop app.
- Godot, Blender, FreeCAD, OpenSCAD, Ollama, and OS utilities remain declared host runtimes.
- Pipecat, faster-whisper, and WhisperLive are not required by the selected desktop voice hot path; their repository references are research/fallback inputs, not missing release blockers.
- XState remains rejected as redundant with Solomon's governed state machinery.
- direct llama.cpp reasoning remains rejected because Ollama is the selected local model host.
- OpenJarvis remains excluded because the reviewed license was not commercially compatible.

## Work that cannot be completed without operator/release-owner action

1. Install full Xcode interactively and select it with `xcode-select`.
2. In macOS System Settings, grant the installed Solomon app Microphone, Accessibility, Screen Recording, and first-use Automation permissions. Selecting “Activate Permission Settings” is consent to request/open those grants; it cannot bypass macOS.
3. Supply Developer ID/signing/notarization credentials for a release build.
4. Configure any connector OAuth credentials and approve connector-specific scopes that the release actually supports.
5. Connect real robots/sensors only under a hardware-specific safety profile; installed SDKs alone are not authorization.

## Deferred installed-product acceptance pass

When the operator is ready to test, the next pass should cover the whole product rather than another isolated mock:

- launch/relaunch and Settings controls from all shell states;
- single-clap session start, passive context, direct and contextual “Hey Solomon” tasks, double-clap close;
- no speech clipping, fast interruption, deterministic clock response, and P50/P95 latency telemetry;
- on-demand sources/settings/code/progress/render views;
- one DimOS simulated observation → compact scene → spoken delta → verified Godot artifact;
- one bounded CAD request → real artifact → preview → hashes/disclosure;
- one governed browser observation and one separately confirmed connector write;
- permission denial/recovery, clean account, relocation, signing, notarization, and leakage/security gates.

Until those are run from the installed app, the Settings capability board correctly reports **ready for proof**, not proven.
