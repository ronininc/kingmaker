# Third-party notices

Kingmaker is Ronin Inc.'s, under [LICENSE](LICENSE) (PolyForm Noncommercial 1.0.0). The components below are other
people's work and keep their own licences. Each one's full licence text ships beside it, at the path given.

## In this repository

| Component | Licence | Notice and licence text |
|---|---|---|
| Kingmaker CLI Hub (cli-hub 0.4.1 from HKUDS/CLI-Anything, modified) | MIT (package) / Apache-2.0 (upstream repository) | `vendor/kingmaker-cli-hub/NOTICE`, `LICENSE-MIT`, `LICENSE-APACHE` |
| Office libraries (docx, exceljs, pptxgenjs, pdf-lib and their dependencies, bundled) | MIT, ISC, Apache-2.0, 0BSD, Zlib | `vendor/office/THIRD_PARTY_LICENSES.txt` |
| transformers.js 3.8.1 (@huggingface/transformers web build, vendored for the light runtime's in-tab voice — the ear) | Apache-2.0 | `light-runtime/voice/vendor/transformers/LICENSE` |
| kokoro-js 1.2.1 (web build, vendored for the light runtime's in-tab voice — the mouth) | Apache-2.0 | `light-runtime/voice/vendor/kokoro/LICENSE` |
| onnxruntime-web 1.22.0-dev.20250409-89f8206ba4 (wasm set, vendored for the light runtime's in-tab voice) | MIT | `light-runtime/voice/vendor/ort/LICENSE` |
| clone skill's references: reverse-engineer-anything (MIT), CLI-Anything (Apache-2.0), graphify (Apache-2.0) | MIT / Apache-2.0 | `core/skills/clone/references/*/LICENSE` |

### Core skills by others

Every other core skill is Ronin Inc.'s own, under Kingmaker's LICENSE. These are other people's, each with its full
licence text in `core/skills/<name>/` (LICENSE or LICENSE.txt):

| Skill | Licence | Copyright | Upstream |
|---|---|---|---|
| `aaa-modeling` | MIT | 2026 Bruno (PoBruno) | https://github.com/pobruno/mcp-blender-agent |
| `agent-self-scheduling` | MIT | 2026 David Ondrej | https://github.com/mishatojk/davidskills |
| `algo-trading` | Apache-2.0 | — | https://github.com/terminalskills/skills |
| `algorithmic-art` | Apache-2.0 | — | https://github.com/anthropics/skills |
| `blender-3d-asset-generation` | MIT | 2026 Siamese Cat Dev and Mr A | https://github.com/lovecatisgood-sudo/3d-asset-generation-blender-unity-game-development-skills |
| `business-name-fit` | MIT | 2025 Alireza Rezvani | https://github.com/alirezarezvani/claude-skills |
| `claude-code-skillforge` | MIT | 2026 Lijin Nair | https://github.com/lijinnair/claude-code-skillforge |
| `cli-anything` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-anything-blender` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-anything-comfyui` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-anything-freecad` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-anything-godot` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-anything-hermes` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `cli-hub-meta-skill` | Apache-2.0 | — | https://github.com/HKUDS/CLI-Anything |
| `clone` | MIT | 2026 morluto | https://github.com/morluto/rea |
| `comfyui` | MIT | 2025 Nous Research | https://github.com/NousResearch/hermes-agent |
| `contract-and-proposal-writer` | MIT | 2025 Alireza Rezvani | https://github.com/alirezarezvani/claude-skills |
| `copy-editing` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `copywriting` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `customer-research` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `dagster-expert` | Apache-2.0 | — | https://github.com/dagster-io/skills |
| `data-visualization` | Apache-2.0 | — | https://github.com/anthropics/knowledge-work-plugins |
| `debugging-and-error-recovery` | MIT | 2025 Addy Osmani | https://github.com/addyosmani/agent-skills |
| `deep-research` | MIT | 2025-2026 moonlight-lupin | https://github.com/piotrnien/agent-skills-hermes |
| `deepcamera` | MIT | 2019 SharpAI Dev Team | https://github.com/SharpAI/DeepCamera |
| `docker-build-strategies` | Apache-2.0 | — | https://github.com/docker/skills |
| `docker-compose-patterns` | Apache-2.0 | — | https://github.com/docker/skills |
| `docker-destructive-guardrails` | Apache-2.0 | — | https://github.com/docker/skills |
| `docker-project-foundations` | Apache-2.0 | — | https://github.com/docker/skills |
| `emails` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `fastmcp` | MIT | 2026 Cryozen | https://github.com/cryozenai/cryozen-agent |
| `ffmpeg-skill` | MIT | 2026 kajisho5 | https://github.com/kajisho5/ffmpeg-skill |
| `gcode` | MIT | 2026 Thompson Labs LLC | https://github.com/earthtojake/text-to-cad |
| `get-available-resources` | MIT | 2025 K-Dense Inc. | https://github.com/K-Dense-AI/claude-scientific-skills |
| `gh-fix-ci` | Apache-2.0 | — | https://github.com/openai/skills |
| `godot-prompter` | MIT | 2026 GodotPrompter Contributors | https://github.com/siyangsun/godot-skills |
| `graphite` | Apache-2.0 | — | https://github.com/GraphiteEditor/Graphite |
| `gsap-core` | MIT | 2026 GreenSock | https://github.com/greensock/gsap-skills |
| `gsap-scrolltrigger` | MIT | 2026 GreenSock | https://github.com/greensock/gsap-skills |
| `gsap-timeline` | MIT | 2026 GreenSock | https://github.com/greensock/gsap-skills |
| `humanizer` | MIT | 2025 Siqi Chen | https://github.com/blader/humanizer |
| `internal-comms` | Apache-2.0 | — | https://github.com/anthropics/skills |
| `lead-magnets` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `local-seo-manager` | MIT | 2025 Alireza Rezvani | https://github.com/alirezarezvani/claude-skills |
| `marketing-ideas` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `mcp-server-builder` | Apache-2.0 | — | https://github.com/morningstar202604/awesome-skillkit |
| `observability-and-instrumentation` | MIT | 2025 Addy Osmani | https://github.com/addyosmani/agent-skills |
| `offers` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `paper-search-pro` | Apache-2.0 | — | https://github.com/O0000-code/paper-search-pro |
| `parametric-cad-verify` | Apache-2.0 | — | https://github.com/dlockamy/claude-cad-workbench |
| `playwright-cli` | Apache-2.0 | — | https://github.com/microsoft/playwright |
| `pricing` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `referrals` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `research` | MIT | 2026 Scalably | https://github.com/scalably-io/agent-skills |
| `scheduler` | MIT | 2025 | https://github.com/jshchnz/claude-code-scheduler |
| `security-and-hardening` | MIT | 2025 Addy Osmani | https://github.com/addyosmani/agent-skills |
| `security-audit` | MIT | 2025-2026 Cloudflare, Inc. | https://github.com/cloudflare/security-audit-skill |
| `skill-creator` | Apache-2.0 | — | see its SOURCE.md |
| `skill-kokoro-tts-tool` | MIT | 2025 Dennis Vriend | https://github.com/dnvriend/kokoro-tts-tool |
| `social` | MIT | 2025 Corey Haines | https://github.com/coreyhaines31/marketingskills |
| `theme-factory` | Apache-2.0 | — | https://github.com/anthropics/skills |
| `universal-modder` | MIT | 2026 Rehan and universal-modder contributors | https://github.com/rehan-remade/universal-modder |
| `verify-claims` | MIT | 2026 Pedro H. C. Sant'Anna | https://github.com/pedrohcgs/claude-code-my-workflow |
| `wake-word-detection` | Unlicense | — | https://github.com/martinholovsky/claude-skills-generator |
| `web-artifacts-builder` | Apache-2.0 | — | see its SOURCE.md |
| `webapp-testing` | Apache-2.0 | — | https://github.com/anthropics/skills |
| `workflows` | MIT | 2026 Prefect Technologies, Inc. | https://github.com/PrefectHQ/prefect-mcp-server |

Each skill's `SOURCE.md` names where it came from and what was changed.

## Inside Kingmaker.app (not in this repository)

| Component | Licence | Where its licence ships |
|---|---|---|
| ffmpeg 7.1.1 (built without GPL or nonfree parts) | LGPL-2.1-or-later | `Contents/Resources/LICENSE.ffmpeg`, with its source URL |
| uv / uvx (Astral) | MIT OR Apache-2.0 | `Contents/Resources/bin/uv-LICENSE-MIT`, `uv-LICENSE-APACHE` |
| Kingmaker's engine runtime (Ronin Inc.) and the open-source components it bundles | per component | inside the runtime's own folders |

## Installed on first use, never bundled

Fetched from their own sources only when you ask, each under its own licence: TradingAgents (TauricResearch,
Apache-2.0, `kingmaker markets install`), the ArtCraft apps (MIT OR Apache-2.0, `kingmaker craft install`), Ollama
and the local models (each model's own licence), the Hands of Horus / Peekaboo (MIT), SearXNG (AGPL-3.0, run as a
separate local service), and the large apps listed in `core/pack.json`.
