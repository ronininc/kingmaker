# LANE B — ML-KEM HYBRID SEAL SWAP: SWAP-REPORT

**Scope:** Phase 0 seal-specific deep-dive for the Kingmaker 4.4 convergence (BUILD-PLAN §0.1).
**Trees compared (both read-only for this lane):**

- MERGED (ships in 4.3 units): `~/workspace/kingmaker-engine-build/src-private/scripture-armor/armor.mjs` — 2,155 lines. Coordinator claim re-verified by this lane: `grep -c "ML-KEM|ml-kem"` on this file returns **0**.
- PUBLIC v2 LINE (v4 + v1.1.1 Gemini pass): `~/workspace/scripture-armor-v2/armor.mjs` — 2,509 lines, plus `test/run-tests-v4-pq.mjs` and `FORMAT.md`.

**Prototype:** `proto/cross-line-proto.mjs` (imports both lines, local only, no network) — **20/20 checks passed**; full output in `proto/proto-output.txt` and quoted in §5. The public line's own PQ battery was also run: **22/22, "ALL V4 PQ TESTS PASSED"** (quoted in §5). Throwaway prototype identities were deleted after the run; no real key material was touched.

---

## 0. VERDICT (one paragraph)

**`armor.mjs` itself is a wholesale-file fold; the seal swap as a whole is a surgical change.** The v2 `armor.mjs` is a strict export superset of the merged one (zero merged-only exports; v2 adds `FRAME_FIELDS_V4`, `pqAvailable`, `sasForBlock`, `outboxSummary`, and the store-integrity exports), and its PQ hunks are interleaved with the Gemini store-integrity hunks inside the same functions (`loadIdentity`, `loadAddressBook`), so cherry-picking "just the PQ bits" out of the file is the risky path, not the clean one. But the v4 seal **changes the argument shapes of the two core APIs** — `sealPlaintext` now refuses any recipient object that lacks `kem_pub`, and `unsealFileKey` now requires the full identity object (not a bare X25519 private key) for v4 frames — and the merged tree's consumers were written to the classical shapes: self-seals pass `{ seal_pub: … }` literals and opens pass `id.sealPriv`. Every one of those call sites throws under v2 code, in six files, and one subsystem (custody / threshold identity) cannot be fixed by an argument change at all because its reconstructed identity object carries no PQ material at all. Fold the file wholesale; patch the callers surgically; gate custody on OD-6.

---

## 1. SEAL / OPEN COMPARISON

### 1.1 Algorithms

| Layer | MERGED (classical, ships in 4.3) | PUBLIC v2 LINE (v4 hybrid) |
|---|---|---|
| Content AEAD | ChaCha20-Poly1305, random 32-byte file key, 12-byte nonce — `armor.mjs:169-180` | **Identical, unchanged** — `armor.mjs:327-338` (v2 line numbers hereafter) |
| File-key seal | Ephemeral X25519 ECDH only. `sealKeyToRecipient(fileKey, recipientSealPubX)`, HKDF-SHA256(ikm=shared, salt=ephPubRaw, info=`scripture-wrap/file-key/v1`, 32) — merged `:183-198` | **Hybrid X25519 + ML-KEM-768.** `sealKeyToRecipient(fileKey, peer)`; `crypto.encapsulate(pqPubKey(peer.kem_pub,'ml-kem-768'))`; HKDF-SHA256(ikm=`xShared‖kemShared`, salt=`ephPubRaw‖kemCt`, info=`scripture-wrap/file-key/v2`, 32) — v2 `:348-370`, esp. `:359-362` |
| Frame signature | Ed25519 only, `frame.sig` over `canonicalFrame + "\n" + sha256(body)` — merged `:365-372, :497` | **Dual Ed25519 + ML-DSA-65**, both over the same sign data: `frame.sig` and `frame.sig_pq` — v2 `:570-588, :718-720` |
| Content integrity | v3 keyed commitment (`commitFor`, HMAC keyed from file key) — merged `:332-336` | Identical, unchanged — v2 `:537-541` |
| Glyph skin | HKDF-permuted 256-glyph alphabet from `armor_seed` — merged `:243-284` | Identical, unchanged — v2 `:433-…` |
| Mesh-doc signatures (`signPayload`/`verifyPayload`) | Ed25519 only — merged `:402-427` | **Still Ed25519 only** — v2 `:618-643`; `MESH_DOC_FIELDS` identical in both. The v4 line did **not** PQ the mesh RPC layer (see §3.6) |
| Runtime floor | Node ≥ 22 (header comment merged `:3`; `package.json` engines `>=22`) | Node ≥ 24, **enforced in code**: `pqAvailable()` gate — v2 `:103-105, :181, :214, :352` |

### 1.2 Key derivation

- Classical: one ECDH secret → one HKDF, label `…/file-key/v1`, salt = ephemeral pub raw (merged `:190-191`).
- Hybrid: **concatenation combiner** — both shared secrets as IKM, both ephemeral artifacts as salt, new label `…/file-key/v2` (v2 `:360-362`). There is no path in v2 code that derives a v4 wrap key from the X25519 secret alone; breaking either scheme alone yields nothing (v2 comment `:340-347`, and FORMAT.md "The key seal").
- Unseal mirrors it and **branches on `frame.v`**: `v>=4` → hybrid HKDF/v2; else → classical HKDF/v1 (v2 `:387-397`). This branch is the entire backwards-compatibility mechanism for the key seal.

### 1.3 Frame format and version markers

- File header line: merged accepts/produces `SCRIPTURE-ARMOR v1|v2|v3` only and **produces v3 only** (`sealPlaintext` sets `v: PACKAGE_V3`, merged `:473`, header `:498`; `parseScriptureFile` throws on anything else, `:354-359`).
- v2 line accepts `v1|v2|v3|v4` and **produces v4 only** (`v: PACKAGE_V4`, v2 `:689`; header `SCRIPTURE-ARMOR v4`, `:721`; parse `:559-564`).
- New signed frame fields (`FRAME_FIELDS_V4`, v2 `:517-523`): `sender_mldsa_fp`, `sender_mldsa_pub` (after `sender_sign_pub`), `recipient_kem_fp` (after `recipient_seal_fp`), `kem_alg` (`"ML-KEM-768"`), `kem_ct` (1088-byte ML-KEM ciphertext, base64). `sig_pq` rides outside the canonical list, like `sig`. `canonicalFrame` dispatches on `frame.v>=4` first (v2 `:525-532`); the merged `canonicalFrame` has no V4 list, so a v4 frame fed to merged code loses its PQ fields from the signed data even before the header check is considered.
- Registry issuance shape is **unchanged**: `frameToIssuance` is byte-identical in both lines (merged `:772-799` ≡ v2 `:1014-1041`) — it records `recipient_seal_fp`/`sender_sign_fp`/`commit` digest and does **not** record `recipient_kem_fp`. Stored registries stay readable and return-matchable across the swap (see §3.1).
- Package size: for the prototype's 36-byte plaintext, v3 package = **948 chars**, v4 package = **9,675 chars** (**+8,727 chars**, almost all frame JSON: ML-DSA-65 SPKI pub + signature in DER/base64, plus `kem_ct`). Measured in the prototype run, §5.

### 1.4 Identity / key-material formats

| | MERGED | v2 LINE |
|---|---|---|
| `identity.json` fields | `seal_pub/seal_priv`, `sign_pub/sign_priv` (JWK x/d, base64url) — merged `:119-127` | Same, **plus** `kem_pub/kem_priv`, `mldsa_pub/mldsa_priv` (DER SPKI/PKCS8, base64) — v2 `:223-235` |
| `createIdentity` | X25519 + Ed25519 only — merged `:111-130` | Refuses on Node < 24 ("refusing to mint a classical-only identity", v2 `:214`); mints all four keypairs |
| `loadIdentity` | Pure read — merged `:96-109` | **Migrates in place and writes**: a pre-v4 identity gains PQ keys on first load, seal/sign keys and both fingerprints untouched (v2 `:177-194`); also verifies the Gemini HMAC store tag when present (v2 `:172-175`) and adds one when absent |
| Public block | `{v, seal_pub, sign_pub, label}` — merged `:132-135` | Same plus `kem_pub`/`mldsa_pub` when present — v2 `:241-246`; `parsePublicBlock` now validates PQ material as real ML-KEM-768 / ML-DSA-65 keys and refuses garbage (v2 `:262-272`) |
| Address book | Plain JSON, no integrity — merged `:154-163` | Entries may carry `kem_pub`/`mldsa_pub` (in the HMAC trust canonical, v2 `:282`); `cmdTrust` refuses a key change under an existing label, incl. PQ fields (v2 `:1365-1369`) |
| New fingerprints | — | `kemFp`, `mldsaFp` = SHA-256 of DER SPKI bytes — v2 `:207-208` |

Prototype-verified: migration preserves the seal fingerprint exactly (so trust relationships and registry entries keyed to it survive), §5 check 6.

### 1.5 Downgrade-refusal behaviour (the asymmetry that defines the swap)

**v4 refuses classical at every v4 boundary, and reads classical forever:**

1. *Seal side:* sealing to a peer with no `kem_pub` throws — "v4 never seals classical-only" (v2 `:348-351`). Runtime without ML-KEM throws rather than sealing (v2 `:352`).
2. *Open side, v4 frame:* missing `kem_ct` → `downgrade refused: v4 frame is missing its ML-KEM block` (v2 `:388`); bare X25519 key instead of identity → throws (v2 `:389`).
3. *Verify side, v4 frame:* missing/invalid `sig_pq` or `sender_mldsa_pub` → `verifyFrameSignature` returns false (v2 `:575-583`).
4. *Compat path:* v1–v3 frames open under v2 code through the explicit legacy branch (`frame.v>=4` else classical HKDF, v2 `:394-397`; bare-key argument still accepted **for legacy frames only**, v2 `:378-380`). FORMAT.md version policy states it as doctrine: "Every version remains readable forever… a v4 frame whose KEM block or ML-DSA signature is absent: absence is a downgrade, and a downgrade is a refusal, never a fallback."
5. *The merged line refuses v4 absolutely:* `parseScriptureFile` throws `missing SCRIPTURE-ARMOR v1/v2/v3 header` on a v4 package (prototype §5 check 12). There is no forward-compat path in the shipped line.
6. *Relabelling does not work:* a v4 frame relabelled `v=3` skips the dual-sig gate but still fails to open (canonical-field and HKDF-label mismatch) — prototype §5 check 19.

Note what v4 does **not** refuse: a v3 (fully classical) package is not a "downgrade" to the v2 code — it is a legacy package, verified under its own single Ed25519 signature and opened. Downgrade refusal in this design is *intra-version* (stripping parts of a v4 frame), not *inter-version*. Any 4.4 policy that wants v3 packages refused after a date is **new policy neither tree implements at the `armor.mjs` layer** (see §3.1 and OD flag F-1).

---

## 2. CALL-SITE INVENTORY (merged tree)

Grep scope per task: `src-private/scripture-armor/`, `src-private/lib/`, `src-private/surface/`, excluding the vendored harness copies (see §2.3). "Classical assumption" = a call pattern that is correct under merged `armor.mjs` and **throws or misbehaves under v2 `armor.mjs`**.

**Two corrections to the task's premise, from the grep:** `cell.mjs` does **not** consume `armor.mjs` at all (no import; it is the namespace/cell substrate — the daemon opens packages for cells), and `airlock.mjs` does **not** import `armor.mjs` either (it imports `./scan.mjs` only; classification in-process, sealing done by `vaultd`). Neither file needs a seal patch. `custody.mjs`, `vaultd.mjs`, the refit trio, and the engine trio do.

### 2.1 Seal-side (`sealPlaintext`) — recipient must carry `kem_pub`; sender must carry ML-DSA material

| # | Call site | API used | Classical assumption |
|---|---|---|---|
| S1 | `scripture-armor/armor.mjs:977` (scan-report seal, `prepareScan`) | `sealPlaintext(…, me, peer)` | Peer comes from address book; **breaks if the book entry is a stale pre-v4 block** (no `kem_pub`) |
| S2 | `scripture-armor/armor.mjs:1203-1204` (`cmdEnroll` descriptor + probe) | `sealPlaintext` ×2 | Same stale-book exposure as S1 |
| S3 | `scripture-armor/armor.mjs:1310` (`cmdWrap`) | `sealPlaintext` | Same; peer via `loadSenderAndPeer` from book |
| S4 | `scripture-armor/armor.mjs:1604, :1640` (`cmdWrapRepo` chunks + manifest) | `sealPlaintext` | Same stale-book exposure |
| S5 | `scripture-armor/armor.mjs:1980` (`cmdReseal`) | `sealPlaintext` | In merged code the recipient resolution predates PQ; v2's own reseal builds the self-peer explicitly as `{seal_pub, sign_pub, kem_pub, mldsa_pub}` (v2 `armor.mjs` ~`:2272`) — copy that pattern |
| S6 | `scripture-armor/vaultd.mjs:2180` (cell-egress seal to address-book peer) | `sealPlaintext(payload, id, peer)` | Peer = raw book entry; stale book → every cell egress seal throws |
| S7 | `scripture-armor/vaultd.mjs:2239` (scan-report self-seal) | `sealPlaintext(…, id, { seal_pub: id.seal_pub })` | **Hard break:** literal peer has no `kem_pub` → throws. v2's vaultd passes `id` itself (v2 `vaultd.mjs:2394`) |
| S8 | `scripture-armor/vaultd.mjs:2241` (airlock/quarantine seal) | `sealPlaintext(…, id, { seal_pub: id.seal_pub }, {scan})` | **Hard break**, same as S7 (v2 pattern: `id`, v2 `vaultd.mjs:2396`) |
| S9 | `scripture-armor/vaultd.mjs:2412` (wrap/ingest seal) | `sealPlaintext(bytes, id, { seal_pub: id.seal_pub }, …)` | **Hard break**, same (v2 pattern: `id`, `:2567`) |
| S10 | `scripture-armor/vaultd.mjs:2490` (delivery seal) | `sealPlaintext(payload, id, { seal_pub: id.seal_pub })` | **Hard break**, same (v2 pattern: `id`, `:2645`) |
| S11 | `scripture-armor/custody.mjs:153` (`splitIdentity` share packages) | `sealPlaintext(payload, vaultId, { seal_pub: c.id.seal_pub })` | **Hard break:** literal has no `kem_pub`. Fix shape exists (`c.id` is a full identity) but see §3.3 — the *sender* side also matters when `vaultId` is a reconstructed identity |
| S12 | `scripture-armor/custody.mjs:260` (`buildRecoveryLeg`) | `sealPlaintext(payload, vaultId, { seal_pub: vaultId.seal_pub })` | **Hard break**, same pattern → `vaultId` |
| S13 | `scripture-armor/refit-gates.mjs:242` (`deliverBundle`) | `sealPlaintext(bundleBytes, senderId, { seal_pub: deviceId.seal_pub })` | **Hard break** → full `deviceId` object (it is one; the literal discards its PQ fields) |
| S14 | `scripture-armor/refit-store.mjs:254` (`sealLogSegment`) | `sealPlaintext(bytes, me, { seal_pub: logId.seal_pub })` | **Hard break** → `logId`. Unpatched, sealed log segments stop being produced |
| S15 | `lib/armor-native.mjs:169` (`wrapEgress`) | `armor.sealPlaintext(buf, me, peer)`, peer = `parsePublicBlock(peerBlockText)` | Works **only if** the enrolled block is post-v4. Engine `peers.json` blocks enrolled pre-swap have no `kem_pub` → *all* egress to previously enrolled peers throws until re-enrollment (see §3.2) |
| S16 | Sender side, all of the above | `me` / `id` / `vaultId` as signer | v2 `sealPlaintext` signs with `me.mldsaPriv` and embeds `me.mldsa_pub/me.mldsaFp` (v2 `:698-699, :720`). Any sender object lacking ML-DSA material throws (prototype §5 check 17: `No key provided to sign`). `loadIdentity` results are fine post-migration; **`custody.reconstructIdentity` results are not** (§3.3) |

### 2.2 Open-side (`unsealFileKey` / `openSealedFile` / `verifyFrameSignature` / `parseScriptureFile`)

| # | Call site | API used | Classical assumption |
|---|---|---|---|
| O1 | `scripture-armor/armor.mjs:2094` (`cmdVerify` manifest open) | `unsealFileKey(me.sealPriv, mpkg.frame)` | **Hard break for v4 manifests:** bare key → throws. Fix: `unsealFileKey(me, …)` (v2's own verify does exactly this, v2 `:2448`) |
| O2 | `scripture-armor/vaultd.mjs:495` (`openPackage` — the daemon's one open op, shared by unwrap + cell materialization) | `unsealFileKey(id.sealPriv, frame)` | **Hard break for every v4 package presented to the daemon.** Fix: `unsealFileKey(id, …)` (v2 `vaultd.mjs:649`). Highest-blast-radius single line in the swap |
| O3 | `scripture-armor/custody.mjs:173` (`releaseShare`) | `unsealFileKey(custodianId.sealPriv, frame)` | **Hard break** once share packages are v4 (S11) → `custodianId` |
| O4 | `scripture-armor/refit-gates.mjs:260` (`openDeliveredBundle`) | `unsealFileKey(localId.sealPriv, frame)` | **Hard break** for v4 bundles (S13) → `localId` |
| O5 | `scripture-armor/refit-store.mjs:288` (`openSealedSegment`, used by `verifySealedLogs`) | `unsealFileKey(logId.sealPriv, parsed.frame)` | **Hard break** for v4 segments (S14) → `logId`; unpatched, log verification fails on every post-swap segment |
| O6 | `lib/armor-native.mjs:214` (`openInbound`) | `armor.unsealFileKey(me.sealPriv, frame)` | **Hard break** for v4 inbound → `me`. Note `openInbound`'s other checks (`recipient_seal_fp`, sender pin, expiry, `:183-213`) are version-agnostic and survive |
| O7 | All open sites | `verifyFrameSignature(frame, body)` (vaultd ×5, armor-native `:184`) | No call-site change needed — v2's implementation dual-verifies v4 frames internally (v2 `:570-588`) and single-verifies legacy. Behaviour change arrives free with the file fold |
| O8 | All parse sites | `parseScriptureFile` | No call-site change; v2's accepts v4. Merged sites left un-upgraded reject v4 (by design, §1.5.5) |
| O9 | `lib/armor-egress.mjs:87, :103` | Indirect: `wrapEgress` / `openInbound` from armor-native | No direct seal calls; inherits S15/O6 fixes. Its own `armor.loadIdentity`/`parsePublicBlock` uses (`:194-198`, sign-fp pinning) are unaffected |
| O10 | `surface/kernel/armor-bridge.mjs:68` | `armor.appendEstateEvent` only | **No seal/open use.** Unaffected by the swap |
| O11 | `scripture-armor/refit-estate.mjs`, `refit-net.mjs` | `signPayload`/`verifyPayload` only | No file-package seal use. `refit-net`'s Flow seal is its **own** X25519 ECDH (`refit-net.mjs:67, :104-108`), not `armor.mjs` — untouched by this swap (§3.6) |
| O12 | `scripture-armor/launch.mjs:23` | `loadIdentity/createIdentity/publicBlock` | No seal calls; behaviour changes arrive with the fold (migration on load; Node ≥ 24 gate on create) |

### 2.3 Tests and vendored copies in scope

- Merged batteries using the seal APIs directly: `test/run-tests.mjs`, `run-tests-refit.mjs`, `run-tests-v2-cell.mjs`, `run-tests-v2-phase4.mjs`, `run-tests-v2-scan.mjs`, `test/craft-helper.mjs`. Any of them that construct peers as `{seal_pub}` literals or open with bare keys will fail against v2 `armor.mjs` for the same reasons as §2.1/§2.2 — they must be audited with the same grep, not assumed green (BUILD-PLAN §0.1 acceptance requires these batteries re-run green on the converged tree).
- **Vendored duplicates:** `scripture-armor/harness/interop/guest-run-widening/` and `harness/two-endpoint/guest-bundle/` each contain a *complete second copy* of the armor tree plus an engine `armor-native.mjs` copy. If they are not regenerated from the converged tree, the harnesses will keep proving the **old** seal while appearing to prove the new one. Regenerate, never hand-patch (proof counts only in the shipping layout).
- All 16 checked-in fixture packages (`test/fixtures-cell/*.scripture`, incl. scan reports) are **v3** — they remain openable post-swap (§3.1) and need no re-issue for the open path, but any battery step that *re-seals* a fixture will emit v4 and change byte expectations.

---

## 3. COMPATIBILITY ANALYSIS

### 3.1 Stored packages sealed classically — SURVIVES, with one policy gap

- **Format level: safe.** v2 `armor.mjs` opens v1–v3 packages forever (legacy HKDF branch, single-sig verify). Prototype §5 checks 7–9: a genuine merged-line v3 package opens under v2 code with both the migrated full identity and a bare X25519 key, and its signature verifies. The public line's battery proves the same with a hand-built v3 package (22/22 run, §5).
- **Registry level: safe.** `frameToIssuance` is identical across lines (§1.3); `frameDigest`/`commit` semantics unchanged; a v3 issuance registered pre-swap return-matches post-swap. `vaultd.openPackage`'s commit/sha256 re-verification (merged `vaultd.mjs:494-507`) is version-agnostic.
- **Daemon-policy level: GAP (flag F-1).** The merged `vaultd` carries refit M.3: pre-v3 (v1/v2) frames are consumable only as explicit re-seal relays inside `refit.legacy_window_until`, and dead after it (merged `vaultd.mjs:982-999`). The v2-line `vaultd` has **no M.3 logic at all** (its "legacy" hits are store-tag migration only). And neither tree says whether **v3** — fully classical, and after the swap the *entire stored estate* — becomes a windowed legacy class. The fold must not silently (a) drop M.3, (b) extend the window to v3, or (c) leave v3 as a routine return forever, without that being a recorded decision. This is adjacent to **OD-1** (parked `legacy-plain` mode) — see §6.

### 3.2 Identity / key material / peer books — migration is sound; stale peer material is the break

- **Own identity: safe, with a write side-effect.** First `loadIdentity` under v2 code rewrites `identity.json` in place (adds PQ keys + integrity tag), preserving seal/sign fingerprints (prototype-verified). Consequences to verify at merge time: (i) anything that loads identity from a **read-only** location will now throw on the migration write; (ii) two processes loading concurrently around the first load race the rewrite; (iii) the Gemini store-tag check (v2 `:172-175`) means a post-fold identity whose tag mismatches **refuses to load at all** — a new failure mode arriving in the same file as the PQ change (§4, step 1 decision).
- **Peer material: the real compat break.** Sealing requires the *recipient's* `kem_pub`, which lives in the recipient's public block / address-book entry. Every pre-swap artifact that stores peer key material is classical-only:
  - `addressbook.json` entries (armor CLI + vaultd egress, S1–S4, S6) — entries must be **re-trusted from re-shared post-migration blocks**; the armor cannot derive a peer's KEM key. v2 `cmdTrust`'s key-change refusal (v2 `:1365-1369`) means re-trust of a *migrated* peer (same seal/sign, added PQ) — check: the refusal compares `kem_pub ?? null`, so adding PQ keys under an existing label **trips the substitution refusal** and requires `untrust` first. That is by design in v2, but it makes estate re-enrollment a deliberate per-peer act, not a silent refresh.
  - Engine `peers.json` (armor-native `loadPeers`/`enrollPeer`) — same re-enrollment requirement; until then `wrapEgress` throws for that peer (fail-closed, loud — acceptable, but it is an outage-shaped failure if discovered in production rather than in the merge battery).
  - Public blocks grow by ~4.2 KB (ML-KEM-768 SPKI ≈1,184 B and ML-DSA-65 SPKI ≈1,952 B, DER→base64) — enrollment UX / QR-style sharing assumptions should be re-checked wherever blocks are pasted.
- **Sender material:** every sealing identity must be a post-migration `loadIdentity` result. Objects assembled by hand (custody reconstruction, §3.3) or cached pre-swap in long-lived processes lack `mldsaPriv` and throw at first seal (prototype §5 check 17).

### 3.3 Custody / threshold identity — THE structural gap (OD-6)

- `custody.splitIdentity` splits **only** `seal_priv` and `sign_priv` (merged `custody.mjs:135-136`). The PQ private keys (`kem_priv`, `mldsa_priv`) are **not** threshold-split, not recorded in `custody.json`, and not reconstructible: `reconstructIdentity` returns an object with seal/sign KeyObjects only (merged `custody.mjs:204-214`) — no `kemPriv/mldsaPriv`, no `kem_pub/mldsa_pub` fields.
- Consequences after the swap, if nothing else changes: a reconstructed vault identity can still `thresholdSign` (Ed25519, unaffected) but **cannot seal** (no ML-DSA signer — throws, prototype §5 check 17) and **cannot open v4 packages** (no KEM key — O3-class failure; its own recovery legs, if sealed v4 per S12, become unopenable by the very ceremony meant to recover them). Share packages sealed *to custodians* work once S11 passes the full custodian identity — custodians hold ordinary identities and migrate normally.
- This lane does **not** pick a fix. Extending Shamir split to the PQ private keys is an M.2 design change, and M.2's scheduling is **OD-6 (OPEN)**. §4 step 7 gates custody on that decision and names the interim exactly. See flag F-2.

### 3.4 The site-armor-test canary pattern — re-issue is a new wrap, not a file edit

- The canary is `~/workspace/site-armor-test/public/armor-test/canary-package.scripture`: **v3, 1,955 bytes**, consumed by the interop harness (`harness/interop/run-interop.mjs:260`) as an *opaque body* — POSTed raw to httpbin (`content-type: application/vnd.scripture-armor; v=3`) and to the Cloudflare edge, hash-compared byte-for-byte. It is never opened by the harness; the matching private key is irrelevant to the probe.
- Post-swap, a freshly wrapped canary is v4: header `v4`, content-type `v=4`, and ~+8.7 KB larger on a small payload (§1.3) — the probe then measures a materially different object (frame-JSON-heavy vs glyph-body-heavy). Whether the edge behaviour being probed cares is exactly what the probe exists to find out, so the canary swap must be its own recorded step with the probe re-run, **not** folded silently into the armor fold. The staged `index.html` beside it is marked "STAGING DRAFT — not deployed", and any site change is subject to the show-first rule — this lane flags it and does not touch it. OPEN: which identity the new canary should be sealed to (any project-controlled identity satisfies the harness; the current canary's `recipient_seal_fp` is in its frame if the coordinator wants continuity).

### 3.5 Cross-line round-trip (BUILD-PLAN §0.1 acceptance) — asymmetric by construction

| Direction | Pre-fold (today) | Post-fold (converged unit) |
|---|---|---|
| Public CLI (v4) wraps → merged unit opens | **Fails closed**: merged `parseScriptureFile` refuses the v4 header (prototype §5 check 12) | Opens (unit runs v2 armor + O2 fix) |
| Merged unit wraps (v3) → public CLI opens | **Works today** (prototype §5 checks 7–9) | n/a (unit no longer wraps v3) |
| Converged unit wraps (v4) → public CLI opens | — | Works (same code, same format) |
| Converged unit wraps (v4) → **not-yet-upgraded** 4.3 unit opens | — | **Fails closed at header parse** |

- "Byte-identical" in the plan's acceptance can only mean *plaintext* round-trips byte-identical — packages themselves are randomized per wrap (file key, ephemeral, KEM ciphertext, armor seed) in both lines. Prototype verified plaintext byte-equality on every open that succeeded.
- The last row is the rollout hazard: v2 `sealPlaintext` has **no per-peer version selection** — it always emits v4 and refuses classical recipients. There is no mixed-estate grace mode in either tree. The fold therefore has to land per-unit atomically (armor + call-site patches + identity migration + peer re-enrollment), and estate-wide wrap enablement has to be sequenced so no endpoint seals v4 to a peer whose opener is still merged code. Sequencing choice is the coordinator's/Lane A's; this lane records that **no code-level compat shim exists to soften it** — flag F-3.

### 3.6 What the swap does NOT make post-quantum (scope boundaries)

- **Mesh RPC documents** (`signPayload`/`verifyPayload`): Ed25519-only in *both* lines (§1.1). Estate identity *for file packages* becomes hybrid; mesh-doc authentication does not.
- **Flow layer** (`refit-net.mjs` Flow/openFlow): its own X25519 ECDH session seal (merged `refit-net.mjs:67, :104-108`), exists only in the merged tree, untouched by the v2 line. Live traffic flows stay classical-sealed after this swap.
- **Registry/local-register/revocation signatures**: Ed25519 mesh-doc discipline in both lines; unchanged.
- Any 4.4 public claim must be worded against these boundaries; the seal swap alone does not support "all traffic is hybrid-PQ".

### 3.7 Runtime floor

v2 `armor.mjs` fail-closes on Node < 24 at identity creation, identity migration, and sealing (v2 `:181, :214, :352`). The engine's `package.json` still declares `>=22`, but the 4.3 build bundles **Node v24.22.1** (`kingmaker-engine-build/build-unit-4.3.sh:25`; `assemble.sh` ships `node-v24.22.1` tarballs for Linux and Windows) and this lane's host runs v24.22.1 with working `ml-kem-768`/`ml-dsa-65` (verified by direct `node -e` probe). So shipped units satisfy the floor; **source checkouts and CI on Node 22/23 will fail closed** — loud, but it will read as breakage if the engines field isn't updated with the fold. macOS bundled-node version was not verified by this lane (OPEN, §7).

### 3.8 Entanglement warning: the file fold imports more than PQ

The v2 `armor.mjs` also carries the Gemini-fix pass: HMAC store-integrity tags on `identity.json`/`addressbook.json`, trust key-change refusal + SAS, outbox recovery (`outboxSummary`), and stricter `parsePublicBlock` validation. Folding the file wholesale (recommended, §0) imports all of it into the merged line in the same step as the seal swap. The merged line's `vaultd.mjs`/`airlock.mjs`/`scan.mjs` are **not** wholesale-replaceable in the other direction: merged `vaultd` imports `./refit-store.mjs` and `./refit-gates.mjs` (merged `vaultd.mjs:68-75`) which **do not exist in the public tree**, merged `scan.mjs` carries the refit policy block the public one lacks, and merged `custody.mjs` + `refit-*.mjs` have no public counterparts at all. Lane A owns the file-by-file fold; this lane's checklist (§4) covers only the seal-bearing parts and marks the seams.

---

## 4. SWAP CHECKLIST (ordered; each step with its verification)

1. **Fold `armor.mjs` wholesale** from the public line into the merged geometry; record in the merge notes that store-integrity/SAS/outbox behaviours arrive in the same step (§3.8). Do not cherry-pick PQ hunks.
   *Verify:* export-surface diff shows zero lost exports and the expected v2 additions (`FRAME_FIELDS_V4`, `pqAvailable`, …); `grep -c ML-KEM` on the folded file > 0.
2. **Raise the runtime floor** wherever the converged tree declares it (armor `package.json` engines `>=24`; check the engine root `package.json` `>=22` declaration).
   *Verify:* grep for `>=22` in the converged tree returns no armor-path hits; bundled-node version printed per platform from the built unit (incl. macOS — §7).
3. **Patch the six bare-key open sites** (O1–O6): pass the full identity object to `unsealFileKey` — `armor.mjs` cmdVerify, `vaultd.openPackage`, `custody.releaseShare`, `refit-gates.openDeliveredBundle`, `refit-store.openSealedSegment`, `armor-native.openInbound`.
   *Verify:* grep `unsealFileKey\(.*\.sealPriv` in the converged tree returns zero hits outside the legacy-test helper that builds v3 packages by hand.
4. **Patch the seven literal-peer seal sites** (S7–S14): replace `{ seal_pub: … }` peer literals with the full identity object (`id` / `vaultId` / `deviceId` / `logId` / `c.id`), following v2 `vaultd`'s own pattern.
   *Verify:* grep `sealPlaintext(.*{ seal_pub` returns zero hits; a self-seal→daemon-open round-trip runs green for each patched subsystem (vaultd ingest, log-segment seal+`verifySealedLogs`, bundle deliver+open, recovery-leg build).
5. **Re-enroll all peer material**: for each `addressbook.json` and engine `peers.json`, `untrust`/remove the stale entry and re-trust from the peer's re-shared post-migration public block (the untrust-first step is forced by v2's key-change refusal, §3.2).
   *Verify:* every stored peer block parses under v2 `parsePublicBlock` **and** carries `kem_pub`; `wrapEgress` + vaultd cell-egress seal succeed to each enrolled peer in the merge battery.
6. **Identity migration drill** on a copy of a real pre-swap identity store: load under converged code, confirm `identity.json` gained `kem_*`/`mldsa_*` + integrity tag, seal/open a v4 package, and open a stored v3 fixture package.
   *Verify:* seal and sign fingerprints identical before/after; fixture opens byte-identical; second load is a no-op (no rewrite loop).
7. **Custody gate (OD-6, flag F-2) — STOP unless decided.** Do not ship custody sealing under v4 until Robbie's OD-6 call. If the interim is approved *on the record*: share packages seal to custodians' full identities (S11 patch), recovery legs seal to the vault identity object (S12 patch), and it is written down that PQ private keys remain unsplit in `identity.json` and reconstructed identities cannot seal/open v4. If OD-6 lands M.2 in 4.4: extend the split to `kem_priv`/`mldsa_priv` and rebuild `reconstructIdentity` to return PQ KeyObjects + pubs/fps, with battery proof, before enabling S11/S12.
   *Verify (either path):* custody battery (split → release → reconstruct → threshold-sign) green, **plus** an explicit test asserting the recorded interim limitation or the new PQ reconstruction, whichever was decided.
8. **Legacy-policy preservation (OD-1, flag F-1):** port the merged `vaultd` M.3 legacy-window behaviour onto the converged daemon unchanged (it is merged-only code; the public `vaultd` lacks it). Record explicitly whether v3 frames join the windowed class — default in this checklist is **no change** (v3 stays a routine return, as in the merged line today) pending Robbie's word.
   *Verify:* merged-line airlock/estate batteries re-run green, including the legacy-relay and legacy-frame-dead cases; the v3 decision is written in the phase verification file either way.
9. **Regenerate vendored harness trees** (guest-run-widening, two-endpoint guest-bundle) from the converged tree; never hand-patch the copies (§2.3).
   *Verify:* harness copies diff-clean against the converged tree (except harness-specific files); interop + two-endpoint batteries re-run in the shipping layout per BUILD-PLAN §0.1.
10. **Cross-line round-trip acceptance** (BUILD-PLAN §0.1): public CLI wraps → converged unit opens; converged unit wraps → public CLI opens; plaintext byte-identical both ways; plus the negative: converged unit's v4 package presented to a *stock 4.3* opener fails closed (documents flag F-3 as known behaviour, not a surprise).
    *Verify:* this lane's `proto/cross-line-proto.mjs`, re-pointed at the converged tree, passes (it passed 20/20 against the two source lines, §5).
11. **Canary re-issue as its own step** (§3.4): wrap a fresh v4 canary, update the harness content-type expectation to `v=4`, re-run interop cases 10a/10b, and put the site file change through show-first. Not part of the armor fold commit.
    *Verify:* interop battery green with the v4 canary; old v3 canary result recorded for comparison.
12. **Full battery sweep in the shipping layout**: public armor battery (431/431 class, incl. `run-tests-v4-pq.mjs` 22/22) against the in-unit copy, plus the merged-geometry batteries (integration/widening/restart classes per BUILD-PLAN §0.1), with every failure written into the phase verification file.
    *Verify:* the verification file itself — failures written in, gates green, per house rules.

---

## 5. EVIDENCE — WHAT ACTUALLY RAN

Prototype `proto/cross-line-proto.mjs` (Node v24.22.1, local, no network), full output in `proto/proto-output.txt`:

```
PASS  merged identity has NO PQ fields
PASS  v2 identity carries kem+mldsa
PASS  merged seal emits v3 header
PASS  merged opens its own v3 (bare sealPriv, merged signature)
PASS  v2 loadIdentity migrates merged identity in place (kem_pub now on disk)
PASS  migration preserves seal fingerprint — fp=f2bb29aea674b398…
PASS  v2 opens merged v3 package with migrated FULL identity
PASS  v2 opens merged v3 package with BARE sealPriv (legacy path)
PASS  v2 verifyFrameSignature accepts merged v3 (single Ed25519)
PASS  v2 seal emits v4 header + kem_ct 1088B + sig_pq
PASS  v2 opens its own v4 (full identity)
PASS  merged parseScriptureFile REFUSES v4 package — missing SCRIPTURE-ARMOR v1/v2/v3 header
PASS  v2 sealPlaintext to merged-style peer {seal_pub only} THROWS — wrap refused: this recipient has no ML-KEM-768 key (pre-v4 identity block). v4 never seals classical-only — …
PASS  v2 sealPlaintext to full identity object (v2-vaultd pattern, peer=id) works
PASS  v2 unseal of v4 with BARE sealPriv (merged call pattern) THROWS — v4 package requires the recipient identity (ML-KEM key) — a bare X25519 key cannot open it
PASS  v2 sealPlaintext with sender lacking ML-DSA material THROWS — No key provided to sign
PASS  v4 frame with kem_ct stripped: unseal refuses as downgrade — downgrade refused: v4 frame is missing its ML-KEM block
PASS  v4 frame with sig_pq stripped: verifyFrameSignature=false
PASS  v4 frame relabelled v=3: … open fails
SIZE  v3 package=948 chars  v4 package=9675 chars  delta=8727 chars
20/20 checks passed
```

Public line's own battery, run as-is (`node ~/workspace/scripture-armor-v2/test/run-tests-v4-pq.mjs`): **22/22 checks passed, "ALL V4 PQ TESTS PASSED"** — including hybrid round-trip, tampered-KEM refusal, stripped-KEM downgrade refusal, stripped-ML-DSA refusal, legacy v3 still opens byte-for-byte, and identity auto-migration preserving the seal fingerprint.

No other batteries were run by this lane (merged-line full batteries are heavyweight and belong to the Phase 0 merge verification, checklist step 12). No GitHub access, no system changes, no writes outside the lane directory.

---

## 6. OPEN-DECISION FLAGS (routed around, never silently defaulted)

- **F-1 → OD-1 (parked modes, incl. `legacy-plain`) — OPEN.** Whether fully-classical **v3** packages acquire a forced-reseal window (M.3-style) after the swap, or remain routine returns forever, is undecided. The merged daemon windows only v1/v2; the public daemon has no window at all. This report's checklist (step 8) preserves merged behaviour verbatim and defaults to *no change* only as a merge-safety posture — it does not settle the policy. Any public "legacy is dead" claim is blocked on this.
- **F-2 → OD-6 (M.1/M.2 scheduling; M.2 = threshold identity) — OPEN.** Custody cannot be made v4-correct by call-site patches: PQ private keys are outside the threshold split and reconstructed identities cannot seal or open v4 (§3.3). Checklist step 7 is a hard gate. The interim (PQ keys unsplit in `identity.json`) is named as an interim in the checklist, not adopted by this lane.
- **F-3 → rollout sequencing (no OD number; for the coordinator).** No per-peer version negotiation exists in either line; v4 sealing to a not-yet-converged opener fails closed (§3.5). Estate rollout order must be decided at Phase 0 merge time. This lane recommends per-unit atomic landing (checklist steps 1–6 together) and records the negative test (step 10) so the failure mode is proven-known, not discovered.
- **OD-2, OD-4, OD-5, OD-7:** no interaction with the seal swap found. **OD-3** (Node headers outside the wrap) is orthogonal — the header exposure exists identically under v3 and v4 seals; the swap neither fixes nor worsens it, and this lane took no position on it.

## 7. OPEN QUESTIONS (what would resolve each)

1. **macOS bundled Node version in the 4.3/4.4 units** — Linux/Windows verified at v24.22.1 from build scripts; macOS not checked. Resolved by: printing the bundled node version from the Mac unit at merge time (checklist step 2).
2. **Does any production path load identity from a read-only store?** (migration writes on first load, §3.2). Resolved by: grep + a load drill against a read-only copy of a real store before the fold lands.
3. **Canary recipient continuity** (§3.4) — resolved by coordinator picking the identity for the re-issued canary; the harness itself is recipient-agnostic.
4. **Concurrent first-load race** on identity migration (two daemons/processes loading a pre-v4 store simultaneously). Neither tree addresses it. Resolved by: a two-process load drill in the merge battery, or an accepted-risk note in the phase verification file.
