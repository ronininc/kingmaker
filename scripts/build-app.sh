#!/bin/sh
# Build the THIN "Sol Ghost.app": a menu bar agent (no window, no Dock icon) that runs Solomon headless on
# the INSTALLED Solomon.app's runtime. The standalone app (Solomon's runtime inside, no Solomon.app needed)
# is built by TSS: npm run package:ghost (it reads this checkout's app/ and lib/).
#   scripts/build-app.sh            → dist/Sol Ghost.app
#   scripts/build-app.sh --install  → also copies it to ~/Applications
set -eu
here="$(cd "$(dirname "$0")/.." && pwd -P)"
app="$here/dist/Sol Ghost.app"
version="$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' "$here/package.json" | head -1)"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/sol-ghost"
swiftc -O -o "$app/Contents/MacOS/Sol Ghost" "$here/app/SolGhost.swift" -framework AppKit -framework ApplicationServices
cp -R "$here/lib" "$here/bin" "$here/package.json" "$app/Contents/Resources/sol-ghost/"
sed -e "s/@VERSION@/$version/g" -e "s/@SOLOMON_BUILD@/borrowed (installed Solomon.app)/g" "$here/app/Info.plist" > "$app/Contents/Info.plist"
codesign --force --sign - "$app" >/dev/null 2>&1 || echo "! ad-hoc signing failed (the app still runs; macOS may ask for permissions again after rebuilds)"
echo "built $app"
if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Sol Ghost.app"
  cp -R "$app" "$HOME/Applications/"
  echo "installed ~/Applications/Sol Ghost.app"
fi
