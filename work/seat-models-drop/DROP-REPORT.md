# Seat models drop — DROP-REPORT

Built 2026-10-29 (build program item 2). The browser seat's model weights, packaged as a
device-side drop-in in the same shape as the voice-models drop — the Kingmaker payload
ships no GGUF (its baked `/engine/manifest` reports `model: null`), and the seat takes the
first `*.gguf` found directly in its `engine-artifacts/` directory
(`light-runtime/artifact.mjs`), so the seat can never become ready until this lands.

## The artifact

- **File:** `kingmaker-seat-models.zip` — 386,230,697 bytes
- **sha256:** `fd7c6cc3bcbddca5c7fd7a882110230c8849f26e945388b4892b2c1ae258a642`
- **Contents (2 entries):**
  - `manifest.json` — 2,108 bytes; names the target install path (below), the file, its
    size and sha256, the source, and the verification.
  - `engine-artifacts/Qwen3-0.6B-Q4_K_M.gguf` — 396,705,472 bytes,
    sha256 `ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a`

## Target install path

`~/Library/Application Support/sol-ghost/light-runtime/engine-artifacts/`

Install = extract the zip into `~/Library/Application Support/sol-ghost/light-runtime/`
(the `engine-artifacts/` folder lands beside the light runtime's state files). No other
step; the seat picks the model up on its next manifest read. The Mac-side install itself
is not part of this item.

## Source and verification — three-way agreement

- **Model:** `Qwen3-0.6B-Q4_K_M.gguf` — the exact file the light-runtime proof harness ran
  (`light-v2-proof`: "BROWSER SEAT — READY · Qwen3-0.6B-Q4_K_M loaded in-tab").
- **Where it is published:** the official `Qwen/Qwen3-0.6B-GGUF` repo publishes only the
  Q8_0 quant of this model — no Q4_K_M file exists there. The Q4_K_M file is published by
  `unsloth/Qwen3-0.6B-GGUF` under the exact filename:
  `https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf`
- **Published values** (Hugging Face tree API, 2026-10-29): 396,705,472 bytes, LFS sha256
  `ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a`.
- **Downloaded file:** 396,705,472 bytes, sha256 `ac2d9771…d524a` — matches the published
  values exactly.
- **Harness cross-check:** the proof harness's own recorded copy
  (`kingmaker-4.4/work/light-v2-proof/artifacts/gguf.sha256`, and the file itself,
  re-hashed) is the same `ac2d9771…d524a` — same model, same quant, same bytes as the one
  the seat was proven with. Not a substitute.
- **Zip round-trip:** the shipped zip was extracted fresh and its GGUF re-hashed —
  `ac2d9771…d524a`. The artifact as packaged is the artifact verified.
