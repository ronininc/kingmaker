# Production quality gap audit

2026-11-15. User rejected the primitive scene quality. Stop primitive showcase generation. The proof demonstrated only camera-artifact consumption and authored geometry composition. It did not demonstrate autonomous high-quality scene synthesis.

## Measured candidate limits

`lib/film-production.mjs` declares procedural-proof only and rejects other targets. Its validated schema admits only cube/sphere/cylinder/plane/text, at most64objects per shot, transform animation and optional preexisting audio. It cannot address an imported mesh, texture set, skeletal rig or production scene.

`assets/film/scene-builder.py` fixes Cycles CPU, one thread, eight samples, low-segment primitives, uniform roughness/metallic factors, two fixed area lights, linear transform keyframes. AgX is already selected, but that alone does not add physically convincing geometry/materials. Camera schema lacks depth-of-field, exposure and motion-blur controls. Raising resolution/samples addresses sampling/detail presentation, not absent modeling or art direction.

`assets/scene/render-building-proof.py` is a separate fixed authored composition harness. It is not a general learned scene generator. Its Western/cyber asset was hand-authored by the assistant. Learned camera method supplied the calibration/poses only.

Scoped inventory of this worktree and integration candidate found only the previous tiny desk scene.blend, not a production mesh/PBR/HDRI library. Other user directories were not searched in this audit; this is not proof that no suitable assets exist on the Mac.

## Required pipeline changes before another quality claim

1. Resolve an owner-approved production-quality asset/material set OR author detailed original geometry. Record per-file rights, scale, normals, UVs, dependencies and hashes. A source-library list is insufficient.
2. Implement a trusted bounded importer with no autoexec, no implicit linked-resource fetching and validated path/dependency budget. Existing asset-manifest code validates inputs but does not render/import them.
3. Implement production material mapping: color-space handling, roughness/metalness/normal conventions, tiling/UVs and controlled displacement. Existing native PNG generator is not a production texture library.
4. Expose reviewed render presets rather than fixed eight-sample CPU proof defaults. Benchmark actual available renderer/device first; do not assume Metal/CUDA viability or change security settings.
5. Add art-directed lighting/reflections, meaningful scale, camera controls and a visual acceptance review. A hash/ffprobe receipt proves media delivery, not beauty.
6. For video: temporal stability, actual animation/deformation, audio synchronization, shot continuity and encoded-frame review. For games: additionally LODs, collisions, runtime materials, streaming budgets, nav/interaction and target-device frame-time measurements. A PNG does not validate game readiness.

## Smallest meaningful next test

A single 1024px hero-detail still, not an entire bar or video: saloon doorway with convincing worn wood grain, beveled joinery, metal hardware and neon illumination/reflection. Use an explicitly chosen owner-cleared reference and quality asset (or finish original detailed modeling) before rendering. Consume the learned camera artifact with documented framing; if its pose cannot show the detail, request a new calibrated pose rather than claiming unchanged camera composition.

Acceptance: complete framing, no missing textures, coherent real-world scale, visible nonuniform material response, resolved bevels/hardware, intentional lighting, no obvious aliasing/noise, reviewed at native pixel size. User must judge whether style/detail approaches the target. No fixed sample count guarantees it.

Bound one frame by measured memory/free disk/time with explicit stop thresholds. No extra renderer, large asset/model download, paid GPU job or full build has been authorized by this audit. CPU still rendering may be possible; runtime/performance remains to be measured on adequate assets. Remote GPU execution is an option requiring concrete environment/permission/cost decisions, not an existing capability.
