# Solomon S6 — Comms Send Gate Handoff (2026-08-06)

Factory line station **S6 (Comms / Governance)**. Self-contained new module. Trivial merge.

## What This Closes

The operator's LOCKED doctrine is the vocal `read → ask → format → confirm → send`
loop in which **Solomon never sends a message without an explicit, current operator
approval**. Sending is irreversible. This station builds the GATE and state machine
that enforces that rule, fail-closed. It does **not** send anything and touches no
transport — the real Gmail/SMS transport is wired and operator-approved separately,
and its obligation is to call `assertSendAllowed()` and refuse to move a byte if it
throws.

## Files (own ONLY these)

- `server/src/runtime/comms-send-gate.ts` — the propose → confirm → send state machine.
- `tests/comms-send-gate/run.ts` — `createResultsHarness` proof, 10/10 PASS.
- `package.json` — one appended script `test:comms-send-gate` (append-only; no other edits).

Did NOT touch `comms-triage.ts` / `comms-briefing.ts` (neither exists on this branch;
owned by the other comms station regardless) or any other station's files.

## The API

- `proposeReply({ conversationId, to, subject?, body, inReplyTo? }, now?)`
  → stores a pending draft keyed by `conversationId` (one per conversation; consumed
  once; **10-minute** expiry; `now` clock injectable). Returns
  `{ status:'PROPOSED', to, subject, preview, spoken }` — a read-back for TTS
  confirmation. **Throws `CommsSendGateError('EMPTY_FIELD')`** on empty `to` or `body`.
- `resolveSendConfirmation(conversationId, transcript, now?)`
  → `CONFIRMED` on an explicit affirmative (mints a single-use approval bound to the
  exact confirmed text, consumes the draft); `CANCELLED` on an explicit negative;
  `NONE` when the answer is neither a clean yes nor no (**draft left standing** — a
  hedge is not a yes); `EXPIRED` when the draft's window elapsed.
- `assertSendAllowed({ conversationId?, to, subject?, body, approvalId }, now?)`
  → **THROWS** unless a live confirmed approval exists whose `bodyHash` matches a hash
  of the EXACT `to + subject + body` being sent. Editing the body (or subject, or
  recipient) after confirmation changes the hash and **voids** the approval
  (`BODY_CHANGED` → re-confirm). **Consumes the approval on success** — single-use, so
  one confirmation authorises exactly one send. Also refuses `NO_LIVE_APPROVAL`,
  `APPROVAL_EXPIRED`, `CONVERSATION_MISMATCH`.
- `__resetSendGateForTests()` — clears all pending drafts and live approvals.

## Fail-Closed Design Notes

- Only an **explicit** affirmative confirms. An explicit "no" wins over an affirmative
  in the same breath ("no, send it" → NEGATIVE) — on a send gate the safe reading of a
  mixed signal is: do not send. Hedges / edit-requests ("yes but change the date") →
  AMBIGUOUS → not a confirmation. Empty transcript → AMBIGUOUS.
- Consent is bound to the exact message via a SHA-256 of `{to, subject, body}` (fixed
  key order), mirroring how `retired-purge-gate.ts` binds consent to an exact file list.
- Approvals carry their own 10-minute currency window, so a stale "yes" cannot send —
  the transport must re-ask.

## Proof (prove-own-edits)

- `cd server && npx tsc --noEmit` → **0 errors** (module confirmed present in the tsc
  file set via `--listFilesOnly`).
- Test file typechecks strict-clean in isolation → 0 errors.
- `tests/comms-send-gate/run.ts` → **SOLOMON COMMS SEND GATE: 10/10 PASSED | 0 FAILED**
  covering: unconfirmed send refused; empty to/body refused; propose→yes→send passes
  for the same body; edited body after confirmation refused (re-confirm); "no" cancels
  and send refused; approval single-use (second send refused); hedge leaves draft
  standing; proposal expiry; approval currency expiry; classifier fail-closed.
- Run: `npm run test:comms-send-gate` (needs `server/node_modules` installed; a fresh
  worktree has none — install server deps or run via a repo that has them).

## Merge

Two new files plus one appended `package.json` script line inserted at the top of
`scripts`. No existing lines modified. Trivial, conflict-free merge.
