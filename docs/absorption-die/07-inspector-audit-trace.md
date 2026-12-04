# Step 6 — Inspector audit trace

Every belt step, traced through Intent → Evidence → Governance → Decision
→ Authorization → Audit. Anything that cannot show a receipt is flagged.

| Step | Intent | Evidence | Governance | Decision | Authorization | Audit |
|---|---|---|---|---|---|---|
| 0 Vet | Confirm DIE is what it claims and license-clean before it nears a build | LICENSE file read in full from a fresh clone (MIT, © 2012-2026 hors); GitHub API license field concurs; `db/` tree matches the README's architecture claims; rejected-tools register checked first (empty) | tool-vetting skill: license from the file, register first, claims vs code | ABSORB the capability via clean-room remake; DIE itself not vendored | Owner's absorption order (this run's tasking); vetting is the belt's own pre-step | `00-vet-verdict.md` |
| 1 Reverse engineer | Spec the identification capability from observed behavior only | DIE 3.21 `diec -j` over 10 files (lane corpus + own fixtures); raw JSON + medians in `~/workspace/rea-eval/die-oracle/observations/die-corpus.json`; no DIE source or signature scripts read for the spec | belt: observed behavior only, no decompiling, no copied assets | Spec = format/compiler/linker/packer/library answers, six behavior rules | Same order | `01-behavior-spec.md` |
| 2 Architect | Place the capability natively in K Office and wire it | brain-manifest seam read in `lib/brain-manifest.mjs` (Slice 2's named NOT WIRED); registry pattern read in `lib/tools.mjs` / `lib/register.mjs` | tool-wiring doctrine: registered in the same pass, inventory with no silent omissions | Engine in `lib/binary-identify.mjs`; tool in `COMPANION_TOOLS`; brain entry `binary:identify` defined in the home module | Same order (names this exact wiring requirement) | `02-architecture.md`; boundary in `06-boundary-and-capability-manifest.md` |
| 3 Designer | Fix the result shape consumers read | DIE's detection vocabulary (filetypes, detection types) from Step 1's observations | — | Record shape with a `basis` on every claim | Same order | `03-design-record.md` |
| 4 Builder | Implement natively, signatures authored, scoped to the corpus + UPX | Engine + tests in the tree; UPX/GCC fixtures built in-sandbox (gcc 13.3, UPX 5.3.0); Rich header decoded from the corpus DLL to verify the version anchor before authoring it | clean-room: public format specs + observed behavior; no DIE db consulted; per-signature attribution in the Tech Lead note | Signature set: ELF (.comment GCC/Clang, rustc/Go stamps, GLIBC versions, UPX banner), PE (linker version, Rich header, UPX sections), Mach-O (fat/thin structure, lipo) | Same order (scopes the signature set deliberately) | `lib/binary-identify.mjs`; `09-tech-lead-verdict.md` |
| 5 QA | Prove parity with measured numbers | 122/122 repo suite; parity harness `scripts/parity-binary-identify.mjs`; raw rows in `parity-results.json` | assemble-before-you-test: build completed + staged + frozen, then one test pass; two defects found → fixed → re-run, disclosed in the report | Format 10/10; detections 13/14 (the miss is DIE's "Unknown" pseudo-detection); latency better on all 10 | Same order | `05-sandbox-test-report.md` |
| 7 Entrepreneur | Mine the original's unsolved problems; fix what's in scope | GitHub API: 32 open issues, fetched 2026-10-29; five scope-relevant, itemized with counts | belt: counts honest, sources named | #348 and #149 fixed by construction; #318 mitigated (basis + confidence, entropy never mints a claim); #222 and #236 recorded as out of scope, not silently dropped | Same order | `04-review-gaps.md` |
| 8 Tech Lead | Conformance, parser security, component licenses | Test report + engine read-through; malformed-input tests green | copyleft would stop the run — none imported | PASS | Same order | `09-tech-lead-verdict.md` |
| 9 Deployer | Ship nothing past the owner's tap | This trace + the draft activation record | belt: deployer ships only behind the tap | **STOP.** Draft produced; activation not performed | Activation is the owner's decision — requested in the run report | `08-activation-record-draft.md` |

## Flags (cannot show full receipts — stated, not hidden)

1. **The host-side brain adoption is a seam, not a done wire.** This repo
   proves a signed manifest carrying `binary:identify` adopts and flips
   the inventory row (test evidence). Kingmaker publishing that manifest
   and the host TS `BRAIN_TOOL_MANIFEST` edit live in the host tree,
   which this run was forbidden to touch. Activation (08) names it as the
   owner's/host's act.
2. **The oracle lives outside this repo** (`~/workspace/rea-eval/die-oracle/`,
   with an ICU library shim assembled from Ubuntu pool packages). It is
   QA apparatus, reproducible from the DIE-engine 3.21 portable release;
   if the REA lane's folder is cleaned, the parity run needs the oracle
   re-fetched. The remake has no dependency on it.
3. **DIE's full-database breadth is not matched and was never the claim.**
   The remake covers the corpus formats + UPX by design (see the test
   report's coverage limits). Any future widening is a new signature
   pass under the same attribution discipline.
