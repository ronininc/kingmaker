# Orb Console — Primary UI Integration

This change makes the **Solomon orb Decision Console** the primary operator surface, with the other engine workspaces still reachable via navigation. It consolidates the orb + engine-blend work onto one branch and wires the living orb to the active-engine signal.

Design reference (approved prototype): [`artifacts/digital-twin/solomon-console.html`](../artifacts/digital-twin/solomon-console.html).

## What this branch does

- **Primary surface.** The app now lands on the orb Decision Console (`tab = 'chat'` → `decision`) instead of the CRM/Home tab. Home, CodeGen, Fabrication, Titan, Sanctum, History and Settings remain reachable from the shell nav (engines reachable, not removed).
- **The living orb is `SolomonOrbCanvas`** — a 3D particle globe with the lightning mark that coalesces, beats and disperses on a mist loop; it is the Decision Console `surfaceBackdrop`.
- **Chat box stays in Home.** The manual `ChatConsole` lives on the Home surface. The Decision Console uses only the compact, voice-first `GlobalSolomonCommandComposer` command line.

## What is WIRED in this PR (existing seams)

- **Command → active engines → orb colour.** `GlobalSolomonCommandComposer` calls
  `setActiveEngines(deriveActiveEnginesFromCommand(command))` on every submitted command
  (voice or typed), and clears it on barge-in. This drives `activeEnginesStore`.
- **`SolomonOrbCanvas` now reads that store** (`useActiveEngines`) and recolours the whole
  globe to the active-engine blend via `orbBlend` (`orbBlendHex`, an **oklab** proportional
  fold): idle = Truth-Envelope cyan; one engine tints the orb; two+ engines blend
  proportionally. **CodeGen renders as a "dark-saber"** — its white share dims + cools the
  core bloom to a dark void while the white-silver wireframe/particles stay bright.
  Engine identities: Evidence = green, Fabrication = gold, Titan = purple, CodeGen = dark-saber.
- **Engine tags appear only when an engine is active** (the store starts empty), in tandem
  with the colour change.
- Decision Console **evidence panel** (`DecisionConsoleEvidencePanel`) renders over the orb.

## What is DEFERRED / not claimed (needs operator hardware QA)

Per Solomon doctrine, these are **not** marked done — they require the running backend and a
real operator at the mic, which this environment cannot reach (ROOT bootstrap wall):

- **Voice end-to-end.** Browser `SpeechRecognition` is blocked in the packaged Electron
  runtime; the local whisper path is not verified into this UI. Typed input is the proven path.
- **Live in-flight mission telemetry.** Engine weights currently come from the governed
  mission-runtime **preview** derived from the command (honest, deterministic), not from a
  live executing mission's telemetry. Binding to live execution is a follow-up.
- **Live evidence binding** into the Decision Console evidence panel from real decisions /
  screenshots — needs a running mission to verify.
- **Orb⇄evidence "swap" animation** from the prototype. In the governed flow, evidence
  renders live over the persistent orb; the manual show/dismiss swap was a prototype
  abstraction and is intentionally not part of the governed surface.

## Verification performed

- `tsc --noEmit` — **clean** (exit 0).
- `vite build` — **clean** (170 modules, bundles successfully).
- **Not** verified: live in-app UI behaviour (ROOT bootstrap wall). Requires operator QA on
  hardware — launch the app, sign in, open the Decision Console, issue a command per engine
  and confirm the orb recolours (incl. CodeGen dark-saber) and evidence renders.
