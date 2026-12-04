# Assistant black-box integrity monitor

This is the **"your case"** half of Boundary 1 in the model-infection defense system — the part
that watches the *coding assistant* (Claude Code) rather than a model Solomon hosts.

It exists because of a hard, honest constraint:

> **No code can see inside the assistant's model weights.** The model is served over Anthropic's
> API. A server-side weight swap that kept the reported model id the same would be **invisible**
> to anything runnable here. That trust boundary belongs to Anthropic's infrastructure, not to us.

So this tool does the only truthful thing possible: it treats the assistant as a sealed appliance
and checks it **from the outside**.

## What it actually checks

| Signal | Detects | Blind to |
|---|---|---|
| **Identity surface** (`attest.mjs`) | a change in the reported model id, knowledge cutoff, tool/MCP roster, or platform between sessions | a weight swap that keeps the reported id the same |
| **Behavioral canary** (`CANARY.md`) | gross drift in answers to fixed, unchanging questions — the only external tell of a substituted or degraded model | subtle behavioral tampering that still answers the canaries correctly |

Neither is proof of a clean model. Together they are a **precautionary change-detector**, which is
exactly what was asked for: *"do state checks and inform me if anything unanticipated ever changes."*

## Usage

Each session, capture the assistant's observable facts into an attestation file, then check it:

```bash
node security/assistant-integrity/attest.mjs security/assistant-integrity/session-attestation.json
```

- **First run** locks the current surface as the trust-on-first-use baseline (`baseline.json`).
- **Later runs** print `VERIFIED` (exit 0) or `DRIFT` (exit 2) with the exact fields that changed.
- A drift is a prompt to **confirm the change was expected** (a model upgrade and tampering look
  identical from out here). If expected, re-lock: `node attest.mjs --relock <attestation.json>`.
- `attestations.log.jsonl` is an append-only audit trail of every run.

`baseline.json` is the honest limit made concrete: it attests *change from the lock forward*. It
cannot certify the assistant was untampered *before* the first lock.

## Relationship to Solomon's own Boundary 1

Solomon's in-runtime model integrity (`server/src/runtime/model-integrity.ts`) is the opposite
case: Solomon **owns** its model artifacts, so on a mismatch/unsafe artifact it does far more than
alert — it quarantines, statically scans, and feeds the signature into its self-hardening immune
memory. This tool can't do that to the assistant, because the assistant isn't ours to open. Same
boundary, honestly different powers.
