# CodeGen language baseline

September 13, 2026. Scope: the governed creation workflow in `server/src/runtime/codegen-core.ts`, not every possible editor/tool integration in the repository.

The creation contract currently declares exactly three project shapes: `static_site`, `node_cli`, and `full_stack_app` (`contracts/types.ts:2586`). This is not an all-language project system. The generic coding provider's ability to return text/files is separate from compiling, containing and proving the requested program.

| Language / output | What this execution establishes | Still required |
|---|---|---|
| HTML/CSS/JavaScript static website | Existing static scaffold and Chromium interaction checks passed | Held-out design briefs, human visual review, accessibility, other browsers, real deployment |
| JavaScript / Node CLI | Deterministic baseline passed. `qwen3:1.7b` generated one CLI and its independent run printed the correct ten Fibonacci numbers | Diverse file-processing/algorithm briefs, dependency handling, sustained correctness, real debugging and revisions |
| JavaScript full stack | Fixed scaffold passed its API, persistence, tests and launch check | Real database/authentication, migrations, backup/restore, held-out app requirements, deployment/security/load |
| TypeScript | The Solomon server itself passes `tsc --noEmit` | A generated TypeScript project's compile, behavior, dependencies and containment proof; server compilation is a different claim |
| Python | Interpreter exists; the handwritten robotics worker genuinely executed | Python project generation, dependency isolation, secure execution, behavior and repair tests |
| Go | Compiler path exists | Generated project, module resolution, compile/test/run, containment and repair |
| Rust | Cargo/rustc paths exist | Generated crate, dependency resolution, compile/test/run, containment and repair |
| Java | `/usr/bin/java` and `/usr/bin/javac` launcher paths exist | Verify a usable JDK first; then generated project, compile/test/run, dependencies and containment |
| C/C++ | Compiler launcher paths exist | Actual toolchain invocation, generated project, compile/link/run, memory-error tests and containment |

Do not count an installed command, a generic source-file response, or a JavaScript app explaining another language as proof that Solomon builds programs in that language. Every added language needs its own explicit project contract and independent acceptance before it can be claimed supported in this workflow.
