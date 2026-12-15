# Agnostic Studio CRM job worker

The host exporter reads the existing Portfolio board's SQLite `jobs` schema
(`id, project, scope, bucket, state`). It validates one owner-signed grant
before selecting its exact job ID, then checks the current row hash. The
board has no tenant field: the tenant is explicitly selected by the owner
and bound to the board ID, exact row and operation by that signature. No
board data, live CRM credential, tenant routing guess, or database mount
enters the container. One static quote-total check is implemented. This
is an intake worker, not a new standalone CRM website or a live write path.

Mount the **same** owner-provisioned non-writable public `authority.json`
in the container. It has exactly `tenant`, `boardId`, and an Ed25519 PEM
`authorityPublicKey`. Use a separate authority file per tenant. Keep it in
an owner-controlled folder, not in Git or under job control. The private
key never enters the exporter or image. To approve one existing Studio
board row, an owner tool signs the canonical `grantBytes(grant)` in
`protocol.mjs`; the row fingerprint is `rowHash(row)` of the column
projection above. Submit `{"grant":{...},"signature":"<base64url>"}`,
with fixed kind `crm.quote-check.v1`, quote ID `QT-<number>`, exact cents
and expiry no more than five minutes ahead. This connector does not issue
an owner approval or auto-approve an unsigned board row.

Build context is this directory only, with an approved Node 22+ Linux
base-image **digest** supplied by the operator:

```sh
docker build --build-arg "NODE_IMAGE=$APPROVED_NODE_IMAGE_DIGEST_REF" -t studio-crm-preview .
```

On an approved deployment, use the existing Studio Node 22+ for the
exporter. Keep the host SQLite database and its normal WAL access on the
host. Feed exactly one approved packet:

```sh
set -o pipefail
node export-board-job.mjs "$STUDIO_BOARD_SQLITE" "$TENANT_AUTHORITY_JSON" < "$SIGNED_GRANT_JSON" |
  docker run --rm -i --pull=never --network=none --read-only --cap-drop=ALL \
    --security-opt=no-new-privileges --pids-limit=32 --memory=128m --cpus=0.5 \
    --mount "type=bind,src=$TENANT_AUTHORITY_JSON,dst=/run/studio-crm/authority.json,readonly" \
    studio-crm-preview
```

A receipt is printed to stdout. It is a review-required preview, not a
durable claim, completion, or production write. Invalid inputs do not
fall back to a merchant CRM, the generic Kingmaker inbox, or agent tools.

## One-command Studio host connector

Use the owner-provisioned grant file (mode 0600), a pre-existing owner-only
receipt directory (mode 0700), the absolute local Docker CLI and Unix socket
paths, and a previously loaded machine/architecture-matched worker image by
its **repository digest**. The build's Node base digest and the final worker
image's deployment digest are different. The authority JSON should be
readable by container UID 65532; it contains public keys only and may be mode
0644 in the owner-controlled folder.

```sh
node run-board-job.mjs \
  "$STUDIO_BOARD_SQLITE" "$TENANT_AUTHORITY_JSON" "$SIGNED_GRANT_JSON" \
  "$PRIVATE_RECEIPT_DIR" "$LOCAL_DOCKER_CLI" "$LOCAL_DOCKER_SOCKET" \
  "$PINNED_WORKER_IMAGE_DIGEST_REF"
```

There is no daemon or automatic polling. The connector validates the exact board
row and signed tenant authorization, records one exclusive preview admission
per tenant/board/job, and retains it through failures instead of silently
rerunning. A verified dry receipt is stored under the same identity; submitting
the same unexpired grant returns the recorded result rather than starting
Docker again. Review an admission without a receipt as a failed or interrupted
attempt; the record is not a production board claim, and the original board
row is not updated. Retry requires an explicitly reissued board job and grant.
