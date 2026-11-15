# Actual local image-aware review evidence

The installed Ollama inventory declares vision for `huihui_ai/qwen3.5-abliterated:2b`. A read-only bounded pipeline now sends actual PNG bytes to that existing model on loopback, records image SHA256/model digest, requires a structured response, and never executes model output. No model downloads, training, remote image transmission or changes to installed Kingmaker occurred.

Actual test: the model described the hero render as a wooden door with dark metal hinges and brass ring handle, correctly recognizing visible components. For a control image showing only a plain rendered rectangle, it reported a smooth gradient rectangular surface without hinges/handle, but still called it a door. This category inference is not verified fact.

Quality assessment is weak: the hero defects list contained generic observations such as grain variation and shadowing rather than actionable artifact diagnoses. The control returned no defects. This is NOT a reliable photorealistic acceptance gate. No score or acceptance flag is produced. Image observations require independent inspection.

First trial truncated JSON at384tokens and was rejected; concise schema with768token cap completed. Context2048, local model residency reported about1.59GB; keep_alive0 requested unload after calls. Two unit tests verify actual image payload/loopback confinement and refusal of nonvision model inventory. Actual receipts: `kingmaker-451-fixes/image-review-proof/{hero-review,control-review}.json` outside source tree.

Current blocker: no tested local image-generation or quality-judging backend. A vision model can observe pixels but does not provide photorealistic generation by itself. Current authored renderer and bounded skills remain separate; wiring this weak review into automatic success/retry/admission would be misleading. More diverse labeled artifact/realism evaluation is needed before any quality automation. No user-facing result should be called done on this evidence.
