#!/bin/sh
# Sol Ghost install: links the sol-ghost CLI, checks the system software Solomon uses (Ollama, ghost-os, a
# mic tool). Nothing is installed without --yes; without it, the missing pieces are printed with the command.
# The standalone Sol Ghost.app (TSS: npm run package:ghost) carries Solomon's runtime: when it is in
# ~/Applications or /Applications the CLI is linked from inside it and no Solomon.app is needed. Otherwise
# this checkout borrows the installed Solomon.app's runtime.
set -eu
here="$(cd "$(dirname "$0")" && pwd -P)"
app="${SOL_GHOST_SOLOMON_APP:-/Applications/Solomon.app}"
yes=0; [ "${1:-}" = "--yes" ] && yes=1
missing=0
cli="$here/bin/sol-ghost"
for g in "$HOME/Applications/Sol Ghost.app" "/Applications/Sol Ghost.app"; do
  if [ -x "$g/Contents/MacOS/Solomon" ] && [ -d "$g/Contents/Resources/solomon-runtime" ]; then cli="$g/Contents/Resources/sol-ghost/bin/sol-ghost"; break; fi
done

need() { # need <label> <check-cmd> <install-cmd>
  if sh -c "$2" >/dev/null 2>&1; then echo "✓ $1"; return; fi
  missing=1
  if [ "$yes" = 1 ]; then echo "… installing $1"; sh -c "$3"; else echo "✗ $1 → $3"; fi
}

if [ "$cli" != "$here/bin/sol-ghost" ]; then echo "✓ Solomon runtime inside $(dirname "$(dirname "$(dirname "$(dirname "$(dirname "$cli")")")")") (no Solomon.app needed)"
elif [ -f "$here/solomon/server/src/index.ts" ]; then
  echo "✓ Solomon's engines in solomon/ (UI stripped)"
  need "server dependencies" "test -f '$here/solomon/server/node_modules/tsx/dist/cli.mjs'" "npm ci --prefix '$here/solomon/server'"
  [ -x "$app/Contents/MacOS/Solomon" ] && echo "✓ native runtimes from $app" || echo "· native runtimes (voice, guardrails): install Solomon.app once or set SOL_GHOST_RESOURCES"
elif [ -x "$app/Contents/MacOS/Solomon" ]; then echo "✓ Solomon runtime borrowed from $app"; else
  echo "✗ No Solomon runtime. Build Sol Ghost.app (TSS: npm run package:ghost) and copy it to ~/Applications, or install Solomon.app."; exit 78; fi
need "Ollama"   "command -v ollama"   "brew install ollama && brew services start ollama"
need "ghost-os" "command -v ghost"    "brew install ghostwright/ghost-os/ghost-os && ghost setup"
need "sox"      "command -v sox"      "brew install sox"

if [ "$yes" = 1 ]; then "$cli" chrome; else echo "· Chrome connector: run sol-ghost chrome (or ./install.sh --yes) to set it up"; fi
mkdir -p "$HOME/.local/bin"
ln -sf "$cli" "$HOME/.local/bin/sol-ghost"
echo "✓ linked ~/.local/bin/sol-ghost → $cli"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo "  add ~/.local/bin to your PATH" ;; esac
[ "$missing" = 1 ] && [ "$yes" = 0 ] && echo "Run ./install.sh --yes to install the missing pieces."
"$cli" doctor
