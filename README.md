# K Office Minting Bridge

**The ruling it implements** (Robbie, 2026-11-05, A8 answered): *K Office entitlement = the CRM
membership.* One membership, every product: an active CRM membership is what a signed
`addon.k-office` entitlement envelope is minted from. K Office's entitled path (Phase 4) needed an
issuer; this is it.

## How it works

```
CRM membership record ──judge──▶ active + in period? ──no──▶ refusal (nothing signed)
        │ yes
        ▼
issuer signs claims { sku: addon.k-office, installId, deviceSha256,
                      expiresAt = the membership's OWN period end, order: crm-membership:<ref> }
        with the install-cert private key (ES256) ──▶ envelope { payload, sig, alg }
        │ self-verifies against the pinned install-cert PUBLIC key (never emits what
        │ K Office would refuse)
        ▼
envelope stored in the office folder as entitlement.json ──▶ K Office's own
resolveOfficeAccess accepts it (binding + expiry + update-host revocation all enforced there)
```

- The grant **never outlives the membership**: `expiresAt` is the membership's period end, exactly.
  Renewal = a fresh mint against the new period.
- Revocation keys on `order` (`crm-membership:<accountId>`) at the update host's `/cert-status`,
  plus the office's local kill list — both already enforced by K Office's verifier.
- **Key handling (the no-sight law):** the issuer takes the install-cert private key only as a
  file *path*. It is read inside the signing call and never printed, logged, copied, or returned.
  A non-P-256 key is refused. The CRM never holds the key and never signs: the CRM-side piece
  (below) only records requests, checks envelope binding consistency, and gates release.

## Pieces

| Piece | Where | State |
|---|---|---|
| Membership judge + issuer + CLI | this package (`lib/`, `bin/`) | built, proven |
| CRM record + release discipline | `ronininc-crm-dock` branch `koffice-minting-bridge` (`worker/dock/koffice-issuance.ts`) | staged, tested, **not deployed** |
| K Office verifier / entitled path | `~/workspace/k-office` (unmodified) | production |

## Run it

```sh
node bin/k-office-issuer.mjs \
  --membership <membership-record.json> \   # { id, status: "active", currentPeriodEnd: "<ISO>" }
  --install <installId> --device <deviceSha256> \
  --key <install-cert-private.pem> \        # a PATH — the key is read in-call only
  --pub <install-cert-public.pem> \         # the pinned public the envelope must verify against
  --out <entitlement.json>
npm test    # 11 unit tests: the judge + every issuer refusal
npm run proof   # the end-to-end proof (see below)
```

## The proof (`proof/e2e.mjs`)

Test membership → issuer → envelope → an office folder → **K Office's own `resolveOfficeAccess`**
accepts it as `entitled`, with revocation answered by a local server speaking the update host's
real `/cert-status` protocol. Negative controls: lapsed membership mints nothing; an ended period
mints nothing; the envelope refuses in a foreign installation; a tampered signature refuses; a
`revoked` host answer refuses; the envelope's expiry equals the membership's period end.
**8/8.** The proof's signing key is a throwaway P-256 pair: the production install-cert private
key is owner-side by design (it is not on the build machine — existence-checked), and the
no-sight law bars bringing it here. The format, the verifier code, and the protocol are the
production ones; only the key is a stand-in, and the issuer self-verifies against whatever public
key it is configured with, so a wrong production key fails loudly at first issuance, never silently.

## Go-live (owner acts — nothing here deploys itself)

1. **First live issuance at the owner's seat**, where the install-cert private key lives
   (the fleet's tooling documents its home as `~/.solomon-secure/ronin-install-cert/cert-private-pkcs8.pem`):
   run the CLI once for a real member installation with `--key` at that path and `--pub` at the
   pinned `lib/ronin-install-cert-public.pem`. The receipt prints the public fingerprint — it must
   match the pinned cert K Office ships.
2. **CRM deploy tap:** merge `koffice-minting-bridge` in `ronininc-crm-dock` and deploy on the
   standard rail (fresh D1 backup + the owner's tap), as Ronin Pay went.
3. **Revocation hookup:** at issuance, the order ref `crm-membership:<accountId>` is what the
   update host's `/cert-status` must answer for; a membership lapse is enforced twice — the CRM
   stops releasing the envelope, and the envelope itself expires at the period end.
