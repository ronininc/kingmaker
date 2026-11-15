# Native creation UI candidate

Base: ronininc/kingmaker b44cea4132ba4a569b724969152134bf80cee470, app/Kingmaker.swift blob 056c3afab1244b5f9a531a0637cd7c962b7dfede.

Apply kingmaker-native-creation-ui.patch to the matching release checkout. No installed app was changed. Binary is an isolated compiler output, not a runnable packaged replacement.

- Consumes @@ghost nativeCreation result.presentation with schema kingmaker.creation-presentation/1 and result.runs workDir roots.
- Clickable sequential workflow text chart shows actual status, explicitly not visual-quality certification. No approval or execution from chart.
- Artifact click verifies local URL, canonical run containment, regular-file status, declared size (maximum 256 MiB), streamed SHA-256. Remote/missing/modified/escaping files fail closed. Hashing runs off the main thread.
- MP4 uses an AVPlayerView popover anchored in chat; user must press Play. Dismissal pauses playback. Images append to chat. Other files (including .blend) are revealed in Finder, never automatically executed/opened.
- Chat reset expires links and closes playback. Repeated clicks invalidate older pending previews. Capabilities are bounded. Presentation links are session-only, not persisted across chat restore.

Validation: full Swift executable compilation succeeds; one existing upstream weak-capture warning. Ten helper checks pass: valid, remote, malformed hash, size mismatch, size budget, directory, outside root, escaping symlink, modified file, missing file.

Not verified: packaged app/end-to-end engine event routing, visual/accessibility QA, real video playback, actual photorealistic render. No renderer or model downloads were triggered. There is no claim that the UI produced a video.

Build: swiftc -o Kingmaker-UI-candidate app/Kingmaker.swift -framework AppKit -framework ApplicationServices -framework QuartzCore -framework ServiceManagement
Test: swiftc CreationArtifact.swift ArtifactValidationTests.swift -o artifact-validation-tests && ./artifact-validation-tests
