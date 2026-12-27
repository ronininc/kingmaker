# Kingmaker on every Mac: the starter floor, device delivery and benchmarks

Kingmaker runs on Apple-silicon Macs from 8 GB up. The models were chosen from measured numbers
(`kingmaker models bench`), not from claims. The full results are in [MAC-BENCH.md](MAC-BENCH.md), generated from
`catalog/bench/*.json`.

**The per-RAM profile and pack table is retired (2026-11-14).** `lib/mac-profiles.mjs` no longer holds a class table
(`CLASSES`, `PROFILES`, `PACKS`). There is one **starter floor**: the smallest sufficient model per role, the same on
every Mac. Anything a task needs beyond the floor is picked per task at runtime — the smallest model sufficient for
that task — and metered in from the Brain Library in verified 1 MiB portions. Device memory decides only **how** a model
is delivered (resident or streamed), never whether the task may have it.

The 8 GB class has its own measured layout (SD card, one median model, Open-JEV internal): see
[8GB-CLASS-LAYOUT.md](8GB-CLASS-LAYOUT.md).

## The starter floor

Generated from `lib/mac-profiles.mjs` by `node scripts/bench-table.mjs`. `hf:` is a Hugging Face GGUF pulled through
Ollama (`hf.co/…`).

<!-- profiles:start -->
| Role | Floor model | Why this one |
|---|---|---|
| router | `qwen3-abliterated:1.7b` | the smallest router-tabled model that measured adequate |
| writer | `hf: mradermacher/Huihui-granite-4.1-3b-abliterated-i1:i1-Q4_K_M` | the smallest writer measured adequate (the old 8 GB profile's pick) |
| coder | `qwen2.5-coder-abliterate:1.5b` | the smallest coder measured adequate |
| vision | `qwen3.5-abliterated:2b` | the smallest vision model measured adequate |
| reasoning | `hf: mradermacher/Huihui-granite-4.1-3b-abliterated-i1:i1-Q4_K_M` | shares the writer's model |

The floor is the smallest sufficient model per role. It is the same on every Mac: anything a task needs beyond it is picked per task at runtime — the smallest model sufficient for that task — and metered in from the Brain Library in verified 1 MiB portions. Device memory decides only how a model is delivered (resident or streamed), never whether the task may have it.

Expected floor-writer speed by chip (decode is bound by memory bandwidth, so this scales the measured tok/s by each chip's bandwidth; an **estimate**, except the M5 Pro row, which is measured). It runs optimistic on a small, busy Mac: on 2026-10-09 the real 8 GB M3 ran a 1.7B model at 23–28 tok/s, where this scaling predicts ~59 (the M5 Pro measures 181 for that model), so expect up to half these numbers on an 8 GB Mac until its own bench says otherwise:

| Chip | GB/s | Floor writer (Granite 3B) |
|---|---|---|
| M1 | 68 | ~21 tok/s |
| M1 Pro | 200 | ~63 tok/s |
| M1 Max | 400 | ~126 tok/s |
| M1 Ultra | 800 | ~253 tok/s |
| M2 | 100 | ~32 tok/s |
| M2 Pro | 200 | ~63 tok/s |
| M2 Max | 400 | ~126 tok/s |
| M2 Ultra | 800 | ~253 tok/s |
| M3 | 100 | ~32 tok/s |
| M3 Pro | 150 | ~47 tok/s |
| M3 Max | 400 | ~126 tok/s |
| M3 Ultra | 819 | ~259 tok/s |
| M4 | 120 | ~38 tok/s |
| M4 Pro | 273 | ~86 tok/s |
| M4 Max | 546 | ~173 tok/s |
| M5 | 153 | ~48 tok/s |
| M5 Pro | 307 | ~97 tok/s (measured) |
| M5 Max | 614 | ~194 tok/s |
<!-- profiles:end -->

- **router** is the smallest router-tabled model. The 8 GB profile once routed through the writer only because one model
  at a time made a separate router thrash there; per-task delivery now handles that residency.
- **writer** and **reasoning** share one model, so a small Mac keeps one writing brain resident. The writer is the
  smallest writer measured adequate (the old 8 GB profile's pick, IBM Granite 4.1 3B abliterated, Apache-2.0).
- **coder** and **vision** are the smallest measured adequate models for those roles.
- Every floor pick was measured in the 8 GB simulation and fits that device (`test/mac-profiles.test.mjs`).
- The floor is what a fresh install carries and what the pre-pick defaults (write lane, router, metrics) use. It is a
  floor, not a ceiling.

## How a Mac starts: the explained first-run plan

`detectDevice` reads what this device is (any OS): OS, CPU, cores, RAM, free disk, and the GPU or unified memory where
it can be read. On a Mac it reads `sysctl` (`hw.memsize`, `machdep.cpu.brand_string`); the chip sets the expected
memory bandwidth (`CHIP_BANDWIDTH`), which bounds generation speed.

`firstRunModelPlan(device, { installed, measurements })` explains the starting brain and picks it:

- **Best compatible local model:** the largest bench-tabled writer model that fits **resident** (size × 1.25 ≤ 60% of
  RAM) and fits free disk (with 2 GB reserved). If it is not installed, the plan names `kingmaker device --pull`. There
  is never a silent download and never a hosted model.
- **Measurement gate:** a model larger than the floor writer becomes the default only with a passing measurement
  recorded on this device (`<state>/models/device-measurements.json`). Being installed is not enough: on an 8 GB Mac a
  resident-sized 4B still swapped and failed.
- **Smaller fallback:** the next smaller measured model that fits (a smaller router-class model when no smaller writer
  exists).
- The per-task pick is unchanged: bigger work is picked per task at runtime.

`floorLine(mac)` prints one status line: this Mac's facts plus the starter floor it shares with every Mac.

## Commands

| Command | What it does now |
|---|---|
| `kingmaker models profile` | this Mac beside the starter floor (the same on every Mac) |
| `kingmaker models profile 16` | refused in words: Mac profiles are retired, there is no per-Mac tier to set |
| `kingmaker models packs` | retired with the packs: prints the floor, like `models profile` |
| `kingmaker models setup [--dry-run]` | install the starter floor's models (disk checked first, keeps 5 GB free) |
| `kingmaker models bench …` | measure candidate models on this Mac (below) |
| `kingmaker models library …` | the Brain Library (below) |

## Tool calls that small models get right

`lib/tool-call.mjs` makes every tool call two short calls, each held to a JSON schema with Ollama's structured outputs
(`format`):
1. **Pick:** `{"tool": <one of the tool names, or "none">}`.
2. **Arguments:** the chosen tool's own parameter schema.

The arguments are then checked against that schema (`fitsSchema`), and a reply that doesn't fit is "none": a wrong
guess does nothing. The router uses the same approach (`LANE_SCHEMA`).

Measured on 18 cases (single tool, multi-argument, two chained tools, refusing when no tool fits), two-step against
Ollama's native `tools`:

| Model | Two-step | Native `tools` |
|---|---|---|
| Qwen2.5-Coder 7B abliterated | **94%** | 28% |
| Granite 4.1 3B abliterated | **89%** | 78% |
| Ministral 3 3B | **83%** | 72% |
| Qwen3 8B abliterated | **100%** | 89% |

One finding from Ollama 0.31: `format` is **not enforced for every model**. qwen3.5 on Ollama's own engine wraps its
answer in a code fence. So the reply's first JSON object is read and then checked against the schema; the schema
check, not the decoder, is the gate.

## The 8 GB class: measured facts

These are measurements on the real 8 GB M3 and in the 8 GB simulation. They are evidence for the floor, not a cap on
what a task may use.

- **One model, loaded alone:** Granite 4.1 3B abliterated (`hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF:i1-Q4_K_M`,
  Apache-2.0) holds **2.5 GB** at a 4k context. It gets 16/18 tool cases, 11/12 routes, 3/3 writing. The coder
  (Qwen2.5-Coder 1.5B, 1.1 GB) and vision (Qwen3.5 2B abliterated, 3.0 GB) load only when asked for, replacing it.
- **3.3 GB per model** was the old 8 GB class budget: it leaves room for macOS, WindowServer, Kingmaker and its engine
  (~0.6 GB), and a browser. The earlier real 8 GB M3 run (`catalog/HARDWARE_OUTCOMES.md`) saw swap above ~2.5 GB with
  the full stack and a 99%-full disk.
- **Every 4B tried was over that budget.** At a 4k context: Qwen3.5 4B 3.7 GB, the Qwen3.5 4B heretic 5.3 GB,
  Ministral 3 3B 3.6 GB.
- **Ollama on an 8 GB Mac** reports 4.8 GiB available to the GPU. The real M3's own Ollama log says the same, and the
  simulation reproduces it.
- **Two models at once on 8 GB caused swap.** The 2026-11-24 paired run (median model plus Open-JEV) grew swap by
  1,239.3 MiB in one turn and tripped the 768 MiB free-disk guard. On the 8 GB class only one heavyweight model stays
  resident: record the turn, unload it, score through internal Open-JEV, reload for the next turn. See
  [8GB-CLASS-LAYOUT.md](8GB-CLASS-LAYOUT.md).
- **Switching models costs 1–5 s** (measured on the real 8 GB M3), which is why a separate router was not kept loaded
  on that class.

## Benchmarks

```
kingmaker models bench                  # this Mac's candidate list ('8') — the simulation's best
kingmaker models bench --pull           # download missing candidates first (disk checked, 5 GB kept free)
kingmaker models bench --as 8           # simulate an 8 GB Mac on a bigger one (software limits only)
kingmaker models bench --set 8-wide     # every 8 GB candidate
kingmaker models bench --set 24         # the 24 GB candidate list
kingmaker models bench --set all        # every tabled candidate
kingmaker models bench --models a,b     # these Ollama tags
node scripts/bench-table.mjs            # regenerate MAC-BENCH.md and the floor table above
```

Candidate sets live in `BENCH_SETS` in `lib/mac-profiles.mjs`: `8`, `8-wide`, `24`. Sets `16`, `32`, `48` and `64` are
retired with the packs and return no models (`benchSet('16')` → `[]`).

What it measures, per model, through Ollama's HTTP API (`lib/model-bench.mjs`), using only Node and stock macOS tools
(`sysctl`, `ps`, `footprint`, `pmset`):
- **Load time:** cold, with the model unloaded first.
- **Speed:** prompt and generation tok/s.
- **Memory:**
  - **Holds:** the runner's RSS after every suite has run.
  - **Peak:** RSS including the load moment.
  - The `phys_footprint` peak.
  - Ollama's resident and on-GPU sizes.
  - Swap growth.
  - The lowest `kern.memorystatus_level`.
  - Only runners belonging to the Ollama server under test are counted.
- **Tool calling:** the 18 cases, both ways.
- **Routing:** 12 commands the rules can't place.
- **Writing:** 3 tasks with checkable limits.
- **Heat:** one model at a time with a cool-down between models (30 s by default). It waits whenever
  `pmset -g therm` reports a warning or a CPU speed limit, and records the thermal state before and after each model.

A model **fits** when it holds within this Mac's own memory (or the `--as` size), sits fully on the GPU, grew swap by
at most 256 MB, and did not push free memory to 10% or less. Results go to `catalog/bench/<chip>-<ram>gb.json`. Inside
the app (not a checkout), they go to `Bench` in Kingmaker's one folder (`lib/kingmaker-home.mjs`), never the Desktop or
the signed bundle.

**The 8 GB simulation is honest only as far as software reaches.**
- What it reproduces: a second Ollama server with an 8 GB Mac's GPU budget (`OLLAMA_GPU_OVERHEAD` cuts it to 5.3 GiB,
  and Ollama then reports 4.8 GiB available, exactly as the real M3 does), one model loaded, one request at a time,
  and a 4k context.
- What it can't do: take away the bigger Mac's RAM or memory bandwidth. Speeds are the M5 Pro's, and swap can only be
  judged on a real 8 GB Mac.

## Run it on the 8 GB M3

The real 8 GB answer must come from the 8 GB M3 itself. After the next Kingmaker install, which carries
`lib/model-bench.mjs`, open Terminal on that Mac and run one command. It needs no Homebrew: it uses Kingmaker's own
runtime.

```
ELECTRON_RUN_AS_NODE=1 /Applications/Kingmaker.app/Contents/MacOS/Solomon /Applications/Kingmaker.app/Contents/Resources/sol-ghost/lib/cli.mjs models bench --pull
```

- It downloads what the 8 GB set is missing: Granite 4.1 3B, abliterated and stock, ~4.2 GB. It only downloads while
  5 GB stays free afterwards.
- It then benchmarks six models, a few minutes each.
- It writes `m3-8gb.json` to `Bench` in Kingmaker's folder (the command prints the path). Send that file back (AirDrop
  is fine), put it in `catalog/bench/`, run `node scripts/bench-table.mjs`, and the floor is confirmed or corrected from
  it.
- Quit other apps first. On that Mac **swap growth is a real measurement**: any model whose swap grows more than
  256 MB fails the run.

## Drawing a picture on a 16 GB Mac: measure it

`lib/image-lane.mjs` draws with Z-Image-Turbo through stable-diffusion.cpp (Metal). It frees Ollama models first
(`keep_alive 0`) and runs `sd-cli` with `--mmap --vae-tiling`. On the 24 GB M5 Pro that cut `sd-cli` resident memory
from 6.6 GB to 0.5 GB and the lowest free memory from 8% to 41% (91 → 101 s, same picture, SSIM 0.98). Whether a
16 GB Mac can draw has not been measured. Measure it before claiming it:

```bash
node scripts/measure-image-lane.mjs --out ~/Downloads/image-lane.json   # run on the 16 GB Mac, Ollama running
```

What the script does:
1. Reads this Mac's facts (`detectMac`), checks the image setup (`imageLaneSetup`) and stops if a file is missing. It
   never downloads.
2. Records the models Ollama has loaded, then frees them all (`keep_alive 0`) and waits until `/api/ps` is empty.
   Records free memory (`kern.memorystatus_level`) and swap used (`sysctl vm.swapusage`) after the free.
3. Runs one `makeImage` call. Samples free memory every second during the draw; swap used is read again right after the draw.
4. Writes a JSON report: host, prompt, `sd-cli` paths, Ollama state before and after the free, free memory before /
   lowest / after (%), swap before / after / growth (MB), image result (ok, file, seconds), and a verdict.

**Pass rule** (`lib/image-lane-measure.mjs`): the image came out, swap grew by at most 256 MB, and free memory never
dropped to 10% or less. Anything else is a fail with the reason. A pass on your 16 GB Mac is the evidence that the
16 GB class can draw; a fail names the limit (swap or pressure), not a guess. The same script works on any Mac; the
report records the RAM it ran on.

## Testing a memory size in a VM

`scripts/vm-profile-test.sh <8|16|24>` runs the floor and a bench set inside a macOS VM capped at that memory, using
Apple Virtualization through tart (Developer ID signed and notarized).
- **The VM:** the stock "vanilla" macOS image (no Homebrew), 8 CPU cores, this checkout and this Mac's Ollama model
  store shared in **read-only**, so the owner's models can't be changed or pruned.
- **Inside it:** the script installs the official Node and Ollama builds in the VM user's home, then runs
  `models setup --dry-run` and `models bench --set <8|8-wide|24>`. Results land in `catalog/bench/vm/`.
- **Same Ollama as this Mac:** the VM gets this Mac's Ollama version (`KM_VM_OLLAMA` overrides it). A newer one would
  migrate the shared store's layout, which the read-only share refuses, and a test must never rewrite the owner's store.
- **Login:** the image's default admin/admin installs a key of the script's own once (`~/.ssh/kingmaker_vm_ed25519`),
  and only that key is offered afterwards.

What a VM can't prove:
- **Speed and Metal.** The GPU is Apple's paravirtualized Metal device, so tok/s and load times are not a real M1–M4's.
- **Voice.** There's no Neural Engine passthrough, so Kokoro on the ANE and the voice runtime can't be tested.
- **Pictures.** The vision models (and the image encoder) fail on the VM's Metal device ("buffer is nil"), so drawing
  and vision can't be judged in a VM. Measure pictures on the real Mac with `scripts/measure-image-lane.mjs`.
- **Swap.** The VM swaps to its own disk, so a swap or freeze verdict holds only for that VM.

The VM does prove the install plan, the device detection at that memory size, and whether the floor's models load and
answer within that memory.

**What the VMs showed (2026-10-15, M5 Pro host, Ollama 0.31.1 in both; `catalog/bench/vm/`):**
- **The floor's models install and answer.** Every text model in the 8 and 16 GB candidate lists loaded fully onto the
  VM's GPU and answered tool, routing and writing cases at about the same scores as on the host (Granite 4.1 3B: tools
  89%, route 100%, write 100%; Qwen3 8B: tools 100%). Speeds are 5–10 tok/s, the paravirtualized GPU's, not a real
  Mac's.
- **The vision models can't be judged in a VM.** Qwen3.5 2B and 4B (the vision role) produced nothing. Their image
  encoder fails on the VM's Metal device ("buffer is nil", thousands of times in `km-*.ollama.log`), while on the host
  the same 2B runs at 130 tok/s.
- **"Holds" is inflated in a VM.** Every model's resident memory was about 1.7× its GPU size. On the host it is about
  0.95×. The VM counts the weights twice (the shared folder's file pages and the virtual GPU's copy). So "holds 10.15
  GB > 7.5 GB" for Qwen3 8B, and 8.78 GB for Qwen2.5-Coder 7B, are the VM's, not a 16 GB Mac's: on the host the 8B
  holds 7.29 GB at twice the context. The memory verdict for a 16 GB Mac needs a real 16 GB Mac.

## The Brain Library (public)

[github.com/ronininc/kingmaker-brain-library](https://github.com/ronininc/kingmaker-brain-library) publishes everything
here:
- **`library.json`**, with its schema (`kingmaker.brain-library/1`): all 52 Apple-silicon Mac configurations (chip ×
  RAM, M1 to M5 Max and the Ultras), the floor, the picks per task, and every model measured, with its source, licence
  and results. Also what is only listed by hand: Open Jev (it decides and checks after the big model has answered; it
  is not a chat model), new builds nobody has measured yet, options for bigger Macs, applications and skills.
- **`bench/`**: every Mac's results.
- **The weights:** each redistributable pick as a release, its GGUF split into parts under 2 GB. Each part and the
  joined file are SHA-256 checked, and the release carries the Ollama Modelfile the model was measured with.

Models without a licence on their card stay pointers: listed and measured, but their weights are not republished.

```
node scripts/brain-library.mjs build ~/Projects/kingmaker-brain-library    # bring it up to date with this checkout's measurements
node scripts/brain-library.mjs page ~/Projects/kingmaker-brain-library     # write the tables of its README and NOTICE from library.json (--check: are they behind?)
node scripts/brain-library.mjs weights ~/Projects/kingmaker-brain-library  # publish picks not released yet
kingmaker models library                     # this Mac's picks from the published library
kingmaker models library list all            # everything in it: models, tools, training, skills, sources
kingmaker models library pull <tag>          # a pick from the library: parts checked, joined, loaded into Ollama
kingmaker models library submit <bench.json> --yes   # this Mac's results, as a pull request to the library
```

`build` never takes anything out of the published library. Runs, capabilities and released weights are added; the picks,
the models listed by hand and everything else stay as published. A model it didn't have comes in as an option.

The Ronin Launcher shows this same list. `lib/library-listing.mjs` makes it: names people can read and plain facts, no
addresses. While Kingmaker runs, the Launcher asks it on this Mac (`GET /admin/brain-library`), which reads the
published library at most every 15 minutes and keeps the last good copy for when there is no connection. When Kingmaker
isn't running, the Launcher shows the copy it was built with.

Every Mac that runs the bench and submits its results adds its own measurement to the library. The 30-day churn finds
new builds, a benchmark decides whether one replaces a pick, and a replaced pick's release is kept and marked retired.

## Candidate models checked (2026-10-15)

The owner pasted Gemini's suggestions. Each was checked against the Ollama registry, Hugging Face and Hugging Bay, then
benchmarked:

| Suggested | Exists? | Measured (8 GB simulation) |
|---|---|---|
| Qwen 3.5 4B Instruct | yes: `qwen3.5:4b` (stock, vision), `huihui_ai/qwen3.5-abliterated:4b`, the Hugging Bay heretic GGUF | holds 3.7 / 3.7 / 5.3 GB: over the old 3.3 GB 8 GB budget; 4B swapped in the 8 GB simulation |
| Qwen 3.5 Coder 3B | **no**: neither Ollama nor Hugging Face has it (Qwen2.5-Coder 3B exists, under a research licence) | — |
| Gemma 4 E4B | yes: `gemma4:e4b` (6.6 GB download, vision) and a heretic GGUF without a vision projector | too large for 8 GB; see the 24 GB results |
| Gemma 3 4B | yes: `gemma3:4b`; huihui's abliterated build is fp16 (8.6 GB) | see MAC-BENCH.md |
| IBM Granite 4.1 3B Instruct | yes: `granite4.1:3b`, plus huihui-ai's abliterated build (Hugging Face, Hugging Bay) | **the floor writer**: 2.5 GB, 89% tools, 92% routing, 100% writing |
| Ministral 3 3B Instruct | yes: `ministral-3:3b`, plus an abliterated GGUF | holds 3.6 GB: over the old 3.3 GB budget; 83% tools |
| Qwen3 0.6B / 1.7B (routers) | yes, abliterated | 0.6B: 61% tools, 67% routing (too weak to decide alone); 1.7B: 83% / 75% (**the floor router**) |
