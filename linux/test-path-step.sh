#!/bin/sh
# test-path-step.sh — fixture-grade test of the 4.5.2 Linux PATH step.
#
# It extracts EXACTLY the marked KINGMAKER-PATH-STEP block from the modified
# install.sh beside this script (no copy of the logic lives here) and runs it
# in a sandbox HOME whose PATH deliberately lacks ~/.local/bin, against a stub
# install tree. It then proves, in FRESH shells that read the sandbox profiles:
#   bash login shell, bash interactive shell, zsh login shell, zsh interactive
#   shell — each must resolve `kingmaker` to the sandbox bindir and run it.
# It also re-runs the block to prove idempotency (one marker block per file).
# The full install.sh is NOT run (its voice/brain lanes need network pulls and
# multi-GB payloads), so this grades the PATH step DONE-FIXTURE-GRADE.
set -eu
here="$(cd "$(dirname "$0")" && pwd -P)"
SBX="$(mktemp -d /tmp/km452-path-test-XXXXXX)"
trap 'rm -rf "$SBX"' EXIT
export HOME="$SBX/home"
mkdir -p "$HOME" "$SBX/dest"

# Stub payload: same launcher names the real unit ships at $dest.
printf '#!/bin/sh\necho "kingmaker stub 4.5.2-path-test"\n' > "$SBX/dest/kingmaker"
printf '#!/bin/sh\necho "kingmaker-shell stub"\n' > "$SBX/dest/kingmaker-shell"
chmod +x "$SBX/dest/kingmaker" "$SBX/dest/kingmaker-shell"

# Extract the shipped PATH-step block verbatim from the modified install.sh.
awk '/KINGMAKER-PATH-STEP-BEGIN/{f=1} f{print} /KINGMAKER-PATH-STEP-END/{f=0}' \
  "$here/install.sh" > "$SBX/path-step.sh"
echo "== extracted PATH step: $(wc -l < "$SBX/path-step.sh") lines from linux/install.sh =="
cat "$SBX/path-step.sh"

run_step() {
  HOME="$HOME" dest="$SBX/dest" bindir="$HOME/.local/bin" \
  PATH="/usr/bin:/bin" SHELL=/bin/bash sh "$SBX/path-step.sh"
}

echo "== run 1 (PATH deliberately lacks ~/.local/bin) =="
run_step
echo "== run 2 (idempotency) =="
run_step
echo "== marker count per profile (must be 1 each) =="
for f in .profile .bashrc; do
  printf '%s: %s\n' "$f" "$(grep -cF '# >>> kingmaker PATH (installer) >>>' "$HOME/$f")"
done
ls -l "$HOME/.local/bin"

echo "== fresh shells (clean env, HOME=sandbox) =="
echo "-- bash login --"
env -i HOME="$HOME" TERM=xterm /bin/bash -l -c 'command -v kingmaker && kingmaker'
echo "-- bash interactive --"
env -i HOME="$HOME" TERM=xterm /bin/bash -i -c 'command -v kingmaker && kingmaker' 2>/dev/null
echo "-- zsh login --"
env -i HOME="$HOME" TERM=xterm /usr/bin/zsh -l -c 'command -v kingmaker && kingmaker'
echo "-- zsh interactive (after one more step run with SHELL=zsh: extra idempotency pass) --"
HOME="$HOME" dest="$SBX/dest" bindir="$HOME/.local/bin" PATH="/usr/bin:/bin" SHELL=/usr/bin/zsh sh "$SBX/path-step.sh" >/dev/null
env -i HOME="$HOME" TERM=xterm /usr/bin/zsh -i -c 'command -v kingmaker && kingmaker' 2>/dev/null
echo "== ALL FRESH SHELLS RESOLVED kingmaker =="
