# Open JEV tensor-slot adapter

Build with `./build.sh <clean llama.cpp checkout> <output>`. The script checks the pinned 0.4.1 revision before applying the optional-tensor patch. This macOS build uses the installed ggml 0.24.0 shared libraries and their CPU backend.

The native adapter receives a GGUF metadata header and a private table of verified tensor slots. It maps each named tensor from its backing range. It never accepts a complete GGUF model as an argument. The patch preserves optional slots absent from the manifest and leaves errors for undeclared required slots intact.

`runOpenJevWorkingSet` is the admission and execution entry point. It pins the metadata, checks each selected tensor against its manifest hash, calls the installed Armor data classifier, and stages separate tensor files on SSD by default. A dense Gemma decode requires the full tensor table. A small network pull is possible when the remaining tensors are supplied by verified local release parts.

Place the signed adapter and patched `libllama.0.dylib` under `bin/jev-tensors` in the candidate payload. Build the executable with the relative loader rpath `@loader_path`. Put the post-signing SHA-256 values in `pins.json` under `adapterSha256` and `libllamaSha256`, then generate the payload manifest and sign the app. `openJevExecutionReadiness` reports the bundled tensor loader and the complete-checkpoint fallback independently.

For a unified Studio release, set `KINGMAKER_STUDIO_TENSOR_INPUTS` to the directory containing the two already signed native parts and their post-sign `pins.json`. The Studio payload builder validates those exact bytes and signs them into the payload list; it does not pull model weights or evaluate a model. Keep the finished nested signatures unchanged during outer bundle signing so the pins remain valid. The Studio needs the approved matching GGML runtime and pinned model manifest at activation. This is CPU file-backed tensor placement, not generic GPU offload.
