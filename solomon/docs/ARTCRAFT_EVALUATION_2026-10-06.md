# ArtCraft creative suite: evaluation and Solomon integration

**Date:** 2026-10-06 · **Requested by:** Robbie (build order: "evaluate + integrate ArtCraft open-source creative suite")

**Standing rules applied:**
- Open source is an ally. Bugs found are written up for upstream, with no "weakness" framing.
- $0 new spend. Local-first.
- Licensing was checked repo by repo before anything was wired.
- One real task was run end to end through Solomon before any wider rollout.

## Bottom line

All seven apps are real, dual-licensed **MIT OR Apache-2.0**, and drivable headlessly. Each one did its pipeline task inside a network-denied sandbox. Solomon now drives them through one governed adapter, and only when the operator names the app. **Nothing replaces a working tool:** the Clipper, Content Studio and Solomon's existing PDF reports are untouched.

| App | Upstream says | Serves | Real task (sandboxed) | Measured | Verdict for that task |
|---|---|---|---|---|---|
| **PhotoCraft** 0.2.0 | early alpha | Blog + IG visuals | Carousel image: 4:5 crop, 1080×1350, auto tone, headline | 0.6 s, 131 MB peak | **Usable now** |
| **VectorCraft** 0.3.1 | in development | Thumbnails / cards | 1280×720 thumbnail card, PNG + SVG | 0.2 s | **Usable now** |
| **LightCraft** 0.2.1 | in development | Media library | Ingest a photo folder into a library album, 1080 px previews | 0.2 s ingest, 0.7 s export | **Usable now** (JPEG/PNG; RAW not tested) |
| **PrintCraft** 0.2.1 | early alpha | PDF deliverables | Proposal PDF from text: title, author, header, page numbers | 0.03 s, 15 MB peak | **Usable with workarounds** |
| **DesignCraft** 0.2.1 | in development | One-pagers / proposals | Letter one-pager, PDF + PNG | 0.2 s | **Usable with workarounds** |
| **EffectCraft** 0.3.1 | in development | Reel motion graphics | 3 s 1080×1920 title card with fade-in | 5.1 s render, 339 MB peak | **Usable with workarounds** |
| **FilmCraft** 0.2.1 | in development | Clipper / Content Studio | 15 s 1080×1920 reel with Clipper captions burned in | ~50 s encode, 1.2 GB peak | **Usable with workarounds**; **watch list as a Clipper replacement** |

"Usable" means usable **for that scripted task**. It does not mean the app replaces Adobe. Each project rates its own readiness for real work well below 100%; see [Production-ready vs weeks out](#production-ready-vs-weeks-out).

![What each app produced, driven by Solomon's adapter](artcraft/contact-sheet.jpg)

*Contact sheet. Top row: PrintCraft proposal PDF, PhotoCraft carousel, VectorCraft thumbnail, DesignCraft one-pager. Bottom row: LightCraft previews, EffectCraft title card, FilmCraft reel with burned-in captions. Every image came out of `runArtcraftJob` in the no-network jail.*

---

## 1. What ArtCraft is (verified)

**Seven repositories under `github.com/storytold`.**
- First commits fall between 2026-09-30 and 2026-10-01.
- Between 263 and 679 commits each by 2026-10-06.
- The build order's description holds.

**Clean-room Rust apps with Adobe-familiar workflows.**
- Every repo states that no Adobe code or assets are used.
- Adobe did not open-source anything.

**Each app has the same four front doors over one command registry:**
- a native app;
- a headless CLI;
- a loopback, token-authenticated JSON control channel;
- an MCP server (stdio).

The apps also build to WebAssembly.

**Upstream labels:**
- PhotoCraft and PrintCraft call themselves early alpha and ship installers.
- The other five say "in development".

| App | Repo | Commit evaluated | Commits | Built in |
|---|---|---|---:|---:|
| PhotoCraft | storytold/photocraft | `909efc0` | 263 | 178 s |
| VectorCraft | storytold/vectorcraft | `aafd565` | 636 | 322 s |
| FilmCraft | storytold/filmcraft | `771b614` | 458 | 167 s |
| LightCraft | storytold/lightcraft | `265248c` | 503 | 236 s |
| EffectCraft | storytold/effectcraft | `2fadd14` | 679 | 521 s |
| PrintCraft | storytold/printcraft | `55c5817` | 272 | 379 s |
| DesignCraft | storytold/designcraft | `d582277` | 320 | 201 s |

**Build notes.**
- Release builds of each `-cli` ran on a 4-vCPU, 15 GB Linux host.
- PrintCraft used the upstream profile: codegen-units 1 with thin LTO.
- The other six were built with `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 CARGO_PROFILE_RELEASE_LTO=off` to save time. Same code, slightly slower binaries.
- Building is the heavy part. Running is not: every job except FilmCraft's encode peaks under 350 MB.
- This matches the build order: build on the larger hosts, not the 8 GB M3.

## 2. Licensing (checked per repo before integrating)

**Project licences.** Every repo carries `LICENSE-MIT`, `LICENSE-APACHE` and `NOTICE`, and declares `license = "MIT OR Apache-2.0"` in its workspace `Cargo.toml`.
- No crate overrides the licence. The only explicit fields are on fuzz and example crates, and they say the same thing.
- Solomon's own licence gate (`licenseMayAutoStage`, capability scout) classes it as permissive. The suite asserts this (ACA-01b).

**Dependencies.** I scanned all 3,882 resolved dependency entries across the seven lockfiles with `cargo metadata`.
- No GPL, AGPL or LGPL dependency anywhere.
- One MPL-2.0 family is file-level copyleft:
  - `symphonia` (audio decoding) in FilmCraft and EffectCraft;
  - `colored` in PhotoCraft and DesignCraft.
- Running the binaries unmodified carries no obligation. MPL only bites if we modify and redistribute those specific files.

**Trademarks.**
- The ArtCraft name, wordmarks and logos are **not** open source (`NOTICE`, `docs/brand/LICENSE-brand.txt`).
- Ronin's shipped work must not use their marks. The adapter only names the apps in speech and docs.

**Bundled third-party material.** Fonts (OFL), Lucide icons (ISC), PDFium standard fonts (BSD-3) and Adobe CMaps (BSD-3) are listed per file in each `ATTRIBUTION.md`. All are permissive.

**Codec patents** are separate from copyright.
- FilmCraft and EffectCraft ship their own H.264, HEVC and AAC encoders.
- Using them to make our own content is the ordinary case.
- Redistributing the binaries inside a Ronin product would need a look first.

**Verdict:** cleared for internal use and for driving as installed programs, which is how Solomon uses them. Nothing is vendored into TSS.

## 3. Local-first: verified, and now enforced

**Network paths, read from source:**

| App | Network code | Reached by Solomon? |
|---|---|---|
| FilmCraft | Whisper model download (ureq, HTTPS) | No. Only in builds with the optional `whisper` feature, only on request. The default CLI has no HTTP client. |
| EffectCraft | Segmentation model download (MobileSAM, MediaPipe) via `curl` | No. Only when a user asks for that model. |
| PrintCraft | Desktop app's Help ▸ Check for updates (GitHub API) | No. Desktop UI only, click-triggered. |
| All | Control channel / MCP bridge | Loopback only, token-authenticated. Solomon uses neither. |

**The kernel enforces it.** Every CLI call Solomon makes runs inside the host's OS sandbox, reusing Solomon's one command sandbox, `os-command-sandbox.ts`:
- bubblewrap with `--unshare-net` on Linux;
- sandbox-exec `(deny network*)` on macOS.

The sandbox profile:
- writes are allowed only into the job folder;
- the operator's home, temp folders, data root and secrets are hidden, except the binary, the declared inputs and the job folder;
- the child environment is PATH plus locale, with HOME and TMPDIR set to the job folder.

**Proof:**
- ACA-L1: a contained `curl https://example.com` fails with "Could not resolve host".
- ACA-L2: every live job reports `networkKernelBlocked: true`.
- With no usable OS sandbox, the adapter refuses to run. `SOLOMON_ARTCRAFT_OS_SANDBOX=off` is the operator's explicit override, and the receipt then says the network was not blocked.

## 4. Engine mapping

| App | Ronin engine | What Solomon drives today | Where that engine lives |
|---|---|---|---|
| FilmCraft | Ronin Clipper / Content Studio | `reel-cut`: vertical 1080×1920 cut, captions from the Clipper's own whisper transcript or an .srt/.vtt | CRM `tools/clipper/runner.mjs`, `worker/content-studio.ts` |
| PhotoCraft | Blog + IG visuals | `carousel-image`: 4:5 crop, 1080×1350, auto tone, optional headline | CRM Content Studio / blog |
| PrintCraft | PDF deliverables (thesis, proposals) | `pdf-from-text` (title, author, header, page numbers); `pdf-info` (read) | TSS PDF reports (PDFKit) stay the designed path |
| EffectCraft | Reel motion graphics | `title-card`: 1080×1920 H.264 headline card with fade-in | Clipper reels |
| LightCraft | Media library | `library-ingest`: copy a folder into Solomon's library as an album, export 1080 px previews | `<data root>/artcraft/library` |
| VectorCraft | Thumbnails / cards | `thumbnail-card`: 1280×720 PNG + SVG | Content Studio, blog |
| DesignCraft | One-pagers / proposals | `one-pager`: Letter headline band + body, PDF + PNG, fails if text runs off the page | — |

## 5. Solomon control wiring (the adapter pattern)

**Code:** `server/src/runtime/artcraft/`

| File | Role |
|---|---|
| `artcraft-apps.ts` | The registry (repo, licence, pinned commit, engine, verdict, network paths) and a filesystem-only resolver: `SOLOMON_<APP>_CLI` → `SOLOMON_ARTCRAFT_BIN_DIR` → `<data root>/artcraft/bin` → PATH |
| `artcraft-runner.ts` | One contained, argv-only CLI call. No shell; OS sandbox required. |
| `artcraft-jobs.ts` | Each pipeline task as pure step plans. Later steps read earlier JSON (FilmCraft item ids, PhotoCraft image size). |
| `artcraft-engine.ts` | The governed run: confirmation, input admission, audit, steps, heavy slot, verification, receipt. |
| `artcraft-intent.ts` | Words → job. Opt-in by app name only. |
| `artcraft-turn.ts` | Read-back with a binding; the go-ahead acts on the binding. |

**Wired into:**
- the router (`governed-voice-workflow.ts`): a named-app request goes to the create lane, after tool discovery;
- `route-dispatch.ts`: `planArtcraft`, with the result shown on the Machine evidence board under the existing Titan render lane;
- `adapter-capability-registry.ts`: `media.artcraft_crafting_apps`;
- read-only `GET /api/artcraft/doctor` and `/contract`.

**Governance, in order:**
1. **Opt-in by name.** "FilmCraft, cut this clip…" is ArtCraft's. "Cut this clip…" is not, and "find tools like FilmCraft" stays research.
2. **Writes are read back and run only on "go ahead".**
   - The go-ahead re-plans with the binding the operator heard: the job plus a digest of every input.
   - If a file changed in between, nothing runs (ACA-09c).
   - Reads (PDF info, media probe, "ArtCraft status") answer on the asking turn.
3. **Inputs must be inside Solomon's data root**: the inbox `<data root>/artcraft/inbox`. Anything else is refused.
4. **Optional binary pin.** With `SOLOMON_<APP>_CLI_SHA256` set (for example `SOLOMON_FILMCRAFT_CLI_SHA256`):
   - The resolver and "ArtCraft status" report a binary whose bytes do not match as `PIN_MISMATCH`.
   - The engine hashes the binary again right before the run and refuses a mismatch. Nothing is spawned, and `ARTCRAFT_BINARY_PIN_MISMATCH` is audited.
   - A value that is not a sha256 counts as a mismatch.
   - Without a pin the binary is only hashed for the receipt.
5. **Audit first.**
   - `ARTCRAFT_JOB_STARTED` goes on the hash-chained audit before anything runs. It records the app, pinned commit, binary sha256 and input digests.
   - No audit means no run.
   - Then `ARTCRAFT_JOB_PRODUCED` or `ARTCRAFT_JOB_FAILED`.
6. **Contained steps** (section 3).
   - FilmCraft's encode goes through the heavy-slot door as a `render`, with a measured 1.2 GB estimate, preemptible by a live voice turn.
   - EffectCraft's render is budgeted at 500 MB.
7. **Verified from bytes.**
   - Magic bytes, PNG and MP4 pixel size, sha256.
   - The app's own read of what it wrote: PDF title and pages, PhotoCraft image size, FilmCraft probe of size and duration, DesignCraft overset check, LightCraft catalogue count.
   - A mismatch is FAILED, never PRODUCED.
8. **Signed receipt.**
   - `receipt.json` lands beside the outputs: commit, binary sha256 and whether it was pinned, inputs, steps, containment, and output digests.
   - Everything except its two signature fields is signed, as canonical JSON, with Solomon's governance key `audit_signing/runtime`.
   - `verifyArtcraftReceipt(path)` checks the signature, then each output's digest against the bytes on disk now. A changed output, an edited receipt or a missing file fails, with the reason.
   - If the key hierarchy cannot sign, the verified output is still delivered. The receipt says it is unsigned and why, and `ARTCRAFT_JOB_PRODUCED` records `receiptSigned: false`.
9. **Honest speech.** Apps with a non-"usable now" verdict say their caution before the go-ahead, for example: "The Clipper stays the default for reels."

**MCP.** Each app's `mcp` server could be registered in Solomon's MCP hub. The route is `POST /api/mcp/servers` (stdio), with the binaries in `SOLOMON_MCP_SERVER_DIRS`, followed by operator tool review. It was **not** wired: the hub does not sandbox stdio children, so a hub-launched ArtCraft server would not be network-jailed. The CLI path above is the governed default. Giving the hub the same OS sandbox is the follow-up that would open the MCP door.

**Install on the Macs.**
1. On the larger host, run `cargo build --release -p <app>-cli` in each clone.
2. Copy the binaries into `<data root>/artcraft/bin`, or point `SOLOMON_ARTCRAFT_BIN_DIR` at them.
3. Optional: pin each binary with `shasum -a 256 <data root>/artcraft/bin/<app>-cli` → `SOLOMON_<APP>_CLI_SHA256`. Re-pin after every rebuild.
4. Ask Solomon "ArtCraft status" to confirm. Pinned apps say so; a pin mismatch is named as refused.

These are macOS builds: the Linux binaries from this evaluation do not run on the Macs.

## 6. The demo: one real pipeline task, end to end through Solomon

**Command:** `SOLOMON_ARTCRAFT_BIN_DIR=<built CLIs> npm run demo:artcraft`

**Inputs.**
- The captions are the Ronin Clipper's own whisper.cpp transcript fixture (`ronininc-crm/tools/clipper/fixtures/talk.transcript.json`).
- The footage is a generated 60 s stand-in, because the real episodes are on the Mac.

**Transcript (2026-10-06):**

```
operator: FilmCraft, cut this clip to 15 seconds starting at 8.8 seconds with captions

solomon [create lane, nothing run yet]: I will cut 15 s from ep12.mp4 starting at 8.8 s into a 1080×1920 reel
in FilmCraft, captions from ep12.transcript.json burned in. It runs on this computer in a sandbox with no network.
FilmCraft's encoder is slow: a 15-second reel took about 50 seconds and 1.2 GB of memory in testing, so it waits
for the heavy slot and runs in the background. The Clipper stays the default for reels. Say go ahead to make it.

operator: go ahead

solomon [38 s]: FilmCraft cut a 15-second vertical reel, ep12-reel-15s.mp4, captions burned in. I probed it at
1080 by 1920.

audit chain:
  ARTCRAFT_JOB_STARTED   job af202d8f  hash 06acc89c734f517b…
  ARTCRAFT_JOB_PRODUCED  job af202d8f  hash 8e9143f3c3cde1bc…

receipt check: OK, signature valid (sol_gkey_muxbgq4y_0b8cde1a14d08c8e); 1 output matches the bytes on disk
```

**The receipt records:**
- the pinned commit `771b614…`;
- the binary sha256 `d51fad5c…`;
- five contained steps: sequence, import, edit, export (37.4 s), verify;
- `osSandbox: linux-bwrap`, `network: kernel-blocked`;
- the reel's sha256 (`b7d6b786…`);
- the governance signature over all of it, which `verifyArtcraftReceipt` checked against the reel on disk.

The caption timing matches the transcript: "WHY DO MOST RESTAURANTS" at 0.5 s, "IT IS NOT THE FOOD." at 3 s.

**Second end-to-end path.** The suite also runs the same path for PrintCraft, with the binary pinned by its sha256. It goes from the words through the go-ahead to a verified PDF with a signed receipt on the audit chain (ACA-L3a–c).

## 7. Production-ready vs weeks out

The upstream numbers below are the projects' own honest assessments (2026-10-05), not ours.

| App | Upstream "ready for real work" | What that means for Ronin |
|---|---|---|
| VectorCraft | ~69–75% of features; 40–55% at power-user parity; feature parity estimated at ~55–95 h with 4–6 agents | Scripted cards and thumbnails: now. Replacing Illustrator for design work: weeks out. |
| LightCraft | ~60–70% "could switch from Lightroom"; RAW coverage ~50% (no CR3) | JPEG/PNG library work: now. Canon CR3 shooters: watch list. |
| FilmCraft | ~50–60% ready for real work | Scripted cuts work, but the software encoder is about 9× slower than ffmpeg. Watch list for the Clipper. |
| PhotoCraft | "not yet a Photoshop replacement for daily professional work"; 3 of 25 performance budgets met | Scripted edits: now. Interactive retouching: weeks out. |
| PrintCraft | ~30–35% of effort; robustness "early beta" (fuzzing still finds crashes) | Assembling PDFs: now. Editing other people's PDFs: weeks out. |
| EffectCraft | ~30–50% "real use"; cannot open .aep | Scripted title cards: now. Motion-graphics work: watch list. |
| DesignCraft | Large feature list; no single readiness number | The one-pager template: now. Free-form layout: weeks out. |

## 8. Upstream (ally doctrine)

These were found while driving the apps. They are written as bug reports, ready to file. **They were not filed:** filing posts publicly under Ronin's GitHub account, so it is Robbie's call.

1. **DesignCraft: an unknown swatch name in a style silently removes the text from PDF export.**
   - `style.paragraph.create {"chars":{"fill":"Paper"}}` is accepted, because the real name is `[Paper]`.
   - The styled text then exports as nothing: the PDF is 1,988 bytes and `pdftotext` finds no text in it.
   - Expected: an error naming the unknown swatch.
2. **EffectCraft: After Effects-style `\r` line breaks in `addText` render as a space.**
   - AE scripts use `\r` for paragraph breaks. EffectCraft only honours `\n`, so existing AE scripts lose their line breaks.
   - Expected: treat `\r` as a paragraph break, as the AE object model does.
3. **PrintCraft (enhancement): `doc_create {from: "text"}` draws characters outside WinAnsi as "?"** (→, ✓, CJK).
   - Embedding a Unicode font for text import would remove the need to fold text first.
   - Upstream already lists text-editing and font work as open.

## 9. What this evaluation did not do

- **No RAW files** were available, so LightCraft's RAW development is untested.
- **The FilmCraft footage is a stand-in.** The captions are the Clipper's real transcript fixture, but the video was generated.
- **Whisper transcription inside FilmCraft was not used.** It is an optional feature with a model download. Solomon uses the Clipper's transcripts instead.
- **macOS builds were not made.** This host is Linux. The adapter supports sandbox-exec, but it was exercised here only through its unit-tested argv.
- **The MCP hub was not wired** (section 5).

## Proof

| Claim | Command | Result |
|---|---|---|
| Adapter, governance, intent, containment, pin, signed receipts | `npm run test:artcraft-adapter` | 56/56 hermetic |
| All seven apps live in the jail, every receipt signature-verified, plus the pinned end-to-end voice path | `SOLOMON_ARTCRAFT_BIN_DIR=… SOLOMON_ARTCRAFT_LIVE_HEAVY=1 npm run test:artcraft-adapter` | 67/67 |
| The FilmCraft demo above | `SOLOMON_ARTCRAFT_BIN_DIR=… npm run demo:artcraft` | exit 0 |
| The operator's UI is untouched | `tests/machine-board-lock` | 6/6 |
| Neighbouring lanes still route as before | create-route, media-route-wiring, build-first-routing, compound-command (58), model-first-routing (16/16), opentoonz-engine (27/27), adapter-capability-registry (5/5), crm-engines, guarded-mutation (23/23), existing-project-edit, google-doc-create, logo-spec-design, codegen-route-not-world | all exit 0 |
| Types | `server/node_modules/.bin/tsc --noEmit -p server` | clean |
