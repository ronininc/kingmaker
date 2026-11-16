# Paid-customer data minimization boundary

Status: source boundary and tests only; not deployed and not yet wired into the separately owned website/payment adapter.

## Ronin-controlled persistence

`lib/paid-customer-record.mjs` permits only:

- the customer's normalized email;
- a bounded payment or entitlement proof containing kind, provider, opaque reference, status, optional SKU, issue/expiry timestamps and SHA-256 evidence digest.

It rejects additional fields instead of silently keeping them. Examples include name, first/last name, `pr`, phone, address, provider customer ID, profile, metadata and raw provider payload. Storage keys use a SHA-256 of normalized email so the email is not copied into key names or logs. Raw provider evidence may be hashed in memory, but only its digest belongs in Ronin storage.

## Provider boundary

A payment processor, app store, bank or checkout provider may independently collect billing names, addresses, fraud signals, device/network information and other fields under its own product and terms. Ronin cannot truthfully claim those third parties collect only email. This boundary controls what Ronin copies into systems it owns; it does not alter or erase provider-held records.

An integration adapter must extract the allowed email and proof fields, compute or verify the evidence digest, call `minimizePaidCustomerRecord`, and persist only the returned value. It must not persist a webhook body, checkout session, provider customer object or arbitrary metadata.

## Current implementation finding

The Kingmaker checkout's Armor entitlement client already sends normalized email plus an application code/seat key. The update host ignores older computer-name input and stores opaque device/install/update evidence. Paid entitlement envelopes use install/device/order proof and do not contain customer names. The authoritative website/payment-to-membership adapter is outside this checkout, so full end-to-end minimization remains unverified until that separately owned adapter uses this boundary or an equivalent exact-schema implementation.

No live customer or provider data was read or changed for this work.
