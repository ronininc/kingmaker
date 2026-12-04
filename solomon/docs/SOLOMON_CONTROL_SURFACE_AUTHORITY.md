# Solomon Control-Surface Authority (WP1, contract cs-v2)

One server-side authority decides **who** is speaking or typing, **how risky** a concrete action is,
and **whether** it may run. Every voice-, UI-, agent- or MCP-initiated side effect passes through it.

- Code: `server/src/runtime/control-surface/authority/` (principal verifier, effect model, broker,
  tool gate, arming, rate limits, audit, events, local-process guard, registration).
- Frozen shared contract: `server/src/runtime/control-surface/contracts.ts` (cs-v2, sha256
  `fb4a2869…3a77`, never edited during the build).
- HTTP: `/api/control/*` (`server/src/routes/control-surface.ts`) and
  `POST /api/comms/acks/release-proposal`.
- Proofs: `tests/control-surface-authority`, `tests/local-process-guard`, `tests/comms-release-binding`,
  `tests/pursue-auth` (plus the retrofitted `voice-engine-dispatch`, `credential-login-voice-command`,
  `pursue-route`).

## Risk tiers (raise-only)

| Tier | Meaning | Examples | What it takes |
|---|---|---|---|
| READ | No side effect | list apps; a public snapshot | Auto. A **private** read (screen, email, goals) needs `canAuthorize`. |
| GREEN | Local and reversible | open/focus an app, scroll, media, volume, open a URL, type a one-line draft | Proposed; the owner's own grammar command is its own approval (FD-2). |
| YELLOW | External write, or local and not undoable | send, post, submit, click an unknown control, quit, menu item, hotkey, MCP write | Proposed; "yes, go ahead" or the on-screen Confirm. |
| RED | Destructive or high impact | delete, erase, wipe, empty trash, uninstall, overwrite, system/security settings, 5+ recipients, any YELLOW argument taken from untrusted text | Proposed with a two-word challenge ("confirm amber river"), spoken or typed. TTL 45 s. |
| PROHIBITED | Never performed | passwords/secure fields, one-time codes, card numbers (incl. any Luhn-valid 13-19 digit run), CAPTCHA, OAuth consent, sign-up, accepting terms, pay/pays/paying/payment/paid, purchase, buy now, checkout, place/complete/submit/confirm order|purchase|payment, order now, transfer/wire/withdraw, a control labelled buy/subscribe/donate, `movesMoney` tools | Refused with a hand-off line. Solomon drives up to that step and stops (FD-3). |

The **EffectModel** returns `max(descriptor floor, provider classifyCall hint, lexical rules)`. It
never lowers a tier. Lexical rules match on word boundaries over the tool id, target label, app name,
URL, typed text and stringified args. A newline in typed text, `externalWrite`, or more than one
recipient raises to YELLOW; arguments from untrusted text raise one step (GREEN→YELLOW,
YELLOW+→RED). Bare "buy", "subscribe" and "donate" are PROHIBITED when they name the control being
actuated (tool id, target label, `label`/`name`/`button` args, menu path) — not in free typed text, so
"buy oat milk" typed into Notes stays GREEN. The provider-observed context and the caller's context are
merged raise-only: flags are OR'd, recipients take the max, and a secure target role from either side
wins (the caller can add risk facts, never erase the provider's). Before matching, text is NFKD-decomposed,
combining marks and invisible/format characters (`\p{Cf}`: zero-width space/joiners, soft hyphen, bidi
controls) are stripped, and Cyrillic/Greek/Latin-extended lookalike letters are folded onto their Latin
skeleton, so 'Pаy Now' (Cyrillic а), 'Pa<ZWSP>y' and 'Checkοut' (Greek ο) still hit the lexicon. A word that
mixes Latin with another script is a homoglyph disguise and raises one step like untrusted args
(`mixed_script_label`); a whole word in one script (a Russian label) is not flagged. `EFFECT_FIXTURES`
(75 rows) is the proof corpus.

## Principals

| Kind | How it is established | May propose | May authorize (confirm, command non-READ, private READ, re-arm) |
|---|---|---|---|
| `owner_voice` | A fresh (≤15 s, ≤2 s future skew), HMAC-valid `solvox2` attestation bound to the **raw** `body.userText`, unconsumed decision id, `ownerMatch` + `reason=owner_match`, similarity ≥ threshold, speech ≥ `SOLOMON_OWNER_MIN_SPEECH_MS` (700), not captured during narration, PAD ≠ FAIL, no playback overlap | yes | yes (each decision commits once) |
| `operator_typed` | Text/UI request carrying the per-launch `x-solomon-desktop-nonce` from a **direct** local peer (loopback, no relay header); or a real bearer session (never the sovereign auto-session) with role ROOT/OWNER/ADMIN/OPERATOR — **only while the sovereign loopback auto-session is off** (hosted, `SOLOMON_REQUIRE_LOGIN=1`); or dev-loopback mode | yes | yes (the on-screen Confirm, FD-4) |
| `unverified_voice` | Voice mode or an attestation header that fails any check (reason recorded: `no_attestation`, `bad_mac`, `stale`, `transcript_mismatch`, `replayed`, `too_short`, `owner_mismatch`, …) | no | no |
| `local_process` | A direct local caller with no nonce and no bearer session (scripts, child processes, MCP servers) | yes — spoken as "A local program is asking me to: …" | no |
| `external_agent` | Reserved (propose-only) | yes (prefixed) | no |
| `none` | Anything else (e.g. a relayed/remote caller with nothing) | no | no |

A voice request is **never** elevated by the nonce: rule (a) (voice) is evaluated before rule (b).
`Principal.enforced` is true iff `SOLOMON_VOICE_ATTESTATION_KEY` or `SOLOMON_DESKTOP_CONTROL_NONCE` is
set, or `SOLOMON_CS_ENFORCE=1`. The desktop always sets both, so the shipped product always enforces.
Legacy commit points use `mayCommitLegacy`: no principal context or enforcement off keeps legacy
behaviour; otherwise `canAuthorize`. The new broker/gate paths **always** require `canAuthorize`.

## Policy (broker.propose, in order)

1. Disarmed and tier ≠ READ → REFUSED.
2. PROHIBITED → REFUSED with the hand-off line.
3. Per-tenant token buckets: non-READ 10/min, RED 3/10 min, READ 60/min. **A trip disarms the tenant**
   and writes a `control_surface.rate_limited` ledger row.
4. READ: public → AUTO(`read`); private → AUTO if `canAuthorize`, else NEEDS_OWNER. An owner-voice private
   READ spends the utterance's decision (the same turn may make follow-on reads; a re-sent token cannot).
5. `local_process`/`external_agent` → PROPOSED with the prefix (never AUTO).
6. A requester that fails `canAuthorize` → NEEDS_OWNER ("I can only do that for my owner's verified
   voice. Say it again, or type it.").
7. GREEN + `plannerSource='grammar'` + no untrusted inputs + `SOLOMON_CS_DIRECT_COMMAND_APPROVAL≠0` →
   AUTO(`direct_command`). The owner decision is consumed; the SAME turn's principal object may reuse it
   for its follow-on calls for ≤135 s. The reuse is keyed by principal identity, never by decisionId: a
   second request carrying the same token (even one verified before the first spent it) gets NEEDS_OWNER.
8. Otherwise PROPOSED: TTL 60 s (RED 45 s, cap 120 s); RED gets a two-word challenge from a fixed
   64-word list (never a word in the summary); one PENDING per conversation (a newer one SUPERSEDES — except
   that a local program's / external agent's proposal never supersedes one an owner/operator asked for);
   the summary is sanitized so it never parses as a reply or carries a reply phrase.

**resolveReply** targets the newest PENDING in the conversation, else the single PENDING for
tenant+user; more than one → AMBIGUOUS and nothing runs. Only proposals whose prompt the owner could have
heard are candidates: requested by an owner/operator (a local program's or external agent's prompt goes
back only to that caller, so its proposal is confirmable only by the on-screen click), and — for owner
voice — created no later than the attested utterance's `capturedAt`. A confirmation therefore never lands
on a proposal the owner did not hear. The redacted proposal view that non-operators get over
`GET /proposals` and SSE omits `conversationId`, and the `?conversationId=` filter is operator-only. NEGATE cancels (anyone). AFFIRM/CHALLENGE needs
`canAuthorize`, an unconsumed owner decision, the challenge for RED, an unexpired proposal and an armed
tenant. The commit appends the `confirmed` ledger row **first** (failure → AUDIT_UNAVAILABLE, nothing
runs), mints a single-use 30 s approval bound to `{proposalId, toolId, argsHash}`, runs the origin's
continuation exactly once under a 120 s AbortSignal that a disarm also aborts, then records the outcome.

**confirmById** (the UI click) needs `operator_typed`; RED also needs the typed challenge.

**ToolGate.execute** is the only path to `provider.execute`: it recomputes the verdict (PROHIBITED →
REFUSED; a verdict above the approval's tier → REFUSED), consumes the approval for non-READ and private
READ calls (null/mismatched/expired/reused → REFUSED with zero provider calls), validates args against
the tool's JSON schema, executes under a disarm-abortable signal, then audits `tool.executed`.

**Kill switch**: per tenant (`cs_arming`), default ARMED. Anyone may disarm (the keyword, a turn, the
hotkey/tray/UI, `POST /api/control/disarm` from any local caller): every PENDING proposal is cancelled,
unused approvals are voided, running continuations are aborted and every provider's `shutdown()` is
called. Re-arming needs `canAuthorize`.

**Autonomy graduation**: the spine only **records** (`ensureClass` with the verdict's safety profile;
`recordConfirmedSuccess` for EXECUTED **and verified** outcomes). No AUTO decision is taken from it in
this build — the Amendment V accuracy gate is not built.

**Ledger** (`recordType 'ACTION'`, hash-chained per tenant): `requestPayload {kind:'control_surface.<event>',
proposalId, approvalId, toolId, argsHash, tier, origin, principalKind, principalReason, decisionId,
transcriptSha256, preview}`, `responsePayload {status, reason, verified}`. One row per transition; every
string ≤ 80 chars; previews are masked; never raw transcripts, audio or embeddings.

**Boot**: PENDING proposals never survive a restart (marked EXPIRED; a CONFIRMED row mid-run is marked
FAILED); unused approvals are voided.

## Local-process mutation guard

Active iff `SOLOMON_DESKTOP_CONTROL_NONCE` is set or `SOLOMON_CS_LOCAL_GUARD=1`. Every non-GET/HEAD/
OPTIONS request under `GUARDED_MUTATION_PREFIXES` (contract) or WP1's `EXTRA_GUARDED_PREFIXES`
(`/api/connector-capability-readiness`, `/api/skill-reverse-engineering`, `/api/mission-runtime-events`,
`/api/mission-action-ledger`, `/api/key-handoff` except `/shell/*`, `/api/spatial`, `/api/upload`,
`/api/paid-media-audit`, `/api/fabrication`, `/api/codegen`, `/api/media-direction`) needs
`operator_typed`; otherwise `403 {ok:false, error:'operator_principal_required'}` and a
`control_surface.guard_refused` row (one per path per minute). Paths are decoded and lowercased before
matching. `/api/control/disarm` and proposal cancel are always open. The guard is inserted in
`server/src/index.ts` immediately before the `/api/health` mount. `guard-waivers.ts` lists the routers
that read a confirmation flag but are not covered (currently none). `merchant-ops` mounts in the
pre-auth block above that line, so `index.ts` also mounts `app.use('/api/merchant-ops',
localProcessMutationGuard)` immediately before it (LPG-04). `tests/local-process-guard` LPG-02 fails on
any unlisted unguarded reader.

## Retrofitted legacy commit points

- **pending-intent**: the contract grammar; NEGATE cancels; AFFIRM executes only when
  `mayCommitLegacy(currentTurnPrincipal())` **and**, for owner voice, the attestation decision is spent
  once through the registered verifier (`claimLegacyCommit`; no verifier → fail closed), otherwise NONE
  **without consuming** (the WP5 interceptor speaks the NEEDS_OWNER line). 'ok', 'okay', 'sure', 'go', 'sounds good' no longer execute.
- **credential login**: vault credential injection (CONFIRMED) needs `claimLegacyCommit` (as above); otherwise "I only
  sign in for my owner's verified voice or a typed confirmation." and the proposal stays standing.
- **comms ack release**: `POST /api/comms/acks/release-proposal` proposes releasing a manifest
  (`count`, masked recipients, `manifestHash = sha256(canonicalJson(sorted ids + recipients + bodies))`),
  YELLOW, or RED for 5+ recipients or any group thread. The `comms-release` continuation recomputes the
  hash and releases only on an exact match ("The queue changed since you approved it; nothing was
  sent."), recording the confirming principal as approver. The legacy `{operatorConfirmed:true}` release
  answers `409 use_release_proposal` when enforced, with `data.fallback` naming the propose and confirm
  endpoints. **WP8 dependency:** the app's "send the acks" button (`app/src/lib/api.ts` releaseCommsAcks)
  still posts the legacy release, so in the desktop build there is no UI path to release acks until the
  WP8 operator console moves it to the proposal flow. `SOLOMON_DEVICE_SEND_ENABLED` is still required.
- **/api/pursue**: ROOT/OPERATOR only; tenant/user from the session (a differing body tenant → 403);
  with `execute:true` every READY hop is proposed through the broker (origin `pursue`) and the
  continuation runs only that hop, then proposes the next; no broker → 503. `IRREVERSIBLE_RX` adds
  wipe/erase/format/purge/destroy/drop; `MONEY_NEVER_AUTO` is kept (money-gated hops propose at RED), and
  a single `confirmed:true` no longer releases a gated pursuit.

## Environment flags

| Flag | Set by | Effect |
|---|---|---|
| `SOLOMON_VOICE_ATTESTATION_KEY` | desktop main, per launch (64 hex, never logged) | Verifies `solvox2` tokens; turns enforcement on |
| `SOLOMON_DESKTOP_CONTROL_NONCE` | desktop main, per launch (64 hex, never logged) | operator_typed proof; turns enforcement and the guard on |
| `SOLOMON_CS_ENFORCE=1` | tests/dev | Forces principal enforcement |
| `SOLOMON_CS_LOCAL_GUARD=1` | tests/dev | Forces the local-process guard on |
| `SOLOMON_CS_DEV_LOOPBACK_UI=1` | dev only (never the desktop) | Loopback text = operator_typed, warned on every use |
| `SOLOMON_CS_DIRECT_COMMAND_APPROVAL=0` | operator | Doctrine-strict: every non-READ call is proposed |
| `SOLOMON_OWNER_MIN_SPEECH_MS` | operator | Minimum owner speech (default 700 ms) |
| `SOLOMON_AUTONOMY_GRADUATION_STORE` | operator | Autonomy store path (default: the runtime SQLite dir) |
| `SOLOMON_DEVICE_SEND_ENABLED=true` | operator | Still required for any real ack send |
| `SOLOMON_MONEY_POLICY` | operator (Sol Ghost) | `prohibited` (default; any other value) keeps FD-3 byte-for-byte. `spoken-second-confirm` makes money actions a money tier (see below) |

## Money policy (`SOLOMON_MONEY_POLICY=spoken-second-confirm`, Sol Ghost)

The operator's Sol Ghost policy: "voice authority is for actions, except money, which requires a secondary
voice confirmation." He chose it knowing anyone in the room who can produce an `owner_voice` turn could
use it. Module: `authority/money-policy.ts`.

- **Tier.** Money ACTIONS (`movesMoney` descriptors and the money-action lexicon: pay, purchase, buy,
  buy now, checkout, place/complete order, order now, send money, transfer, wire, withdraw, donate,
  subscribe) become RED with a `money` marker instead of PROHIBITED. Credentials and secrets stay
  PROHIBITED (card numbers, Luhn runs, CVV, passwords/passcodes, one-time/verification codes, 2FA,
  CAPTCHA, OAuth / "sign in with", sign up, create account, accept terms), and so does a money label that
  matches only after folding a homoglyph, invisible character, accent or fullwidth form.
- **Facts.** The proposal must bind an amount and a payee from the tool args, the evidence label
  (`Pay $42.00`), caller-read page facts or page/AX labels (`Total: $42.00`, `Pay to: Acme`). Missing or
  conflicting → REFUSED "I can't see the amount and who it goes to, so I won't do it." Never guessed.
- **Flow.** Proposal (says action, amount, payee; requester must pass `canAuthorize`, a local program or
  MCP client is refused) → the owner's yes (`owner_voice` or `operator_typed`; a yes alone runs nothing) →
  "Say: confirm payment of 42 dollars to Acme" → only an `owner_voice` utterance repeating the amount and
  payee, within 60 s of the yes, bound to the proposal's argsHash, with its own single-use decision,
  mints the approval (reason `money_confirmed`). A wrong amount or payee cancels the proposal.
- **Enforcement.** The ToolGate and `consumeApproval` refuse a money-tier call on any other approval
  (`money_second_confirmation_required`). The ghost-os actuator presses a pay/checkout control only by
  claiming that approval's one press (`broker.claimMoneyPress`); under the default policy it never does.
- **Ledger.** `control_surface.proposed` / `money_first_yes` / `confirmed` / `money_refused` rows carry
  `requestPayload.money`: amount, payee, and each step's principal, time, decision id, transcript hash and
  masked utterance (≤80 chars).

## Founder decisions (flagged, built in separate modules; README untouched)

- **FD-1** — Amend README Amendments IV/V from "identity personalizes only" to "an attested OWNER
  decision is required to commit". This build implements it in the authority modules; the README and
  `desktop/voice-registry.mjs` (routing only) are untouched and still need the founder's amendment.
- **FD-2** — A grammar-bound owner GREEN command is its own approval. Default ON;
  `SOLOMON_CS_DIRECT_COMMAND_APPROVAL=0` is doctrine-strict.
- **FD-3** — Money stays PROHIBITED: Solomon prepares, then hands off the final step. Exception, opt-in
  only: `SOLOMON_MONEY_POLICY=spoken-second-confirm` (Sol Ghost, see "Money policy" above).
- **FD-4** — An on-screen Confirm click (`operator_typed`) counts as approval alongside spoken approval.

## Honest limits

- The RED challenge defeats **replay and TV/recorded audio** (the words are random per proposal); it
  does **not** defeat a live impersonator who hears the prompt.
- Presentation-attack detection (PAD) is carried in the attestation but reports `UNAVAILABLE` until it
  is tuned on the Mac with real recordings; FAR/FRR thresholds likewise need the 8 GB M3.
- Owner verification is only as good as the desktop owner gate (WP6); with no attestation every voice
  turn is `unverified_voice` (fail closed) — voice then chats and reads public information only.
- A disarm calls `shutdown()` on every registered provider process-wide (providers are not per tenant).
- The guard protects HTTP mutations; code running inside the server process is governed by the broker
  and gate, not the guard.
- `index.ts` carries two guard lines, not one: the global line before `/api/health` and a prefix-scoped
  line before the pre-auth `merchant-ops` mount (without it any local process could POST
  `/api/merchant-ops/clover/apply {operatorConfirmed:true}` through the sovereign ROOT session).
- A stop (disarm or the 120 s bound) aborts the continuation's signal, but an engine step already
  executing (route-dispatch `execute()`) cannot be interrupted. The broker waits a short grace; if the
  step is still running it says it may still finish, keeps the proposal CONFIRMED, and records the real
  outcome when the step settles. It never reports a running step as stopped.
- **Bearer sessions are not operator proof in the sovereign desktop runtime.** While the sovereign loopback
  auto-session is active, every direct loopback peer is ROOT with no credentials, and `/api/auth` is
  mounted before the guard, so any local program can `POST /api/auth/accounts` an OPERATOR account, log in
  and present a real signed token. Rule (c) is therefore disabled in that runtime (from loopback, from a
  forged relay header and from the LAN address alike); only the per-launch desktop nonce proves the
  operator window (`tests/local-process-guard` LPG-03 reproduces the accounts→login→Bearer chain). Integrator
  follow-up: `/api/auth/accounts` (and `/api/auth/accounts/:id/status`) should sit behind the guard too, so a
  local program cannot create or re-enable accounts at all.
- The homoglyph fold covers the Cyrillic/Greek/Latin-extended lookalikes most used in spoofing plus the
  mixed-script signal; it is not the full Unicode confusables table (a label in an unmapped script that
  imitates a whole Latin word stays at its floor tier). The mixed-script raise can over-raise a legitimate
  mixed word (e.g. Latin + CJK in one token) by one step — that errs toward asking.
- Pursuit hops report the engine's own `executed` flag; no independent post-condition is observed, so
  they are recorded UNVERIFIED and never feed autonomy.

## Handoff: shared-file hunks outside WP1's owned files

- `server/src/index.ts`: the one guard line before `/api/health` and the `// [WP1]` block.
- `server/src/runtime/credential-login-turn.ts` (**not in WP1's ownedFiles** — needs the file owner's or
  the integrator's acceptance): one line, `if (confirm.status === 'NEEDS_OWNER') return { handled: true,
  spoken: confirm.spoken };`, so an unverified yes on the login lane is answered and never falls through to
  another handler. Without it the lane returns `handled:false` for that turn (nothing is injected either
  way: the confirmation lane itself refuses).
- `tests/run-all.ts`, `package.json`: suite entries.
