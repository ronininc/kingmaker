#!/bin/sh
# Run before Developer ID signing and Apple notarization.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd -P)"
app="${1:?usage: build-install-identity.sh PATH/Kingmaker.app}"
case "$app" in */Kingmaker.app) ;; *) exit 2 ;; esac
test -d "$app/Contents/MacOS"
target="$app/Contents/MacOS/KingmakerInstallIdentity"
test ! -e "$target" && test ! -L "$target"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
xcrun swiftc -O -parse-as-library -target arm64-apple-macos14.0 \
  -o "$stage/KingmakerInstallIdentity" "$root/app/InstallIdentity.swift" \
  -framework CryptoKit -framework LocalAuthentication -framework Security
/usr/bin/install -m 0755 "$stage/KingmakerInstallIdentity" "$target"
