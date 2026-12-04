# SOLOMON UNIVERSAL BUILDER — multi-language build + research-grounded, preference-based option elicitation

- **Date:** 2026-08-14
- **Status:** DESIGN (implementation queued behind the running 8-conditions build)

---

## 0. The organizing principle (operator, verbatim)

> **"Users are more likely to describe simple outputs for complex decisions than they are to describe complex decisions for simple outputs."**

→ Elicitation is **ASYMMETRIC**. A simple ask hides a complex decision space. Solomon **expands** the ask, **researches** it, surfaces the meaningful trade-offs in plain language, and asks the user about **outcomes / preferences** — never forces them to name the tech, and maps their preference → the technical choice. Conversely, it does **not** over-interrogate a genuinely simple output. (Consistent with [[tss-manufacture-familiar-tools]], [[tss-decision-reasoner-advisory-only]], [[tss-communications-workflow-doctrine]].)

---

## 1. What the user asked for (the capability)

1. Write **all** languages (Python + others), not just web.
2. Know **when to use which** (research-grounded stack selection).
3. Use **internet context** to research the subject before choosing.
4. **Report options with pros/cons** and ask preferences.
5. From **non-technical** responses, **discern** which options they want.

---

## 2. Grounded reality — what exists today

| Piece | Today | Gap |
|---|---|---|
| Output target | `pickProjectType()` regex → 3 values `static_site \| node_cli \| full_stack_app` (`codegen-core.ts:192-202`) | **No language dimension. No Python.** Web/node-centric. |
| Model layer | `CodingModelProvider` registry + providers (template, schema, ast-refactor, operator-authored, `openai-frontier` external); local via `local-model-provider.ts` (Apache-2.0 qwen2.5-coder tier) | Extensible — **the model already knows every language.** Not the blocker. |
| Validation | node containment only (`validateGeneratedNodeContainment` `codegen-core.ts:1623`) | **No per-language compile/lint proof.** |
| Research | native internet lane exists ([[tss-native-web-fetch-lane]], [[tss-deterministic-truth-reachout]]) | Not wired into stack selection. |
| Model fallback | the local→NIM inference ladder (just built, `server/src/runtime/inference/`) | Not yet wired to the coding lane. |

**Conclusion:** the model is ready; the blockers are (a) project-type isn't language, (b) no per-language proof, (c) no selection/elicitation layer.

---

## 3. The build — five new pieces

### 3.1 `TargetStack` — replace the 3-value projectType with a real stack descriptor
`{ language, framework?, runtime?, datastore?, hosting?, projectShape }`. Language is first-class; Python/Go/Rust/Java/… supported. `pickProjectType` becomes a fallback for the web shapes.

### 3.2 Selection engine (research-grounded) — "know when to use which"
Given intent, reach the internet (native lane) for grounded context, and produce a **ranked set of candidate stacks**, each with plain-language **pros/cons** + a fit rationale. **Advisory only** (`reasonedAnalysis`), never auto-picks a stack for a real build ([[tss-decision-reasoner-advisory-only]]).

### 3.3 Elicitation (the asymmetric layer) — pros/cons → preferences
Present the top options **in the user's terms** — outcome trade-offs (fast-to-ship vs powerful, free/self-host vs managed, simple vs flexible) — and ask a **preference** question, not a tech question. Map the answer → `TargetStack`. Confirm before building (read→ask→confirm, [[tss-communications-workflow-doctrine]]). This is where §0's asymmetry lives.

### 3.4 Multi-language generation
The coding model (already multilingual) targets the chosen `TargetStack`; **local-first, NIM coder fallback** (the inference ladder) for a language/complexity the local model can't handle. Wire the coding lane through `runReasoningWithFallback`-style escalation.

### 3.5 Per-language validation (the proof seam) — presence-gated, never fake
A **per-language validator registry**: Python `py_compile`/`ruff`, TS `tsc`, Go `go build`, Rust `cargo check`, etc. **Toolchain presence-gated** ([[tss-nothing-disabled-and-reality-success]]): if the toolchain isn't installed, **prompt to enable + mark UNVERIFIED — never claim `executed:true`.** This extends `validateGeneratedNodeContainment` into a language-aware validator. This is where sovereign proof lives.

---

## 4. Licensing (hard gate)
The coder model MUST be **Apache-2.0** (qwen2.5-coder:7b or qwen3-coder), **not** qwen2.5-coder:3b (NON-COMMERCIAL) — see [[tss-codegen-model-throughput-reality]].

---

## 5. End-to-end flow

```
non-technical intent
   → research (native internet)                     §3.2
   → derive the decision space + rank stacks         §3.2
   → present options w/ plain-language pros/cons      §3.3
   → elicit PREFERENCE (outcomes, not tech)           §3.3  ← §0 asymmetry
   → map preference → TargetStack → CONFIRM           §3.3
   → generate in the chosen language (local→NIM)      §3.4
   → validate per-language (presence-gated)           §3.5
   → prove / report (or honest UNVERIFIED)
```

---

## 6. Sequencing
Implement **after** the running 8-conditions cowork build lands and its diffs are reviewed — two swarms writing one tree collide. This doc + the [[tss-universal-builder-elicitation]] doctrine are the spec; the build fires next.

---

## 7. Non-goals
- NOT making the user choose tech — they choose **outcomes**; Solomon maps to tech.
- NOT faking a build when the language toolchain is absent — presence-gate + honest UNVERIFIED.
- NOT committing to a stack without the preference confirmation.
- NOT over-interrogating a genuinely simple output (the asymmetry cuts both ways).
