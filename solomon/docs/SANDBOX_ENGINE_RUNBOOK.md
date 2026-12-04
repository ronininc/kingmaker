# Sandbox Engine Runbook

Solomon treats downloads, uploads, generated code, model extensions, and suspicious artifacts as untrusted until a bounded analysis loop produces acceptable evidence.

## Intake loop

1. Hash the original payload and retain it only in quarantine.
2. Deny network access and execute parsers or code with bounded CPU, memory, time, and filesystem scope.
3. Normalize media into a new payload and remove nonessential metadata; the original never becomes the trusted derivative.
4. Scan content, behavior, dependencies, archive expansion, and attempted escapes.
5. Record findings and either release the normalized derivative, repeat with stronger containment, escalate to Kingmaker, or destroy it on owner command.

## Trust boundary

Passing one scanner is not proof that arbitrary code is safe. Only the exact hashed derivative covered by the receipt can enter trusted state. Any mutation invalidates the receipt and returns the artifact to quarantine.

Digital-twin and simulation workloads use a separate sandbox instance so speculative or adversarial state cannot contaminate operational records. External publication, credential use, destructive actions, and reduced isolation require a visible risk explanation and explicit owner authorization.
