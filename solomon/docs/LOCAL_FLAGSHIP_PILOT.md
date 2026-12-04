# Local Flagship Pilot

Solomon now has one executable qualification gate for a real, local operator pilot.
The gate builds a fresh macOS artifact, validates a clean install and packaged runtime,
then starts an isolated copy of the actual application and proves the live loop.

## Qualify and open Solomon

From the repository root:

```bash
npm run solomon:pilot
```

That command performs the strict qualification and opens the exact artifact that
passed. Qualification uses an isolated `.test-runtime/` profile; it does not read,
replace, or reset the operator's normal Solomon data. After qualification, normal
launches can use:

```bash
npm run solomon:pilot:launch
```

The launcher fails closed if the packaged build changed after qualification.

## What the gate proves

- The current source builds into a real packaged PAID_CORE desktop runtime.
- The backend is reachable only on loopback and reports packaged build identity.
- Supported ROOT bootstrap and first-run onboarding reach `fully_activated`.
- An installed self-hosted Ollama model generates a live response.
- Operator-approved native internet retrieval creates an extracted, audited source proof.
- The governed conversation path returns a response, evidence packet, runtime trace,
  and tamper-evident audit receipt.
- A governed evaluation is persisted and remains readable after a clean runtime restart.
- ROOT authentication, onboarding state, build identity, and audit integrity survive restart.

The proof is written to
`.test-runtime/proofs/local-flagship-pilot-proof.json` with status
`LOCAL_FLAGSHIP_PILOT_PROOF_PASS`.

`npm run solomon:readiness -- --report-only` consumes that proof and reports
`LOCAL_FLAGSHIP_PILOT_READY` only when all live checks pass and its qualified
artifact build ID matches the current packaged build identity.

## Honest boundary

This qualifies Solomon for a loopback-only local flagship pilot. It does not qualify
Solomon for public SaaS, signed customer distribution, or notarized distribution, and
it does not authorize live financial writes. Those remain separate release,
processor, recovery, PCI, and sustained-load gates.

### Voice hardware check

Software proof can validate the voice pipeline and its fail-closed states, but it
cannot truthfully certify the operator's physical microphone, room acoustics, speech
recognition accuracy, barge-in, or speaker output. Perform the hardware checkpoint:

```bash
npm run solomon:voice-hardware-qa
```

Record that observation before calling voice ready for daily hands-free use.
