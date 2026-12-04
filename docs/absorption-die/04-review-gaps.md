# Step 7 — Review gaps: what DIE's own tracker says is unsolved

Method: GitHub API, `horsicq/Detect-It-Easy` open issues, sorted by comment
count, fetched 2026-10-29 — 32 open issues returned. Below are the ones that
intersect this remake's scope, with the fix the remake carries (or the
honest non-fix). Counts are the API's, not estimates.

| Issue | State of the problem | In the remake |
|---|---|---|
| **#348** (bug, 7 comments) "Different results between GUI DiE and CLI diec" — the same file identifies differently depending on which surface scans it. | Open. Root cause class: two surfaces, two scan paths, drifting databases. | **Fixed by construction.** One engine (`identifyBinary`), one code path; the tool result is the engine result. There is no second surface to disagree. QA's parity run compares against the engine only. |
| **#149** (enhancement, 4 comments) "Analyze in-memory file" — DIE can only scan a file on disk; callers holding bytes must write them out first. | Open for years. | **Fixed in scope.** The engine's input is an in-memory `Buffer`; the filesystem exists only in the tool dispatch. REA intake (or any in-process caller) can identify bytes it already holds. |
| **#318** (bug, 5 comments) "False detection of Squirrel_installer" — a signature fired on a file it didn't describe. | Open. | **Mitigated, honestly not "fixed".** A false positive is a database-quality risk in any signature tool, this one included. The remake's controls: every detection carries its `basis` (the exact in-file evidence) and a `confidence` class, and entropy alone can never mint a packer claim — so a wrong claim arrives with the evidence needed to see that it's wrong. The scoped signature set (corpus formats + UPX) also shrinks the false-positive surface vs DIE's full database. |
| **#222** (enhancement, 5 comments) "add file version detection for electron based app" — DIE doesn't surface Electron app versions. | Open. Lane-relevant (REA's targets are Electron apps) — but **out of this test's scope**: the belt test is the identification core (format/compiler/linker/packer). Recorded as the first candidate extension if the owner activates the tool; not built here, not claimed. |
| **#236** (5 comments) directory scan with a filetype filter. | Open. | **Not fixed — by design.** The intake contract is one file per call; batching is the caller's loop. A directory mode would widen the boundary entry (Step 6) beyond what this test was authorized to wire. |

Everything else in the 32 (Defender flagging the Windows portable build,
#346; signature requests for individual packers, e.g. #356 BitMono; typo
reports in individual `.sg` rules, e.g. #315) is either platform packaging
or per-signature database work — the class of problem a scoped, authored
signature set does not inherit.
