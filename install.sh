#!/bin/sh
# install.sh — the K Office unit's own install step (POSIX), run by the install shim
# (~/workspace/npm-packages/k-office) AFTER every file of the unit has been hash-verified
# against the release manifest. The shim extracts the unit to staging and runs this script
# with the staging root as cwd and K_OFFICE_INSTALL_ROOT naming the destination.
#
# It places the verified tree at the install root and links the standalone CLI onto the
# user's PATH (~/.local/bin/k-office). It touches nothing else: the office folder (seat
# tokens, ledger, entitlement, owner grant) is per-install state that lives elsewhere and
# is never written by an install or an update.
set -e
ROOT="${K_OFFICE_INSTALL_ROOT:?K_OFFICE_INSTALL_ROOT is not set — the install shim provides it}"
SRC="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT"
cp -R "$SRC"/. "$ROOT"/
chmod +x "$ROOT/bin/k-office.mjs"
mkdir -p "$HOME/.local/bin"
ln -sf "$ROOT/bin/k-office.mjs" "$HOME/.local/bin/k-office"
echo "K Office program installed at $ROOT"
echo "CLI linked: $HOME/.local/bin/k-office — try: k-office status"
