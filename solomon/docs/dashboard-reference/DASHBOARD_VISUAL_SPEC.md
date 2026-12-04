# Solomon Dashboard Visual Reference

This folder stores dashboard reference screenshots and implementation notes for Solomon operator surfaces.

## Screenshot folder

Place screenshots in:

```text
docs/dashboard-reference/screenshots/
```

Recommended filenames:

```text
mission-center.png
solomon-operations-console.png
evidence-codegen.png
evidence-titan.png
evidence-fabrication.png
history.png
settings.png
```

## Navigation model

Solomon primary navigation:

- Home / Mission Center
- Decision Console
- Sanctum
- Settings / System & Profile

There are no separate engine-result dashboards. Titan, Blender, Godot, CodeGen,
Fabrication, DIMOS, and connector engines execute behind Solomon; their live feeds
and committed results all render in the Decision Console Evidence Square. Voice
commands control the shared surface and the rest of Solomon.

## Home / Mission Center

Home is the operational source and reference knowledge workspace. It holds uploaded files, generated documents, research studies, CRM data, image files, video files, PDFs, spreadsheets, code, CAD or design files, operational records, and other reference material Solomon can search or reason over.

Future local architecture may use three per-user local PostgreSQL stores:

1. Source Library DB for files, media, generated documents, imported datasets, and source metadata.
2. Knowledge Index DB for extracted text, summaries, embeddings, entities, citations, source maps, and retrieval metadata.
3. Operational Memory DB for CRM records, missions, decisions, user-specific context, and operational history.

## Solomon / Operations Console

The Solomon tab is the main operations and decision command center. It uses the decision-console visual reference, including mission focus, current mission, recent decisions, real-time insights, mission health, quick access, and voice-first decision input.

## CodeGen output

CodeGen may retain internal editing tools, but its visible runtime result appears in the Decision Console Evidence Square: file tree, architecture blocks, code preview, test results, deployment state, and Project Twin context when available.

## Titan

Titan is an internal coordinator for visual and world-building engines. Scenes, live render progress, manipulatable visuals, and committed media appear in the Decision Console Evidence Square. Any unproven output remains labeled as preview, draft, or planning only.

## Fabrication

Fabrication is an internal physical-product and manufacturing-preparation engine. Its part plans, assemblies, BOMs, tolerances, DFM evidence, routing plans, supplier/material notes, and Design Twin output appear in the shared Evidence Square. Manufacturing readiness must not be claimed unless backend evidence proves it.

## History

History is the memory, audit, and revisit surface for conversations, missions, decisions, projects, evidence, CodeGen, Fabrication, Titan, and linked source material. Search, filters, selected detail panels, sources, actions, links, and metadata should use real session or audit data when available.

## Settings

Settings is the system, profile, runtime, connection, and preference control center. Connector, health, device, storage, network, and provider states must be proven by runtime data or shown as unavailable.

## Implementation rules

- Use screenshots as visual references and this Markdown as the implementation source of truth.
- Keep the dark Solomon command-center frame, left rail, right rail where useful, bottom input bar, and footer consistent.
- Keep runtime-backed surfaces wired and functional.
- Use polished empty states when data is unavailable.
- Do not hardcode live success states without backend or runtime proof.

## Evidence correction

The uploaded Evidence Dashboard image is not an accurate product target.

Evidence is not a standalone primary dashboard by default. Evidence is a representation inside the Solomon / Operations Console and supports the current mission, decision, or question.

Evidence should be presented in the Solomon console as:
- evidence/source cards
- verified, unverified, disputed, or unsupported states
- linked source objects
- citations or source anchors
- confidence/truth-code indicators
- short summaries Solomon can read aloud
- links back to source files in Mission Center
- links back to the relevant History item/session

Solomon should be able to read, summarize, and explain evidence to the user during the decision flow.

Do not implement Evidence as a separate primary nav item unless the operator explicitly reintroduces it later.
Do not use the uploaded Evidence Dashboard image as a layout target.
Use it only as a rough reminder that evidence needs visual representation inside the Solomon / Operations Console.
