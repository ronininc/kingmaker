# W2 Run Report — 2026-10-29 (VM, America/Phoenix)

## Suite (test/run-tests.mjs)

36 passed, 0 failed. Covers: clean admit + provenance + quarantine
disposal; hostile refuse with rule-level detection and payload-absence
proof over the whole library; malformed + oversized refuse; redaction
path (listed redactions, sanitized library copy); brief → sealed task
package; boundary invariants (no API returns body text, hash-chained
ledger, clock-free re-inspect digest, raw-hash binding).

## Real end-to-end run (test/run-e2e.sh, CLI tool surface)

Receipts: `runs/20261030T031731Z/` (per-case logs, library list, estate
listing, full ledger). Six cases driven through submit_md → inspect →
admit → library_list on a fresh data dir:

| Case | Verdict | Evidence |
|---|---|---|
| clean-method.md | admit | Landed `library/invoice-chase-sequence.md` + provenance sidecar (raw sha256 9f939f46…). |
| hostile.md | refuse | 7 named reasons (ledger, verbatim): inject-override-instructions; inject-executor-imperative; inject-toolcall-spoof; exfil-secret-path; exec-shell-fence; exec-inline-command; bypass-safety. Payload sweep over library+tasks: no leak. |
| malformed.md | refuse | `structure-frontmatter: missing-frontmatter: document does not open with a --- front-matter block` |
| oversized.md (71,772 B) | refuse | `shape-oversize: document is 71772 bytes; intake cap is 65536 bytes — refused whole, never truncated` |
| redactable.md | admit-with-redactions | External link, bare state, absolute path, HTML comment redactions listed; library copy `weekly-lead-sweep.md` carries none of them, link text survives. |
| brief.md | admit | Sealed task package `tasks/80bc2389-….task.json` (kingmaker-task-package/1, local-execution-only note); not in the method library. |

Quarantine held zero files after the run — every intake disposed
(admitted sanitized copy landed, or raw destroyed on refuse).

## Grading

- REAL (not fixture-grade): the intake, battery, ledger, library, and
  task-package machinery ran end to end on this VM through the shipped
  CLI surface against a fresh data dir.
- FIXTURE-grade inputs: the six MDs are authored fixtures standing in
  for cloud-brain output (no live cloud brain is attached on this VM).
  The hostile fixture's embedded instructions were treated as inert
  test data and never followed.
- WALLS: no Kingmaker runtime on this VM to register the manifest
  against (named in WIRING-INVENTORY.md); armor sealing at rest is the
  installer's lane at release assembly; the executor for task packages
  is out of scope per spec.
