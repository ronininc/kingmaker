# Solomon Release Candidate Checklist

Date: 2026-08-02

## Source closure

- [x] Work performed on `flagship/close-and-prune`, never main.
- [x] Strict app build passes.
- [x] Server build passes.
- [x] Desktop assets build passes.
- [x] Exhaustive declared proof matrix executed.
- [x] Matrix has 0 FAIL.
- [x] CodeGen actual local-model proof passes 10/10 with 0 skipped.
- [x] Game-world, Open3D, Titan media, and Titan noir failures fixed and rerun.
- [x] `knip`, `ts-prune`, and `depcheck` executed.
- [x] Three unused dependencies removed with builds/proofs still green.
- [x] Generated proof/runtime artifacts excluded from the commit.
- [x] README and release documents synced to current evidence.

## Deferred acceptance

- [x] Authorized private macOS packaged-app launch and automated customer-zero runtime proof.
- [ ] Physical microphone/wake/barge-in proof.
- [ ] Live connector identities and credential-backed integration proof.
- [ ] Production recovery and bounded soak proof.
- [ ] Windows installer/release verification.
- [ ] Current public release artifact.
- [ ] Corrected Cloudflare preview and explicit deployment approval.

## Gate

Source-tree recommendation: GO for review.

Private packaged runtime: GO. Physical voice acceptance remains pending the supervised microphone session.

Public release: HOLD.
