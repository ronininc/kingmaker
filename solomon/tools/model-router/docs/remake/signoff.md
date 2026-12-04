# Inspector trace, Tech Lead sign-off, activation record

## Inspector: does every step show its receipts?

Belt step 8 checks that each action the router takes traces through Intent → Evidence → Governance → Decision → Authorization → Audit.

| Action | Receipt | Where to see it |
|---|---|---|
| Install | `install` audit record (version, key backend) | `smr audit tail` |
| New provider (Robbie's tap) | `provider.approved` record; signed approval bound to host and key fingerprint | `approvals.json`, audit |
| New key (Robbie's tap) | `credential.approved` record (fingerprint only); hidden entry; vault ciphertext | audit, `smr key status` |
| Revocation | `provider.revoked` record; requests stop immediately (gate test: 403) | audit |
| Key handed to a forwarder | `credential.released` record (provider, fingerprint, host, forwarder pid, approval hash) — only after the supervisor verifies the signature | audit |
| Every routed request | `route.decision` with all five stages and their stage hashes, then `route.outcome` with EXECUTION: served by, attempts, failover hops, tokens, cost and its source, latency. The gate checks that every decision has an outcome. | audit |
| Failover | Attempts list each failed provider with reason (`quota_exhausted`, `rate_limited_long`, `transport`); the provider hold goes to `cooldowns.json` with its source (`retry-after`, `provider-body`, `router-default`) | audit, `smr failover status` |
| Live verification | `model.verified` record with per-check results; decision intent `verification` | audit, `models.verified.json` |
| Harness install and rollback | `harness.enabled` and `harness.rolled_back` records with pre-install and post sha256 | audit |
| Policy changes | `policy.failover`, `policy.budget`, `policy.price`, `caller_key.rotated` | audit |

**Fail-closed behaviour:**
- If the audit record cannot be written, the router refuses the request.
- If the hash chain is broken, the router will not start (`smr start` and router startup both check).
- If an approval is forged, the supervisor withholds the key.
- If a stored key is no longer the approved key, the request is denied (`credential_changed_since_approval`).

**Verdict:** the chain traces end to end. **One known gap:** native Codex relays are recorded, but their token usage is not metered. Their cost is the ChatGPT plan's, shown as `native-plan`.

## Tech Lead review

**Spec conformance (against `behavior-spec.md`)**
- R1–R8, C1–C6, K1, K3–K5, P1–P4, V1, V2 and F1–F5 are met. C7 (rollback) and K2 (key storage) are deliberately exceeded:
  - C7: rollback restores the exact pre-install bytes, not just strips the router's blocks.
  - K2: keys are encrypted at rest, not plaintext files.
- V3 (idle install) is replaced: before any approval, `smr start` serves nothing, and every request is denied by governance with the reason given.

**Security pass**
- Each process holds only what it needs: the router has no keys, each forwarder has one, the supervisor has the vault key and no listener.
- Loopback only; doctor proves the port is closed on other interfaces.
- Caller capability check is timing-safe; browser origins are refused.
- Forwarders: host allow-list, no redirects, no client headers except `anthropic-beta`.
- Redaction on every log line; the audit rejects records that look like they contain a credential.
- The registry rejects plain-http remote hosts, credentials embedded in URLs, and auth headers in the registry.
- Gate-tested: 0 sentinel bytes in any file, transcript, process environment or argv.

**License**
- codex-router is MIT. It is attributed in `NOTICE` with the full license text. No code or assets were copied.
- Third-party runtime dependencies: none.
- Test-only binaries (Codex CLI, Claude Code) are not vendored.

**Fixed during review**
- WebSocket hang
- Profile-file location
- `smr start` not returning
- Compaction failing the turn
- Verification exit code after a refresh failure
- Claude built-in tier names denied when Anthropic is not approved (now routed by task)
- Settings mode not pinning the tier variables
- Malformed JSON returning 500 instead of 400
- Doctor now warns when a dollar budget covers an unpriced model

**Rework list (open, none blocking)**

| # | Item | Why it is not done here |
|---|---|---|
| T1 | Exercise the macOS Keychain, libsecret and DPAPI key backends on real machines | This container has none of them (no `secret-tool`, not macOS or Windows). Only the passphrase backend is exercised. Doctor names the backend in use. |
| T2 | ChatGPT-login native relay against the real `chatgpt.com` backend | No ChatGPT login here. The API-key native path and the plan-limit failover are proven against a stand-in. |
| T3 | OS service units (launchd/systemd/Task Scheduler) for unattended start | Shipped CLI-first, as the brief allows. A passphrase-backend vault needs the passphrase at each `smr start`; keychain backends do not. |
| T4 | Audit segment rotation | About 2.7 KB per request; startup verification reads the whole file. This needs sealed segments within a few months of heavy use. |
| T5 | Periodic refresh of Codex's native catalog | Today it refreshes on `smr harness refresh codex`, `smr test-model` and `smr enable`. |
| T6 | Status panel | Deferred, as allowed. It must be a Machine-style surface built from `app/src/machine/*` (UI lock in `CLAUDE.md`). `GET /smr/<cap>/status` already provides the data. |

**Sign-off:** approved for activation on Robbie's machine. The approval is conditional on the activation checklist below passing `smr doctor` with 0 FAIL there.

## Activation record

| Step | Who | Status |
|---|---|---|
| Build merged to `main` | Robbie (PR review) | **pending** |
| `smr init` on his machine (picks Keychain / libsecret / DPAPI automatically) | Robbie | **pending — needs his tap** |
| `smr provider approve <id>` for each provider he already pays for | Robbie, typed at his terminal | **pending — needs his tap** |
| `smr key set <id>` for each (hidden entry, then type the id to approve the fingerprint) | Robbie | **pending — needs his tap** |
| `smr start`, `smr discover <id>`, `smr test-model <provider>/<model> --live --yes` | Robbie (spends a few cents of his own quota per model) | **pending** |
| `smr doctor` → 0 FAIL | Robbie | **pending** |
| `smr enable codex` / `smr enable claude-code`; restart Codex | Robbie | **pending** |
| Register on the CRM skill index (`ronininc/ronininc-crm`) | Needs repo access granted to an agent session, or Robbie | **pending — the access request was refused in this session**; the entry is ready in `crm-skill-entry.md` |

Nothing goes live without these taps. Every one of them lands in the audit chain on his machine.
