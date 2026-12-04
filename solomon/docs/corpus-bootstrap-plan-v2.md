<!-- Sourced 2026-08-17 by a licence-gated 6-agent sweep (specialized-corpora-sourcing-sweep). Licences carried -->
<!-- from source records; every confirmed:false is flagged for a human re-check BEFORE ingest. Companion to -->
<!-- corpus-bootstrap-plan.md (Tier-1 general corpus). This v2 = per-engine savant + evidence philosophy/global-history. -->

# SOLOMON CORPUS BOOTSTRAP PLAN v2 — specialized per-engine + evidence corpora

**Gate:** PD / CC0 / CC-BY / CC-BY-SA / MIT / Apache-2.0 / BSD / Zlib / PostgreSQL / W3C / MITRE-royalty-free / gov-PD only. NC / proprietary / no-licence → rejected (§C) or clean-room-only.
**Lean on-disk ≈ 20–30 GB** (headline 81 GB is dominated by Gutenberg-full, Blender open-movies, Sefaria-full — pull SUBSETS). Dedup: First1KGreek (philosophy≡history), MDN content (codegen≡titan), enwikibooks (codegen≡titan) — fetch once, sparse-scope.

## A. KEEPERS (permissive, confirmed) — grouped by field/engine

### evidence-philosophy → `knowledge/sources/philosophy/`
| name | method | url | licence | ~MB | orig-lang |
|---|---|---|---|---|---|
| Standard Ebooks | git | github.com/standardebooks | CC0-1.0 | 3000 | English (PD) |
| Project Gutenberg (philosophy SUBSET) | rsync | rsync://aleph.gutenberg.org/gutenberg | PD | ~500 subset | EN/DE/FR/LA |
| First1KGreek | git | github.com/OpenGreekAndLatin/First1KGreek | CC-BY-SA-4.0 | 500 | Ancient Greek |
| Kanripo KR1 Confucian + KR3 Daoist (EXCLUDE KR6) | git | github.com/kanripo | CC-BY-SA-4.0 | 2000 | Classical Chinese |
| SARIT-corpus (⚠ per-text — verify TEI licence) | git | github.com/sarit/SARIT-corpus | CC-BY-SA per-text | 200 | Sanskrit |
| Digital Corpus of Sanskrit | git | github.com/OliverHellwig/sanskrit | CC-BY-4.0 | 300 | Sanskrit |
| Sefaria-Export (FILTER: drop CC-BY-NC by JSON `license`) | git | github.com/Sefaria/Sefaria-Export | PD/CC0/CC-BY/CC-BY-SA | <5000 subset | Hebrew/Aramaic |

### evidence-global-history → `knowledge/sources/world-history/`
| name | method | url | licence | ~MB | orig-lang |
|---|---|---|---|---|---|
| Kanripo Twenty-Four Histories (二十四史 + 資治通鑑) | git | github.com/kanripo | CC-BY-SA-4.0 | 80 | Classical Chinese |
| First1KGreek (Byzantine historians) | git | github.com/OpenGreekAndLatin/First1KGreek | CC-BY-SA-4.0 | (dedup) | Ancient/Byz Greek |
| Persian Digital Library (incl. Shāhnāmeh) | git | github.com/PersDigUMD/PDL | CC-BY-SA-4.0 | 150 | Persian |
| Florentine Codex (Sahagún 1577, IA PD scans only) | curl | archive.org/details/florentine-codex-vol1 | PD Mark 1.0 | 60 | Classical Nahuatl |
| Epigraphia Indica (ASI vols 1–42) | curl | archive.org/details/epigraphia-indica | PD | 500 | Sanskrit/Prakrit/Tamil |

### fabrication → `knowledge/sources/engine-fabrication/` (eng⨯arch + FAILURE PATTERNS)
NIST Disaster/Failure Studies (US-Gov PD), US Chemical Safety Board (PD), NTSB reports (PD), NASA CAIB+Rogers (PD), FEMA MAT (PD), Wikibooks Professionalism casebook (CC-BY-SA-3.0), OpenStax University Physics 1–3 (CC-BY-4.0), Rankine Applied Mechanics (PD), Vitruvius De architectura (PD, Latin), Palladio I quattro libri (PD, Italian). **~2.9 GB.** The gov-PD failure post-mortems ARE the human-failure-pattern layer.

### codegen → `knowledge/sources/engine-codegen/`
AOSA/500lines (CC-BY-3), Google eng-practices + styleguide (CC-BY-3), OWASP CheatSheets (CC-BY-SA-4), Kubernetes docs (CC-BY-4), MDN content (CC-BY-SA-2.5, dedup w/ titan), SICP (CC-BY-SA-4), 12factor (MIT), SQLite docs (PD), PostgreSQL docs (permissive), Rust Book (MIT/Apache), LLVM/Clang docs (Apache-LLVM), OpenSSF Secure-SW-Dev (CC-BY-4), NIST SP-800-218 (PD), NVD/CVE JSON mirror `fkie-cad/nvd-json-data-feeds` (PD+MITRE), CWE+CAPEC (MITRE royalty-free), enwikibooks CS shelf (CC-BY-SA-3, dedup). **~5.7 GB.**

### titan → `knowledge/sources/engine-titan/` (per-media + code↔pixel for Blender/Godot)
Blender Manual + Python API (CC-BY-SA-4), Godot docs (CC-BY-3) + engine + demos (MIT), Khronos glTF (CC-BY-4), OpenUSD (Apache-mod), Vulkan-Docs (CC-BY-4), gpuweb WebGPU/WGSL (W3C/BSD), Ray Tracing in One Weekend (CC0), Vulkan Tutorial (CC-BY-SA-4), Filament (Apache), pbrt-v4 (**code only**, Apache), MDN graphics (dedup), three.js (MIT), OpenColorIO/OpenEXR/OSL (BSD), MaterialX/OpenTimelineIO (Apache), Digital Video Introduction (BSD), raylib (Zlib), Bevy (Apache/MIT), Khronos Vulkan-Samples (Apache), enwikibooks graphics (dedup), Blender Studio open-movies (**CC-BY per-film, pull SELECTIVELY**). **~5.4 GB excl. open-movies.**

## B. RE-CHECK before ingest (confirmed:false — human licence pass)
Public.Resource.Org enacted building codes (fair-use theory only, NOT permissive) · glTF-Sample-Assets (MIXED — keep only per-asset CC0/CC-BY-4) · Beta maṣāḥǝft Ge'ez history (believed CC-BY-SA, unconfirmed) · SARIT per-text conflict (scan TEI `licence`) · danluu/post-mortems (index-for-discovery only, no LICENSE).

## C. REJECTED — non-permissive (clean-room idea-mining only where noted)
DTA (CC-BY-NC, footer-trap) · OpenITI (CC-BY-NC-SA) · CBETA (CC-BY-NC-SA; taints Kanripo KR6) · GRETIL (no uniform licence) · SEP (all-rights-reserved) · ctext.org (CC-BY-NC-SA) · c2 wiki (no licence — mine pattern NAMES clean-room) · NASA Power-of-Ten/JPL (IEEE/Caltech-FFRDC — mine the 10 rules clean-room) · LearnOpenGL (CC-BY-NC) · Book of Shaders (all-rights-reserved) · OpenGL spec PDFs / NVIDIA GPU Gems (copyrighted — use Vulkan spec instead).

## D. Ingest-script rules
1. **Dedup once:** First1KGreek, MDN content, enwikibooks — clone once, sparse-scope per field.
2. **Filter-gated (never bulk-clone):** Sefaria (drop NC by JSON license), Kanripo (exclude KR6), glTF-Sample-Assets (keep CC0/CC-BY-4 only), Gutenberg (catalog-select + strip PG trademark header), Blender open-movies (per-film licence + selective).
3. **Code-only, not prose:** pbrt-v4 code; c2 + NASA-Power-of-Ten concepts clean-room.
4. Maps into the per-field/per-engine dirs above; register in `contracts/knowledge-fields.json` (add `philosophy`, `world-history`, `engine-*`).
