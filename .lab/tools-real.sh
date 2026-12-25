# A real Kingmaker, the published release v4.6.1, put on this throwaway Mac by the installer of this branch; then three of its tools are taken away
# and --tools-only has to bring them back without touching Kingmaker. Nobody can type a password here, so Tailscale (the one that asks) is left out.
set -u; code=0; bad() { echo "NOT RIGHT: $*"; code=1; }
sw_vers -productVersion; uname -m; df -h / | tail -1
if [ "$(df -k / | awk 'NR==2{print $4}')" -lt 26000000 ]; then
  keep="$(readlink /Applications/Xcode.app || true)"; for x in /Applications/Xcode_*.app; do [ -L "$x" ] || [ "$x" = "$keep" ] || sudo rm -rf "$x"; done; df -h / | tail -1; fi
tag=v4.6.1; d="$RUNNER_TEMP/rel"; mkdir -p "$d"; cd "$d"; base="https://github.com/ronininc/kingmaker/releases/download/$tag"
curl -fsSLO "$base/kingmaker-manifest.json"; curl -fsSLO "$base/kingmaker-manifest.json.sig"
names="$(python3 -c "import json;m=json.load(open('kingmaker-manifest.json'));print('\n'.join([p['name'] for p in m['parts']]+[m['launcher']['archive']]))")"
echo "$names" | xargs -P 6 -I{} curl -fsSL --retry 5 -o {} "$base/{}" || exit 3
ls -l | awk '{print $5,$9}'; cd - > /dev/null
carry="$RUNNER_TEMP/carry"; mkdir -p "$carry"; cp installer/engine.sh lib/kingmaker-release-public.pem lib/release-identity.json "$carry/"   # what the real installer carries beside it
export KINGMAKER_NO_TAILSCALE=1 HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1
ls -d /Applications/Ollama.app 2>/dev/null; command -v ollama peekaboo sox brew
run() { local t0=$SECONDS; /bin/bash "$carry/engine.sh" "$@" > "$OUT/$name.txt" 2>&1; rc=$?; echo "── $name: exit $rc after $((SECONDS-t0)) s"; grep -v '"t":"progress"' "$OUT/$name.txt" | cut -c1-330; }
name=1-install; run --wake-word Kingmaker --require-signed --manifest "$d/kingmaker-manifest.json" --source "$d" --no-launch
[ $rc = 0 ] || { bad "the installation stopped"; tail -40 "$HOME/Library/Caches/Kingmaker Installer/$tag/install.log"; exit 1; }
app=/Applications/Kingmaker.app; data="$HOME/Library/Application Support/sol-ghost"; sx="$HOME/Library/Application Support/solomon-desktop/services/searxng-native"
codesign --verify --deep --strict "$app" && echo "signature of the installed app is fine"; ls "$data"; ls -d "$sx"
rm -f "$d"/*.part*; df -h / | tail -1
# every file of the app and of its data with size, time and place on the disk
list() { find "$app" "$data" -type f -print0 | xargs -0 stat -f '%N|%z|%m|%i' | sort; }
pkill -x ollama; sleep 1; rm -rf /Applications/Ollama.app; rm -rf "$sx"; brew uninstall --ignore-dependencies peekaboo sox 2>&1 | tail -2
command -v peekaboo sox ollama && bad "a tool is still here"
list > /tmp/a
name=2-tools-only; run --tools-only --require-signed --manifest "$d/kingmaker-manifest.json"
[ $rc = 0 ] || { bad "--tools-only stopped"; tail -40 "$HOME/Library/Caches/Kingmaker Installer/$tag/install.log"; }
list > /tmp/b; if cmp -s /tmp/a /tmp/b; then echo "$(wc -l < /tmp/a) files of Kingmaker and its data: not one changed, moved or added"; else bad "Kingmaker changed"; diff /tmp/a /tmp/b | head -20; fi
for t in peekaboo sox; do command -v $t || bad "$t did not come back"; done
[ -x /Applications/Ollama.app/Contents/Resources/ollama ] && echo "Ollama is back" || bad "Ollama did not come back"
curl -fsS --max-time 5 http://127.0.0.1:11434/api/version || bad "Ollama does not answer"; echo
[ -d "$sx" ] && echo "private search is back" || bad "private search did not come back"
[ -e /Applications/.kingmaker-install ] && bad "staging was left behind"
ls "$HOME/Library/Caches/Kingmaker Installer/$tag/parts" 2>/dev/null | grep . && bad "a part of Kingmaker was loaded"
name=3-tools-only-again; run --tools-only --require-signed --manifest "$d/kingmaker-manifest.json"; [ $rc = 0 ] || bad "a second time stopped"
printf ' ' >> "$d/kingmaker-manifest.json"; name=4-altered-manifest; run --tools-only --manifest "$d/kingmaker-manifest.json"; [ $rc = 1 ] || bad "an altered release was taken"
echo "everything right: $([ $code = 0 ] && echo yes || echo no)"; exit $code
