#!/bin/sh
# stage-payload-into-store.sh — put the staged OpenCode payload parts where an
# installed Kingmaker actually looks for them.
#
# Why this exists (4.5.2, item 7): the Brain Library catalog entry for opencode
# is registered and marked `staged`, but buildCatalogSources
# (engine/lib/brain-library-access.mjs) only creates the pullable source
# `tool:opencode@<platform>` when the part files exist, at their catalog sizes,
# under the node's tool payload store:
#     <state>/brain-library/tool-payloads/opencode/<platform>/<part name>
# (<state> = lib/paths.mjs resolvePaths().state — on macOS
# ~/Library/Application Support/sol-ghost unless SOL_GHOST_HOME overrides).
# Nothing in the 4.5.1 installer seeds that store, and no remote lane serves
# tool payloads (the fleet door serves model weights only), so a fresh install
# throws: brain-library-access: unknown library item "tool:opencode@macos-arm64".
#
# This script is the local seeding half of the fix: it copies the parts from a
# staged payload tree (layout: <src>/opencode/<platform>/<part>) into a store
# directory and verifies every part against the catalog pins (size + sha256)
# before and after the copy. It never downloads anything.
#
# Usage:
#   stage-payload-into-store.sh <payload-src-dir> <store-dir> [platform]
# Example (Mac seat, after the payload tree is on the Mac):
#   sh stage-payload-into-store.sh ~/opencode-payloads \
#     "$HOME/Library/Application Support/sol-ghost/brain-library/tool-payloads" macos-arm64
set -eu
src="${1:?usage: stage-payload-into-store.sh <payload-src-dir> <store-dir> [platform]}"
store="${2:?usage: stage-payload-into-store.sh <payload-src-dir> <store-dir> [platform]}"
platform="${3:-macos-arm64}"
part="opencode-1.19.5-$platform.zip.part-aa"
# Catalog pins (catalog/tools/index.json, opencode 1.19.5) for the platforms
# staged on 2026-11-14. Any other platform is refused rather than guessed.
case "$platform" in
  macos-arm64) want_size=64240911; want_sha=83fdcb03dd0a310db4e8a3b2547514c1859cbb3a230fbc6a368759fd66f3fe75 ;;
  linux-x64)   want_size=79621983; want_sha=66601f47909a1e08ca7c59db8cb9d6a5e3c85cf892d6c185d9d058fdd28331f5 ;;
  linux-arm64) want_size=78471431; want_sha=e8d09cb9808b177cd026b20082aacfcaa1a6c85f431c22f91055e95e89bc1814 ;;
  windows-x64) want_size=80115738; want_sha=cf097a6461dde31346a38a9a6becbae4217436bb4794cf85935929a9ff62bf95 ;;
  *) echo "no staged pin for platform $platform — refusing" >&2; exit 65 ;;
esac
in="$src/opencode/$platform/$part"
[ -f "$in" ] || { echo "missing payload part: $in" >&2; exit 66; }
got_size="$(wc -c < "$in" | tr -d ' ')"
got_sha="$(sha256sum "$in" 2>/dev/null | awk '{print $1}' || shasum -a 256 "$in" | awk '{print $1}')"
[ "$got_size" = "$want_size" ] || { echo "size mismatch on $in: got $got_size, catalog $want_size" >&2; exit 65; }
[ "$got_sha" = "$want_sha" ] || { echo "sha256 mismatch on $in: got $got_sha, catalog $want_sha" >&2; exit 65; }
mkdir -p "$store/opencode/$platform"
cp "$in" "$store/opencode/$platform/$part"
out_sha="$(sha256sum "$store/opencode/$platform/$part" 2>/dev/null | awk '{print $1}' || shasum -a 256 "$store/opencode/$platform/$part" | awk '{print $1}')"
[ "$out_sha" = "$want_sha" ] || { echo "post-copy sha256 mismatch in store" >&2; exit 65; }
echo "staged tool:opencode@$platform -> $store/opencode/$platform/$part ($want_size bytes, sha256 $want_sha verified)"
