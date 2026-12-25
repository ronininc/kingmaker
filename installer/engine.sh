#!/bin/bash
# Kingmaker install engine. Kingmaker Installer.app runs it when its one button (Download & Install) is pressed and
# shows its "@@km {json}" lines as one progress bar. Everything or nothing: there are no components to pick.
#
#   engine.sh --wake-word "Kingmaker"                  install on this Mac (what the installer runs)
#   engine.sh --inspect                                what is installed, as one JSON line (the installer's first call)
#   engine.sh --wake-word W --prefix DIR [--source D]  dry run: the app, its config and data go under DIR; the shared
#                                                      tools (Ollama, Homebrew, SearXNG, the knowledge library; models are inventory-only)
#                                                      are only checked, never installed
#   engine.sh --tools-only --manifest M                Kingmaker is installed and a shared tool is missing: steps 3 and 4 for
#                                                      the installed Kingmaker.app, of the release it came from. Kingmaker
#                                                      itself is not loaded, moved or opened, and its data is not touched
#
# What it does, in order (each download is resumable and sha256-verified; see the README "Installer" section):
#   1 preflight    macOS 14+ (15 for Hands of Horus), Apple silicon, the wake word (1–3 words, letters only), room on disk
#   2 download     the release parts (≤1.9 GB each) → each part's sha256 → the whole archive's sha256 → unpacked into a
#                  staging folder beside the target → the app's bundle id and code signature checked
#   3 prerequisites Apple's Command Line Tools and Homebrew when missing (official package, sha256-pinned; macOS asks
#                  for your password once, in its own dialog)
#   4 tools        Ollama (official build, sha256-pinned) → inventory existing model digests (no weight downloads)
#                  → Hands of Horus (Peekaboo), sox and Python via Homebrew → SearXNG
#   5 knowledge    inventory existing corpora and receipts in place; no bootstrap or corpus downloads
#   6 commit       Kingmaker.app, the cemented wake word (install.json + wake-word.txt, read-only) and the knowledge
#                  library are MOVED into place, journaled; any failure here moves everything back
#   7 launch       Kingmaker opens; the installer quits
#
# Kingmaker's own pieces (the app, its config, its library) are only ever moved into place at step 6, so a failure
# anywhere leaves none of them half-installed. Shared tools installed on the way (Ollama, Homebrew formulas,
# SearXNG) are each installed whole by their own installer and kept, with the verified download cache, so pressing the
# button again picks up where it stopped. The bundle id stays com.ronininc.solghost (macOS permissions carry over) and
# the data folder stays ~/Library/Application Support/sol-ghost (vault, knowledge index).
#
# Test-only switches: --with-tools (with --prefix: run the tool steps for real inside the prefix), KINGMAKER_PATH (the
# whole PATH), KINGMAKER_OLLAMA_URL, KINGMAKER_GITHUB_API, KINGMAKER_FAIL_AT=<step> (fail on purpose at a step).

set -u
set -o pipefail
umask 022
export LC_ALL=C
export COPYFILE_DISABLE=1

HERE="$(cd "$(dirname "$0")" && pwd -P)"
if [ -n "${KINGMAKER_PATH:-}" ]; then export PATH="$KINGMAKER_PATH"; else export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin${PATH:+:$PATH}"; fi

GUARD_INSTALLED_UPDATE=0
REMOTE_NO_PROMPT=0
WAKE=""; TERMS=""; MANIFEST="$HERE/kingmaker-manifest.json"; SOURCE=""; BASE_URL=""; PREFIX=""; WITH_TOOLS=0; TOOLS_ONLY=0; NO_LAUNCH=0; INSPECT=0
# The pinned release-signing public key (build-installer.sh ships it beside engine.sh) and whether an unsigned release
# is refused on first install and updates alike. --require-signed remains a compatible no-op.
RELEASE_PUBKEY="$HERE/kingmaker-release-public.pem"; REQUIRE_SIGNED="${KINGMAKER_REQUIRE_SIGNED:-0}"
while [ $# -gt 0 ]; do
  case "$1" in
    --wake-word) WAKE="${2:-}"; shift 2 ;;
    --guard-installed-update) GUARD_INSTALLED_UPDATE=1; shift ;;
    --remote-no-prompt) REMOTE_NO_PROMPT=1; shift ;;
    --manifest) MANIFEST="${2:-}"; shift 2 ;;
    --require-signed) REQUIRE_SIGNED=1; shift ;;
    --source) SOURCE="${2:-}"; shift 2 ;;
    --base-url) BASE_URL="${2:-}"; shift 2 ;;
    --prefix) PREFIX="${2:-}"; shift 2 ;;
    --with-tools) WITH_TOOLS=1; shift ;;
    --tools-only) TOOLS_ONLY=1; shift ;;
    --no-launch) NO_LAUNCH=1; shift ;;
    --inspect) INSPECT=1; shift ;;
    --terms-accepted) TERMS="${2:-}"; shift 2 ;; # sha256 of the TERMS.md the install screen showed (the terms hook)
    *) echo "engine.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

# Remote updates may not install machine software, request privileges, or ask macOS to quit an app.
# Authorization and signed-release validation remain the existing install guard's responsibility.
if [ "$REMOTE_NO_PROMPT" = 1 ]; then
  if [ "$GUARD_INSTALLED_UPDATE" != 1 ] || [ "$REQUIRE_SIGNED" != 1 ] || [ -n "$PREFIX" ] || [ "$WITH_TOOLS" = 1 ]; then
    echo "Remote update requires the guarded signed installed-app path, without tool installation." >&2
    exit 2
  fi
fi

if [ "$TOOLS_ONLY" = 1 ] && [ "$GUARD_INSTALLED_UPDATE" = 1 ]; then
  echo "engine.sh: --tools-only installs shared tools; it is no way to update Kingmaker." >&2
  exit 2
fi

# ── output: one "@@km {json}" line per event (the installer reads these), plus a plain line for people ──────────────
json_str() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\t'/ }"; s="${s//$'\n'/ }"; s="${s//$'\r'/ }"
  printf '"%s"' "$s"
}
say() { printf '%s\n' "$*"; }
event() { printf '@@km %s\n' "$1"; }
PHASE_BASE=0; PHASE_SPAN=0; PHASE_LABEL=""
phase() { # phase <base%> <span%> <label>
  PHASE_BASE="$1"; PHASE_SPAN="$2"; PHASE_LABEL="$3"
  # --tools-only has nothing before 47 (checking the app), so its bar begins there.
  if [ "$TOOLS_ONLY" = 1 ]; then PHASE_BASE=$(($1 < 47 ? 0 : ($1 - 47) * 100 / 53)); PHASE_SPAN=$(($2 * 100 / 53)); fi
  say "▸ $3"
  event "{\"t\":\"progress\",\"pct\":$PHASE_BASE,\"label\":$(json_str "$3"),\"detail\":\"\"}"
}
progress() { # progress <fraction 0..1> [detail]
  local pct
  pct="$(awk -v b="$PHASE_BASE" -v s="$PHASE_SPAN" -v f="$1" 'BEGIN { if (f < 0) f = 0; if (f > 1) f = 1; printf "%.1f", b + s * f }')"
  event "{\"t\":\"progress\",\"pct\":$pct,\"label\":$(json_str "$PHASE_LABEL"),\"detail\":$(json_str "${2:-}")}"
}
note() { say "  · $*"; event "{\"t\":\"note\",\"text\":$(json_str "$*")}"; }
gb() { awk -v b="$1" 'BEGIN { printf "%.1f GB", b / 1000000000 }'; }

# ── the manifest ─────────────────────────────────────────────────────────────────────────────────────────────────
mf() { plutil -extract "$1" raw -o - "$MANIFEST" 2>/dev/null; }
mfn() { local v; v="$(mf "$1")" || { echo 0; return; }; case "$v" in ''|*[!0-9]*) echo 0 ;; *) echo "$v" ;; esac; }

fsize() { stat -f %z "$1" 2>/dev/null || echo 0; }
sha256() { shasum -a 256 "$1" 2>/dev/null | awk '{print $1}'; }

# ── the signing pin ─────────────────────────────────────────────────────────────────────────────────────────────
# The certificates a Kingmaker may be signed by (lib/release-identity.mjs): the pin this installer carries
# (release-identity.json beside engine.sh — its primary sha1 plus any alsoAccepted entries; dual-accept since
# the Developer ID repair release, owner's ruling 2026-11-28: the Kingmaker Release certificate and the
# Developer ID certificate are both Ronin Inc.'s) and, on an update, the leaf of the Kingmaker already on this
# Mac (KINGMAKER_EXPECT_LEAF, handed down by lib/update.mjs — never taken from the download). Prints the
# codesign requirement naming the bundle and ANY of those leaves; with exactly one leaf it prints the
# historical single-leaf form. Prints nothing when no sound pin exists (callers then skip, or refuse).
KM_PINS=""
_pin_add() {
  local u
  case "$1" in *[!0-9A-Fa-f]*|"") return 0 ;; *) [ ${#1} -eq 40 ] || return 0 ;; esac
  u="$(printf '%s' "$1" | tr 'a-f' 'A-F')"
  case " $KM_PINS " in *" $u "*) return 0 ;; esac
  KM_PINS="${KM_PINS:+$KM_PINS }$u"
}
pin_requirement() {
  local p i extra req n
  KM_PINS=""
  _pin_add "${KINGMAKER_EXPECT_LEAF:-}"
  _pin_add "$(plutil -extract sha1 raw -o - "$HERE/release-identity.json" 2>/dev/null || true)"
  i=0
  while :; do
    extra="$(plutil -extract "alsoAccepted.$i.sha1" raw -o - "$HERE/release-identity.json" 2>/dev/null || true)"
    [ -n "$extra" ] || break
    _pin_add "$extra"
    i=$((i + 1))
  done
  [ -n "$KM_PINS" ] || return 0
  req=""; n=0
  for p in $KM_PINS; do
    n=$((n + 1))
    if [ -z "$req" ]; then req="certificate leaf = H\"$p\""; else req="$req or certificate leaf = H\"$p\""; fi
  done
  [ "$n" -gt 1 ] && req="($req)"
  printf 'identifier "com.ronininc.solghost" and %s' "$req"
}

# ── where things go ──────────────────────────────────────────────────────────────────────────────────────────────
REAL_HOME="$HOME"
if [ -n "$PREFIX" ]; then
  mkdir -p "$PREFIX" || { echo "cannot create $PREFIX" >&2; exit 2; }
  PREFIX="$(cd "$PREFIX" && pwd -P)"
  H="$PREFIX/home"; APPS="$PREFIX/Applications"
  if [ "$WITH_TOOLS" = 1 ]; then TOOLS_LIVE=1; SYS_HOME="$H"; SYS_APPS="$APPS"; else TOOLS_LIVE=0; SYS_HOME="$REAL_HOME"; SYS_APPS="/Applications"; fi
else
  H="$HOME"
  if [ -w /Applications ]; then APPS="/Applications"; else APPS="$HOME/Applications"; fi
  TOOLS_LIVE=1; SYS_HOME="$HOME"; SYS_APPS="/Applications"
fi
APP_NAME="Kingmaker.app"
TARGET_APP="$APPS/$APP_NAME"
DATA="$H/Library/Application Support/sol-ghost"
STAGE="$APPS/.kingmaker-install"
DSTAGE="$DATA/.install-staging"
KNOW_TARGET="$DATA/runtime/data/knowledge/sources"
KNOW_STAGE="$DSTAGE/knowledge/sources"
if [ "$REMOTE_NO_PROMPT" = 1 ]; then
  [ -d "$TARGET_APP" ] && [ -w "$APPS" ] && [ -d "$DATA" ] && [ -w "$DATA" ] || {
    echo "Remote update stopped: current account cannot replace the existing app and data without elevation." >&2
    exit 2
  }
  TOOLS_LIVE=0
  export KINGMAKER_NO_TAILSCALE=1
fi
OLLAMA_URL="${KINGMAKER_OLLAMA_URL:-http://127.0.0.1:11434}"
GITHUB_API="${KINGMAKER_GITHUB_API:-https://api.github.com}"

installed_apps() { # every Kingmaker.app copy, without repeating the same Applications folder
  local d seen=""
  for d in "$APPS" "$H/Applications"; do
    case "$seen" in *"|$d|"*) continue ;; esac; seen="$seen|$d|"
    [ -d "$d/$APP_NAME" ] && echo "$d/$APP_NAME"
  done
}
installed_app() { # the preferred installed Kingmaker.app, or nothing
  local first
  first="$(installed_apps | head -1)"
  [ -n "$first" ] || return 1
  echo "$first"
}
legacy_apps() { # older "Sol Ghost.app" copies (same product, same bundle id), one per line
  local d seen=""
  for d in "$APPS" "$H/Applications"; do
    case "$seen" in *"|$d|"*) continue ;; esac; seen="$seen|$d|"
    [ -d "$d/Sol Ghost.app" ] && echo "$d/Sol Ghost.app"
  done
}
cemented_word() { [ -f "$DATA/install.json" ] && plutil -extract wakeWord raw -o - "$DATA/install.json" 2>/dev/null; }

# This Mac, as information for the install screen: its memory (GiB as sold) and chip. Nothing is
# picked from these numbers. Model pins are available options; installation downloads no weights.
MEM_GB="$(sysctl -n hw.memsize 2>/dev/null | awk '{ printf "%d", $1 / 1073741824 + 0.5 }')"; [ -n "$MEM_GB" ] || MEM_GB=8
CHIP="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || true)"

if [ "$INSPECT" = 1 ]; then
  app="$(installed_app)"; word=""; [ -n "$app" ] && word="$(cemented_word)"
  legacy="$(legacy_apps | head -1)"
  free_gb="$(df -k "$HOME" 2>/dev/null | awk 'NR==2 { printf "%.1f", $4 / 1000000 * 1.024 }')"
  printf '{"installed":%s,"app":%s,"legacyApp":%s,"cemented":%s,"wakeWord":%s,"release":%s,"version":%s,"memGb":%s,"chip":%s,"freeGb":%s}\n' \
    "$([ -n "$app" ] && echo true || echo false)" "$(json_str "$app")" "$(json_str "$legacy")" \
    "$([ -n "$word" ] && echo true || echo false)" "$(json_str "$word")" "$(json_str "$(mf tag)")" "$(json_str "$(mf version)")" \
    "$MEM_GB" "$(json_str "$CHIP")" "${free_gb:-0}"
  exit 0
fi

# ── failure, rollback, cleanup ───────────────────────────────────────────────────────────────────────────────────
COMMITTING=0; BG_PID=""; LOCKED=0; LOG=""; AUTH_HEADER=""
JOURNAL="$STAGE/journal"
jot() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-}" >> "$JOURNAL"; }
rollback() {
  [ -f "$JOURNAL" ] || return 0
  say "  ↺ putting everything back"
  local kind a b
  tail -r "$JOURNAL" | while IFS=$'\t' read -r kind a b; do
    case "$kind" in
      moved) [ -e "$b" ] && { rm -rf "$a" 2>/dev/null; mv "$b" "$a"; } ;;
      created) rm -rf "$a" ;;
    esac
  done
  rm -f "$JOURNAL"
}
cleanup() {
  # Stop any active release/tool transfer and its children.
  [ -n "$BG_PID" ] && { pkill -TERM -P "$BG_PID" 2>/dev/null; kill "$BG_PID" 2>/dev/null; }
  [ -n "$AUTH_HEADER" ] && rm -f "$AUTH_HEADER"
  [ -n "${GH_HDR:-}" ] && rm -f "$GH_HDR"
  # Without the lock this folder belongs to another run, which may have the owner's old Kingmaker lying in it.
  [ "$LOCKED" = 1 ] && rm -rf "$STAGE/unpack" "$STAGE/ollama" "$STAGE/launcher" "$STAGE/old" "$STAGE/whole.fifo" "$STAGE/model-availability.json" "$STAGE/knowledge-availability.json" "$DSTAGE/config" "$STAGE/lock"
  rmdir "$STAGE" 2>/dev/null
  true
}
fail() {
  local msg="$1"
  say "✗ $msg"
  if [ "$COMMITTING" = 1 ]; then rollback; COMMITTING=0; fi
  cleanup
  event "{\"t\":\"failed\",\"message\":$(json_str "$msg"),\"log\":$(json_str "$LOG"),\"nothingInstalled\":true}"
  exit 1
}
fail_at() { [ "${KINGMAKER_FAIL_AT:-}" = "$1" ] && fail "stopped on purpose at $1 (KINGMAKER_FAIL_AT)"; true; }
trap 'fail "Cancelled."' INT TERM HUP
# An update holds Kingmaker's update lock while this runs (lib/update.mjs hands it to this process): give it back when
# this ends, installed or not, so the next update never waits on a finished one.
# --tools-only is never that installer, so a lock it finds is somebody else's.
[ "$TOOLS_ONLY" = 1 ] || trap 'rm -f "$DATA/update.lock"' EXIT

run_logged() { "$@" >> "$LOG" 2>&1; }

# ── 1 preflight ──────────────────────────────────────────────────────────────────────────────────────────────────
phase 0 1 "Checking this Mac"
[ -f "$MANIFEST" ] || fail "This installer carries no release manifest ($MANIFEST)."
SCHEMA="$(mf schema)"; [ "$SCHEMA" = "kingmaker.release/1" ] || fail "The release manifest is not one this installer understands ($SCHEMA)."
TAG="$(mf tag)"; VERSION="$(mf version)"; REPO="$(mf repo)"
case "$TAG" in ''|*[!A-Za-z0-9._-]*) fail "The release manifest has no usable tag." ;; esac
CACHE="$H/Library/Caches/Kingmaker Installer/$TAG"
mkdir -p "$CACHE/parts" || fail "Cannot write the download cache ($CACHE)."
LOG="$CACHE/install.log"
printf '\n=== %s Kingmaker %s install (prefix %s) ===\n' "$(date -u +%FT%TZ)" "$TAG" "${PREFIX:-none}" >> "$LOG"

# Release signature: prove this manifest is the operator's before trusting any sha256 in it. The manifest's sha256
# values are only as trustworthy as the manifest itself; a compromised update host (or a rebuilt installer) could swap
# the payload AND its hashes together. The detached signature ($MANIFEST.sig), verified against the pinned public key
# with stock macOS openssl, is what a thief cannot forge without the OFFLINE private key. See lib/release-signing.mjs.
#   - signature present + verifies  → trusted, proceed.
#   - signature present + fails     → refuse, always (tampering, or wrong key).
#   - signature absent              → refuse, including first install.
RELEASE_VERIFIED=0
verify_release_signature() {
  local sig="$MANIFEST.sig" bin="$CACHE/.manifest.sig.bin"
  [ -s "$RELEASE_PUBKEY" ] || fail "No pinned release key in this installer; refusing an unverifiable release."
  [ -s "$sig" ] || fail "This release is not signed. Refusing it."
  command -v openssl >/dev/null 2>&1 || fail "Cannot verify the release signature: openssl is not available on this Mac."
  base64 -D -i "$sig" -o "$bin" 2>>"$LOG" || base64 -d -i "$sig" -o "$bin" 2>>"$LOG" || fail "The release signature is not valid base64."
  if openssl dgst -sha256 -sigopt rsa_padding_mode:pss -sigopt rsa_pss_saltlen:-1 -verify "$RELEASE_PUBKEY" -signature "$bin" "$MANIFEST" >>"$LOG" 2>&1; then
    rm -f "$bin"
    RELEASE_VERIFIED=1
    note "Release signature verified: this is Ronin Inc.'s own $TAG."
  else
    rm -f "$bin"
    fail "The release signature does NOT match Ronin Inc.'s key. This copy has been altered or did not come from Ronin Inc. Refusing to install it."
  fi
}
verify_release_signature

validate_wake() {
  local w word n=0 lower
  w="$(printf '%s' "$1" | tr -s ' \t\n' '   ' | sed -e 's/^ *//' -e 's/ *$//')"
  [ -n "$w" ] && [ ${#w} -le 32 ] || return 1
  set -f
  for word in $w; do
    n=$((n + 1))
    case "$word" in *[!A-Za-z]*) set +f; return 1 ;; esac
    if [ ${#word} -lt 2 ] || [ ${#word} -gt 20 ]; then set +f; return 1; fi
  done
  set +f
  [ "$n" -ge 1 ] && [ "$n" -le 3 ] || return 1
  lower="$(printf '%s' "$w" | tr 'A-Z' 'a-z')"
  case "$lower" in yes|no|cancel|stop|quit|exit|ok|okay|hey|hi|sleep|wake|"wake up"|mute|go|"go ahead"|confirm) return 1 ;; esac
  WAKE="$w"
}
if [ "$TOOLS_ONLY" = 1 ]; then
  STAGED_APP="$(installed_app)" || fail "Kingmaker is not installed on this Mac. Install it first; its tools come with it."
  WAKE="$(cemented_word)"
fi
[ "$TOOLS_ONLY" = 1 ] || validate_wake "$WAKE" || fail "The wake word must be 1 to 3 words, letters only, and not a command word (got \"$WAKE\")."
case "$TERMS" in "") ;; *[!0-9a-f]*) fail "The accepted terms must be named by their sha256." ;; *) [ ${#TERMS} -eq 64 ] || fail "The accepted terms must be named by their sha256." ;; esac

# macOS 14 is the floor: Ollama dropped 13 (0.12.4), and the voice runs on 14's Neural Engine API. Hands of Horus
# (Peekaboo) needs 15; on 14 it is left out, said plainly, and the rest installs (the brew step below).
MACOS="$(sw_vers -productVersion 2>/dev/null || echo 0)"
if [ -z "$PREFIX" ] || [ "$WITH_TOOLS" = 1 ]; then
  [ "${MACOS%%.*}" -ge 14 ] 2>/dev/null || fail "Kingmaker needs macOS 14 (Sonoma) or newer; this Mac has macOS $MACOS. Update it in System Settings → General → Software Update, then run this installer again."
  [ "$(uname -m)" = "arm64" ] || fail "Kingmaker needs an Apple silicon Mac (this one is $(uname -m))."
fi

# A second installer on the same target would fight this one.
mkdir -p "$STAGE" || fail "Cannot write to $APPS."
if mkdir "$STAGE/lock" 2>/dev/null; then LOCKED=1; echo $$ > "$STAGE/lock/pid"; else
  other="$(cat "$STAGE/lock/pid" 2>/dev/null)"
  if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then fail "Another Kingmaker install is running (pid $other)."; fi
  rm -rf "$STAGE/lock"; mkdir "$STAGE/lock" && LOCKED=1 && echo $$ > "$STAGE/lock/pid"
fi
rm -rf "$STAGE/unpack" "$STAGE/old" "$JOURNAL"

# Cemented: an installed Kingmaker keeps its wake word. Changing it means deleting Kingmaker and installing again.
KEEP_CONFIG=0
if [ "$TOOLS_ONLY" = 0 ] && existing_app="$(installed_app)"; then
  existing="$(cemented_word)"
  if [ -n "$existing" ]; then
    if [ "$(printf '%s' "$existing" | tr 'A-Z' 'a-z')" != "$(printf '%s' "$WAKE" | tr 'A-Z' 'a-z')" ]; then
      fail "Kingmaker is installed with the wake word \"$existing\", cemented at install. To change it, delete Kingmaker (move $existing_app to the Trash) and run this installer again."
    fi
    KEEP_CONFIG=1; WAKE="$existing"
    note "Updating Kingmaker; the wake word stays \"$existing\" (cemented)."
  fi
fi

PART_COUNT="$(mfn parts)"; [ "$PART_COUNT" -ge 1 ] || fail "The release manifest lists no parts."
ARCHIVE_SIZE="$(mfn app.size)"; ARCHIVE_SHA="$(mf app.sha256)"; BUNDLE_ID="$(mf app.bundleId)"
UNPACKED="$(mfn app.unpackedBytes)"; [ "$UNPACKED" -gt 0 ] || UNPACKED=$((ARCHIVE_SIZE * 3 / 2))
if [ "$TOOLS_ONLY" = 1 ]; then PART_COUNT=0; ARCHIVE_SIZE=0; UNPACKED=0   # nothing of Kingmaker itself is loaded
else note "Release $TAG (Kingmaker $VERSION): $PART_COUNT part(s), $(gb "$ARCHIVE_SIZE") to download, $(gb "$UNPACKED") installed; this Mac has ${MEM_GB} GB of memory."; fi

# Tool lookups (Ollama, brew, python, a formula's binary): PATH, then the usual app folders.
find_ollama() {
  local p
  p="$(command -v ollama 2>/dev/null)" && { echo "$p"; return 0; }
  for p in "$SYS_APPS/Ollama.app/Contents/Resources/ollama" "$SYS_HOME/Applications/Ollama.app/Contents/Resources/ollama"; do [ -x "$p" ] && { echo "$p"; return 0; }; done
  return 1
}
python_ok() {
  local p
  for p in python3.13 python3.12 python3.11 python3.10 python3; do
    command -v "$p" >/dev/null 2>&1 || continue
    [ "$(command -v "$p")" = "/usr/bin/python3" ] && ! xcode-select -p >/dev/null 2>&1 && continue # the stub would pop a dialog
    "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1 && return 0
  done
  return 1
}
ollama_up() { curl -fsS --max-time 5 "$OLLAMA_URL/api/tags" -o "$1" 2>/dev/null; }
installed_digest() { # installed_digest <tags.json> <model name> → its digest, or nothing
  local n i name
  n="$(plutil -extract models raw -o - "$1" 2>/dev/null)" || return 1
  i=0
  while [ "$i" -lt "${n:-0}" ]; do
    name="$(plutil -extract "models.$i.name" raw -o - "$1" 2>/dev/null)"
    [ "$name" = "$2" ] && { plutil -extract "models.$i.digest" raw -o - "$1" 2>/dev/null | sed 's/^sha256://'; return 0; }
    i=$((i + 1))
  done
  return 1
}
# Room: what is still to download and unpack, plus 2 GB.
CACHED=0; i=0
while [ "$i" -lt "$PART_COUNT" ]; do
  name="$(mf "parts.$i.name")"; sha="$(mf "parts.$i.sha256")"
  [ "$(cat "$CACHE/parts/$name.ok" 2>/dev/null)" = "$sha" ] && CACHED=$((CACHED + $(fsize "$CACHE/parts/$name")))
  i=$((i + 1))
done
NEED=$((ARCHIVE_SIZE - CACHED + UNPACKED + 2000000000))
# Existing corpora are inventoried later; no corpus bytes enter installation sizing.
if [ "$TOOLS_LIVE" = 1 ] && ! find_ollama >/dev/null; then NEED=$((NEED + 2 * $(mfn ollama.size))); fi
FREE=$(( $(df -k "$APPS" | awk 'NR==2 {print $4}') * 1024 ))
if [ "$FREE" -lt "$NEED" ]; then
  if [ "$TOOLS_LIVE" = 1 ]; then fail "Kingmaker needs about $(gb "$NEED") free; this Mac has $(gb "$FREE"). Free some space and $([ "$TOOLS_ONLY" = 1 ] && echo "try" || echo "press Download & Install") again."; fi
  note "A real install would need about $(gb "$NEED") free; $(gb "$FREE") is free here."
fi
fail_at preflight

if [ "$TOOLS_ONLY" = 0 ]; then
# Self-enrollment (operator 2026-10-08: "anyone who downloads it auto gets a Mac key … as easy as possible"): an
# installer that carries enroll.json ({"url", "code"}) asks the update host for THIS Mac's own key, so nobody pastes
# anything. The Mac is named only by a sha256 of its hardware UUID (never the UUID itself, never its computer name:
# that is often a person's name, the owner 2026-10-17); the key comes back once and is kept only in update.json (0600).
# A Mac that already has update.json keeps its key.
ENROLL_FILE="$HERE/enroll.json"
# A Mac that already has update.json (a reinstall) downloads with its own key; otherwise it enrolls first. Either
# way, with no --source/--base-url the release comes from the update host, not GitHub (no sign-in needed). If the
# update host cannot serve a file, that file falls back to the GitHub release (see github_fetch below); the key
# itself is never changed by the engine.
if [ -z "${KINGMAKER_UPDATE_KEY:-}" ] && [ -s "$DATA/update.json" ] && [ -z "$PREFIX" ]; then
  KINGMAKER_UPDATE_URL="$(plutil -extract url raw -o - "$DATA/update.json" 2>/dev/null || true)"; KINGMAKER_UPDATE_KEY="$(plutil -extract key raw -o - "$DATA/update.json" 2>/dev/null || true)"
fi
if [ -z "${KINGMAKER_UPDATE_KEY:-}" ] && [ -s "$ENROLL_FILE" ] && [ -z "$PREFIX" ]; then
  E_URL="$(plutil -extract url raw -o - "$ENROLL_FILE" 2>/dev/null || true)"; E_CODE="$(plutil -extract code raw -o - "$ENROLL_FILE" 2>/dev/null || true)"
  DEV="$(ioreg -rd1 -c IOPlatformExpertDevice | awk -F'"' '/IOPlatformUUID/{print $4}' | shasum -a 256 | cut -c1-64)"
  if [ -n "$E_URL" ] && [ -n "$E_CODE" ]; then
    EH="$CACHE/.enroll-header"; ( umask 077; printf 'Authorization: Bearer %s\n' "$E_CODE" > "$EH" )
    if curl -fsS --max-time 30 -H @"$EH" -H 'content-type: application/json' -X POST "${E_URL%/}/enroll" \
         -d "{\"device\":\"$DEV\",\"installId\":\"$(uuidgen 2>/dev/null | tr 'A-Z' 'a-z')\"}" -o "$CACHE/.enroll.json" 2>>"$LOG"; then
      KINGMAKER_UPDATE_URL="$(plutil -extract url raw -o - "$CACHE/.enroll.json")"; KINGMAKER_UPDATE_KEY="$(plutil -extract key raw -o - "$CACHE/.enroll.json")"
      note "This Mac is enrolled for Kingmaker updates."
      # Hand the signed install certificate to the Ronin Launcher by storing it where the launcher reads it: a login
      # Keychain generic password (service com.ronininc.ronin-launcher, account kingmaker-install-cert — see the
      # launcher's cert.rs keychain_get). Without this the launcher never receives the cert and the genuine-copy cert
      # check stays inactive. Best-effort: a failure here never fails the install.
      if plutil -extract cert.payload raw -o - "$CACHE/.enroll.json" >/dev/null 2>&1; then
        plutil -extract cert json -o "$CACHE/.cert.json" -- "$CACHE/.enroll.json" >/dev/null 2>&1 \
          && security add-generic-password -U -s "com.ronininc.ronin-launcher" -a "kingmaker-install-cert" \
               -w "$(cat "$CACHE/.cert.json")" >/dev/null 2>>"$LOG" \
          && note "Stored this Mac's Ronin install certificate."
        rm -f "$CACHE/.cert.json"
      fi
    else note "Couldn't enroll this Mac for updates (it still works; run the installer again to retry)."; fi
    rm -f "$EH" "$CACHE/.enroll.json"
  fi
fi
if [ -z "$SOURCE" ] && [ -z "$BASE_URL" ] && [ -n "${KINGMAKER_UPDATE_URL:-}" ] && [ -n "${KINGMAKER_UPDATE_KEY:-}" ]; then
  BASE_URL="${KINGMAKER_UPDATE_URL%/}/$TAG"
fi

# ── 2 download + verify + unpack ─────────────────────────────────────────────────────────────────────────────────
TOKEN=""
if [ -z "$SOURCE" ] && [ -z "$BASE_URL" ]; then
  TOKEN="${KINGMAKER_GITHUB_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"
  [ -z "$TOKEN" ] && command -v gh >/dev/null 2>&1 && TOKEN="$(gh auth token 2>/dev/null || true)"
fi
if [ -n "$TOKEN" ]; then
  # A private release (a fork's, or a pre-release): assets come through the API with a token, which goes in a
  # 0600 header file (never on a command line, never in a URL) and is removed on exit.
  AUTH_HEADER="$CACHE/.auth-header"
  ( umask 077; printf 'Authorization: Bearer %s\n' "$TOKEN" > "$AUTH_HEADER" )
  curl -fsSL --max-time 60 -H @"$AUTH_HEADER" -H "Accept: application/vnd.github+json" "$GITHUB_API/repos/$REPO/releases/tags/$TAG" -o "$CACHE/release.json" 2>>"$LOG" \
    || fail "Could not read release $TAG of $REPO with the GitHub sign-in on this Mac (gh auth login, or KINGMAKER_GITHUB_TOKEN)."
fi
# The update host (kingmaker update): a release folder behind the update key, which comes in the environment and goes
# in the same 0600 header file, never on a command line or in a URL.
if [ -n "$BASE_URL" ] && [ -n "${KINGMAKER_UPDATE_KEY:-}" ]; then
  AUTH_HEADER="$CACHE/.auth-header"
  ( umask 077; printf 'Authorization: Bearer %s\n' "$KINGMAKER_UPDATE_KEY" > "$AUTH_HEADER" )
fi
fi
asset_id() { # asset_id <name> → the release asset's API id
  local n i
  n="$(plutil -extract assets raw -o - "$CACHE/release.json" 2>/dev/null)" || return 1
  i=0
  while [ "$i" -lt "${n:-0}" ]; do
    [ "$(plutil -extract "assets.$i.name" raw -o - "$CACHE/release.json" 2>/dev/null)" = "$1" ] && { plutil -extract "assets.$i.id" raw -o - "$CACHE/release.json"; return 0; }
    i=$((i + 1))
  done
  return 1
}

# ── the GitHub fallback ──────────────────────────────────────────────────────────────────────────────────────────
# The update host is the primary source when this Mac has an update key; GitHub is the fallback for any file the
# update host cannot serve (a stale update key, a release the host does not carry yet). Resolved lazily: the
# token, its 0600 header file and the release's asset list are only fetched when a fallback actually happens.
GH_HDR=""; GH_RESOLVED=0; GH_TOKEN_VAL=""
resolve_github() {
  [ "$GH_RESOLVED" = 1 ] && return 0
  GH_RESOLVED=1
  GH_TOKEN_VAL="${KINGMAKER_GITHUB_TOKEN:-${GH_TOKEN:-${GITHUB_TOKEN:-}}}"
  [ -z "$GH_TOKEN_VAL" ] && command -v gh >/dev/null 2>&1 && GH_TOKEN_VAL="$(gh auth token 2>/dev/null || true)"
  if [ -n "$GH_TOKEN_VAL" ]; then
    GH_HDR="$CACHE/.gh-auth-header"
    ( umask 077; printf 'Authorization: Bearer %s\n' "$GH_TOKEN_VAL" > "$GH_HDR" )
    if [ ! -s "$CACHE/release.json" ]; then
      curl -fsSL --max-time 60 -H @"$GH_HDR" -H "Accept: application/vnd.github+json" "$GITHUB_API/repos/$REPO/releases/tags/$TAG" -o "$CACHE/release.json" 2>>"$LOG" \
        || { echo "GitHub fallback: could not read release $TAG of $REPO through the API; the public download URL remains." >> "$LOG"; rm -f "$CACHE/release.json"; }
    fi
  fi
  return 0
}
# github_fetch <dest> <sha256> <size> <asset name> <bytes already counted> <bytes in this phase>: fetch one file
# from the GitHub release — through the API with the token when one resolves, else the public download URL.
github_fetch() {
  local dest="$1" sha="$2" size="$3" name="$4" before="$5" total="$6" src auth=0 id saved_hdr rc
  resolve_github
  if [ -n "$GH_TOKEN_VAL" ] && [ -s "$CACHE/release.json" ] && id="$(asset_id "$name")"; then
    src="$GITHUB_API/repos/$REPO/releases/assets/$id"; auth=1
  else
    src="https://github.com/$REPO/releases/download/$TAG/$name"
  fi
  saved_hdr="$AUTH_HEADER"
  [ "$auth" = 1 ] && AUTH_HEADER="$GH_HDR"
  fetch "$dest" "$sha" "$size" "$src" "$auth" "$before" "$total"; rc=$?
  AUTH_HEADER="$saved_hdr"
  return "$rc"
}

# fetch <dest> <sha256> <size> <url|file> <auth 0|1> <bytes already counted> <bytes in this phase>
# Resumable and verified: a cut-off transfer is resumed from where it stopped (curl -C -, a Range request), up to 4
# times. A complete file whose SHA-256 is wrong is refused. The file lands at <dest> only
# when its size and sha256 match; a half-done <dest>.partial is kept for the next press of the button.
# A failed fetch also reports WHY, so callers can name the real cause instead of blaming the sha256 for a download
# that never arrived: FETCH_KIND is sha|http|conn|short|range, FETCH_HTTP the last HTTP status curl saw (""
# for a local source), FETCH_CAUSE a plain-language cause that names the source.
FETCH_KIND=""; FETCH_HTTP=""; FETCH_CAUSE=""
host_of() { case "$1" in *://*) local h="${1#*://}"; printf '%s' "${h%%/*}" ;; /*) printf 'the local source folder' ;; *) printf '%s' "$1" ;; esac }
fetch() {
  local dest="$1" sha="$2" size="$3" src="$4" auth="$5" before="$6" total="$7" part rc have short=0
  FETCH_KIND=""; FETCH_HTTP=""; FETCH_CAUSE=""
  if [ -f "$dest" ] && [ "$(cat "$dest.ok" 2>/dev/null)" = "$sha" ]; then
    if [ "$(fsize "$dest")" = "$size" ] && [ "$(sha256 "$dest")" = "$sha" ]; then return 0; fi
    FETCH_KIND="sha"; FETCH_CAUSE="the cached file no longer matches its signed pin"
    return 1
  fi
  rm -f "$dest" "$dest.ok"
  part="$dest.partial"
  while [ "$short" -lt 4 ]; do
    have="$(fsize "$part")"; [ "$have" -gt "$size" ] && { rm -f "$part"; have=0; }
    if [ "$have" -lt "$size" ]; then
      rm -f "$part.httpcode"
      case "$src" in
        /*) { cp -c "$src" "$part" 2>/dev/null || cp "$src" "$part"; } 2>>"$LOG" & ;; # a local folder: an APFS clone when it can (no extra disk)
        *) if [ "$auth" = 1 ]; then curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -C - -H @"$AUTH_HEADER" -H "Accept: application/octet-stream" -o "$part" -w '%{http_code}' "$src" > "$part.httpcode" 2>>"$LOG" &
           else curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -C - -o "$part" -w '%{http_code}' "$src" > "$part.httpcode" 2>>"$LOG" & fi ;;
      esac
      BG_PID=$!
      while kill -0 "$BG_PID" 2>/dev/null; do
        have="$(fsize "$part")"
        progress "$(awk -v a="$before" -v h="$have" -v t="$total" 'BEGIN { print (t > 0) ? (a + h) / t : 0 }')" "$(gb $((before + have))) of $(gb "$total")"
        sleep 0.25
      done
      wait "$BG_PID"; rc=$?; BG_PID=""
      [ -f "$part.httpcode" ] && FETCH_HTTP="$(cat "$part.httpcode" 2>/dev/null)"
      if [ "$rc" = 33 ] || [ "$rc" = 36 ]; then FETCH_KIND="range"; FETCH_CAUSE="the server at $(host_of "$src") refused the resumed transfer"; rm -f "$part"; short=$((short + 1)); continue; fi # that server cannot resume: start over
    fi
    have="$(fsize "$part")"
    if [ "$have" = "$size" ]; then
      [ "$(sha256 "$part")" = "$sha" ] && { rm -f "$part.httpcode"; mv "$part" "$dest" && echo "$sha" > "$dest.ok" && return 0; }
      FETCH_KIND="sha"; FETCH_CAUSE="it downloaded in full from $(host_of "$src") but the sha256 did not match"
      echo "sha256 mismatch for $(basename "$dest"); external injection refused" >> "$LOG"
      return 1
    else
      echo "transfer of $(basename "$dest") stopped at $have of $size bytes; resuming" >> "$LOG"
      case "$FETCH_HTTP" in
        ''|200|206) FETCH_KIND="short"; FETCH_CAUSE="the transfer from $(host_of "$src") kept stopping (last try reached $have of $size bytes)" ;;
        000) FETCH_KIND="conn"; FETCH_CAUSE="no connection to $(host_of "$src")" ;;
        *) FETCH_KIND="http"; FETCH_CAUSE="HTTP $FETCH_HTTP from $(host_of "$src")" ;;
      esac
      short=$((short + 1))
    fi
  done
  rm -f "$part.httpcode"
  [ -n "$FETCH_CAUSE" ] || { FETCH_KIND="short"; FETCH_CAUSE="the transfer from $(host_of "$src") did not complete"; }
  return 1
}

WHICH="unpacked"
if [ "$TOOLS_ONLY" = 1 ]; then
  WHICH="installed"
  phase 47 8 "Checking the installed Kingmaker"
  GOT_VERSION="$(plutil -extract CFBundleShortVersionString raw -o - "$STAGED_APP/Contents/Info.plist" 2>/dev/null)"
  [ "$GOT_VERSION" = "$VERSION" ] || fail "This Mac has Kingmaker $GOT_VERSION, and this installer brings the tools of $VERSION. Update Kingmaker, or use the installer of the version that is here."
else
phase 1 46 "Downloading Kingmaker"
DONE_BYTES=0; i=0
while [ "$i" -lt "$PART_COUNT" ]; do
  name="$(mf "parts.$i.name")"; sha="$(mf "parts.$i.sha256")"; size="$(mfn "parts.$i.size")"
  case "$name" in ''|*/*|.*) fail "The release manifest has a bad part name." ;; esac
  auth=0; primary="github"
  if [ -n "$SOURCE" ]; then src="$(cd "$SOURCE" && pwd -P)/$name"; primary="folder"
  elif [ -n "$BASE_URL" ]; then src="${BASE_URL%/}/$name"; [ -n "$AUTH_HEADER" ] && auth=1; primary="update"
  elif [ -n "$TOKEN" ]; then id="$(asset_id "$name")" || fail "Release $TAG has no asset $name."; src="$GITHUB_API/repos/$REPO/releases/assets/$id"; auth=1
  else src="https://github.com/$REPO/releases/download/$TAG/$name"; fi
  PHASE_LABEL="Downloading Kingmaker (part $((i + 1)) of $PART_COUNT)"
  if ! fetch "$CACHE/parts/$name" "$sha" "$size" "$src" "$auth" "$DONE_BYTES" "$ARCHIVE_SIZE"; then
    first_kind="$FETCH_KIND"; first_cause="$FETCH_CAUSE"
    if [ "$first_kind" = "sha" ]; then
      fail "External injection refused for $name: $first_cause."
    elif [ "$primary" = "update" ]; then
      # The update host could not serve this part (a stale update key, or a release the host does not carry):
      # fall back to the GitHub release before declaring the part failed. The update key is left exactly as it
      # was — the failover is noted in the log and on screen, never silent, and nothing on this Mac is rewritten.
      note "The update host could not serve $name ($first_cause); trying the GitHub release."
      echo "update host failed for $name ($first_cause); falling back to GitHub" >> "$LOG"
      if github_fetch "$CACHE/parts/$name" "$sha" "$size" "$name" "$DONE_BYTES" "$ARCHIVE_SIZE"; then
        note "GitHub served $name after the update host failed ($first_cause). The update key on this Mac may be stale; it was not changed."
        echo "failover: GitHub served $name after the update host failed ($first_cause)" >> "$LOG"
      else
        [ "$FETCH_KIND" != "sha" ] || fail "External injection refused for $name: $FETCH_CAUSE."
        fail "Part $name failed to download ($first_cause); the GitHub fallback also failed ($FETCH_CAUSE). The verified parts are kept: press Download & Install again to resume."
      fi
    elif [ "$primary" = "github" ] && [ -z "$TOKEN" ] && [ "$FETCH_HTTP" = "404" ]; then
      fail "Could not download $name (404): the release is not public, or it is private and this Mac needs a GitHub sign-in (gh auth login)."
    else
      fail "Part $name failed to download ($first_cause). The verified parts are kept: press Download & Install again to resume."
    fi
  fi
  DONE_BYTES=$((DONE_BYTES + size))
  i=$((i + 1))
done
progress 1 "$(gb "$ARCHIVE_SIZE") downloaded, every part verified"
fail_at download

phase 47 8 "Verifying and unpacking"
mkdir -p "$STAGE/unpack" || fail "Cannot write the staging folder."
rm -f "$STAGE/whole.fifo"; mkfifo "$STAGE/whole.fifo" || fail "Cannot create a pipe in the staging folder."
shasum -a 256 < "$STAGE/whole.fifo" | awk '{print $1}' > "$STAGE/whole.sha" &
SUM_PID=$!
# One pass: the parts, in order, go both to sha256 (the whole archive's pin) and to tar. tar's side drains whatever it
# does not read, so the hash always sees every byte. It runs in the background so the bar moves (by what has landed
# in staging) and Cancel stops it at once.
( ( i=0; while [ "$i" -lt "$PART_COUNT" ]; do cat "$CACHE/parts/$(mf "parts.$i.name")" || exit 1; i=$((i + 1)); done ) \
  | tee "$STAGE/whole.fifo" | { tar -x -z --xattrs -f - -C "$STAGE/unpack" 2>>"$LOG"; rc=$?; cat > /dev/null; exit "$rc"; } ) &
BG_PID=$!
while kill -0 "$BG_PID" 2>/dev/null; do
  landed=$(( $(du -sk "$STAGE/unpack" 2>/dev/null | awk '{print $1}') * 1024 ))
  progress "$(awk -v l="$landed" -v u="$UNPACKED" 'BEGIN { f = (u > 0) ? 0.55 * l / u : 0; print (f > 0.55) ? 0.55 : f }')" "$(gb "$landed") of $(gb "$UNPACKED") unpacked"
  sleep 2
done
wait "$BG_PID"; TAR_RC=$?; BG_PID=""
wait "$SUM_PID"
rm -f "$STAGE/whole.fifo"
GOT_SHA="$(cat "$STAGE/whole.sha" 2>/dev/null)"; rm -f "$STAGE/whole.sha"
[ "$TAR_RC" = 0 ] || fail "Unpacking Kingmaker failed (exit $TAR_RC; is the disk full?). The verified parts are kept; see $LOG."
if [ "$GOT_SHA" != "$ARCHIVE_SHA" ]; then
  rm -rf "$CACHE/parts"
  fail "The reassembled archive does not match the release's sha256 (got ${GOT_SHA:0:12}…). The download cache was cleared; press Download & Install again."
fi
progress 0.6 "archive sha256 verified"
STAGED_APP="$STAGE/unpack/$APP_NAME"
[ -d "$STAGED_APP" ] || fail "The archive does not contain $APP_NAME."
# The bytes are the release's own (every part and the whole matched the manifest this installer carries); a quarantine
# flag that rode along from the build machine is not part of the code seal and would only make macOS ask again.
xattr -dr com.apple.quarantine "$STAGED_APP" 2>/dev/null
fi
GOT_ID="$(plutil -extract CFBundleIdentifier raw -o - "$STAGED_APP/Contents/Info.plist" 2>/dev/null)"
[ "$GOT_ID" = "$BUNDLE_ID" ] || fail "The $WHICH app's bundle id is $GOT_ID, not $BUNDLE_ID."
codesign --verify --deep --strict "$STAGED_APP" >>"$LOG" 2>&1 || fail "The $WHICH Kingmaker.app fails its code signature check (codesign --verify --deep --strict)."
# The pinned signing certificates (lib/release-identity.mjs, pin_requirement above): only an app signed by
# one of them is installed. An update brings the pin from the Kingmaker already on this Mac
# (KINGMAKER_EXPECT_LEAF), never from the download; a first install from the ones this installer carries.
# A copy signed by anyone else never lands, and never inherits the owner's permissions.
PIN_REQ="$(pin_requirement)"
if [ -n "$PIN_REQ" ]; then
  /usr/bin/codesign --verify --deep --strict -R="$PIN_REQ" "$STAGED_APP" >>"$LOG" 2>&1 \
    || fail "This Kingmaker.app is not signed by a pinned Ronin Inc. signing certificate, so $([ "$TOOLS_ONLY" = 1 ] && echo "nothing was installed for it" || echo "it was not installed"). Download Kingmaker again from ronininc.org."
  note "Kingmaker.app is signed by a pinned Ronin Inc. signing certificate."
fi
NODE_BIN="$STAGED_APP/Contents/MacOS/KingmakerEngine"; [ -x "$NODE_BIN" ] || NODE_BIN="$STAGED_APP/Contents/MacOS/Solomon"   # before 0.3.0
progress 1 "code signature valid"
if [ "$TOOLS_ONLY" = 1 ]; then note "$STAGED_APP is Kingmaker $VERSION (bundle id $GOT_ID, signature valid). It stays as it is."
else note "Kingmaker.app unpacked into staging and verified (bundle id $GOT_ID, signature valid)."; fi
fail_at unpack

# Stage the pinned Launcher before committing either application.
LAUNCHER_STAGED=""
L_ARCHIVE="$(mf launcher.archive)"
# Kingmaker stands alone. The Launcher is private, so public releases carry none; a release that pins one still has every
# byte of it checked, and a bad copy still installs nothing.
if [ "${TOOLS_ONLY:-0}" = 1 ]; then :
elif [ -z "$L_ARCHIVE" ] || [ "$L_ARCHIVE" = "null" ]; then
  note "This release installs Kingmaker by itself."
else
case "$L_ARCHIVE" in *.zip) ;; *) fail "The release's Ronin Launcher pin is not a zip." ;; esac
case "$L_ARCHIVE" in */*|.*) fail "The release manifest has a bad Ronin Launcher name." ;; esac
L_SHA="$(mf launcher.sha256)"; L_SIZE="$(mfn launcher.size)"; L_BUNDLE="$(mf launcher.bundleId)"
[[ "$L_SHA" =~ ^[a-f0-9]{64}$ ]] && [ "$L_SIZE" -gt 0 ] && [ -n "$L_BUNDLE" ] && [ "$L_BUNDLE" != "null" ] \
  || fail "The release's Ronin Launcher pin is incomplete."
L_URL="$(mf launcher.url)"; auth=0; lprimary="github"
if [ -n "$SOURCE" ]; then src="$(cd "$SOURCE" && pwd -P)/$L_ARCHIVE"; lprimary="folder"
elif [ -n "$L_URL" ] && [ "$L_URL" != "null" ]; then src="$L_URL"; lprimary="url"
elif [ -n "$BASE_URL" ]; then src="${BASE_URL%/}/$L_ARCHIVE"; [ -n "$AUTH_HEADER" ] && auth=1; lprimary="update"
elif [ -n "$TOKEN" ]; then id="$(asset_id "$L_ARCHIVE")" || fail "Release $TAG has no asset $L_ARCHIVE."; src="$GITHUB_API/repos/$REPO/releases/assets/$id"; auth=1
else src="https://github.com/$REPO/releases/download/$TAG/$L_ARCHIVE"; fi
phase 55 0 "Getting the Ronin Launcher"   # a small zip: the bar holds where it is
if ! fetch "$CACHE/Ronin-Launcher.zip" "$L_SHA" "$L_SIZE" "$src" "$auth" 0 "$L_SIZE"; then
  l_kind="$FETCH_KIND"; l_cause="$FETCH_CAUSE"
  if [ "$l_kind" = "sha" ]; then
    fail "External injection refused for Ronin Launcher: $l_cause."
  elif [ "$lprimary" = "update" ]; then
    # Same ladder, same fallback as the parts: the update host could not serve the Launcher, so GitHub does.
    note "The update host could not serve the Ronin Launcher ($l_cause); trying the GitHub release."
    echo "update host failed for $L_ARCHIVE ($l_cause); falling back to GitHub" >> "$LOG"
    if github_fetch "$CACHE/Ronin-Launcher.zip" "$L_SHA" "$L_SIZE" "$L_ARCHIVE" 0 "$L_SIZE"; then
      note "GitHub served the Ronin Launcher after the update host failed ($l_cause). The update key on this Mac may be stale; it was not changed."
      echo "failover: GitHub served $L_ARCHIVE after the update host failed ($l_cause)" >> "$LOG"
    else
      [ "$FETCH_KIND" != "sha" ] || fail "External injection refused for Ronin Launcher: $FETCH_CAUSE."
      fail "The Ronin Launcher failed to download ($l_cause); the GitHub fallback also failed ($FETCH_CAUSE). It's a required part of Kingmaker; press Download & Install again."
    fi
  else
    fail "The Ronin Launcher failed to download ($l_cause). It's a required part of Kingmaker; press Download & Install again."
  fi
fi
rm -rf "$STAGE/launcher"; mkdir -p "$STAGE/launcher"
ditto -x -k "$CACHE/Ronin-Launcher.zip" "$STAGE/launcher" 2>>"$LOG" || fail "Unpacking the Ronin Launcher failed."
LAUNCHER_STAGED="$STAGE/launcher/Ronin Launcher.app"
[ -d "$LAUNCHER_STAGED" ] || fail "The Ronin Launcher zip does not contain Ronin Launcher.app."
L_ID="$(plutil -extract CFBundleIdentifier raw -o - "$LAUNCHER_STAGED/Contents/Info.plist" 2>/dev/null)"
[ "$L_ID" = "$L_BUNDLE" ] || fail "The Ronin Launcher's bundle id is $L_ID, not $L_BUNDLE."
xattr -dr com.apple.quarantine "$LAUNCHER_STAGED" 2>/dev/null
codesign --verify --deep --strict "$LAUNCHER_STAGED" >>"$LOG" 2>&1 || fail "Ronin Launcher.app fails its code signature check."
note "Ronin Launcher $(mf launcher.version) verified and staged."
fi
fail_at launcher

# ── 3 prerequisites: Command Line Tools + Homebrew ───────────────────────────────────────────────────────────────
phase 55 5 "Checking Apple's Command Line Tools and Homebrew"
NEED_CLT=0; NEED_BREW=0
xcode-select -p >/dev/null 2>&1 || NEED_CLT=1
command -v brew >/dev/null 2>&1 || NEED_BREW=1
if [ "$NEED_CLT" = 0 ] && [ "$NEED_BREW" = 0 ]; then note "Command Line Tools and Homebrew are already here."
elif [ "$TOOLS_LIVE" = 0 ]; then note "Would install:$([ "$NEED_CLT" = 1 ] && echo " Apple's Command Line Tools")$([ "$NEED_BREW" = 1 ] && echo " Homebrew") (macOS asks for the password once)."
else
  admin="$CACHE/prerequisites.sh"
  : > "$admin"
  if [ "$NEED_CLT" = 1 ]; then
    cat >> "$admin" <<'CLT'
touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
label="$(softwareupdate -l 2>/dev/null | grep -B 1 -E 'Command Line Tools' | awk -F'*' '/^ *\*/ {print $2}' | sed -e 's/^ *Label: //' -e 's/^ *//' | sort -V | tail -n 1)"
[ -n "$label" ] && softwareupdate -i "$label"
rc=$?
rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
[ "$rc" = 0 ] || exit "$rc"
CLT
  fi
  if [ "$NEED_BREW" = 1 ]; then
    BREW_URL="$(mf homebrew.url)"; BREW_SHA="$(mf homebrew.sha256)"; BREW_SIZE="$(mfn homebrew.size)"
    [ -n "$BREW_URL" ] && [ -n "$BREW_SHA" ] || fail "Homebrew is missing and this release carries no pinned Homebrew package."
    fetch "$CACHE/Homebrew.pkg" "$BREW_SHA" "$BREW_SIZE" "$BREW_URL" 0 0 "$BREW_SIZE" || fail "The Homebrew package did not download or did not match its sha256."
    printf 'installer -pkg %q -target /\n' "$CACHE/Homebrew.pkg" >> "$admin"
  fi
  note "macOS will ask for your password once, to install$([ "$NEED_CLT" = 1 ] && echo " Apple's Command Line Tools")$([ "$NEED_BREW" = 1 ] && echo " Homebrew")."
  osascript -e 'on run argv' -e 'do shell script "/bin/sh " & quoted form of (item 1 of argv) with prompt "Kingmaker needs to install Apple’s Command Line Tools and Homebrew." with administrator privileges' -e 'end run' "$admin" >>"$LOG" 2>&1 \
    || fail "Installing the Command Line Tools / Homebrew did not finish (the password was declined, or the install failed)."
  command -v brew >/dev/null 2>&1 || [ "$NEED_BREW" = 0 ] || fail "Homebrew still is not on this Mac after its installer ran."
fi
fail_at prerequisites

# ── 4 tools: Ollama, the models, Homebrew formulas, SearXNG ─────────────────────────────────────────────────────
phase 60 4 "Checking Ollama"
TAGS="$CACHE/ollama-tags.json"
if OLLAMA="$(find_ollama)"; then note "Ollama is here ($OLLAMA)."
elif [ "$TOOLS_LIVE" = 0 ]; then note "Would install Ollama $(mf ollama.version) (official build, sha256 $(mf ollama.sha256 | cut -c1-12)…)."; OLLAMA=""
else
  O_URL="$(mf ollama.url)"; O_SHA="$(mf ollama.sha256)"; O_SIZE="$(mfn ollama.size)"
  [ -n "$O_URL" ] && [ -n "$O_SHA" ] || fail "Ollama is missing and this release carries no pinned Ollama build."
  fetch "$CACHE/Ollama-darwin.zip" "$O_SHA" "$O_SIZE" "$O_URL" 0 0 "$O_SIZE" || fail "Ollama did not download or did not match its sha256."
  rm -rf "$STAGE/ollama"; mkdir -p "$STAGE/ollama"
  ditto -x -k "$CACHE/Ollama-darwin.zip" "$STAGE/ollama" 2>>"$LOG" || fail "Unpacking Ollama failed."
  codesign --verify --deep --strict "$STAGE/ollama/Ollama.app" >>"$LOG" 2>&1 || fail "Ollama.app fails its code signature check."
  if [ -w "$SYS_APPS" ]; then O_DIR="$SYS_APPS"; else O_DIR="$SYS_HOME/Applications"; fi
  mkdir -p "$O_DIR" && mv "$STAGE/ollama/Ollama.app" "$O_DIR/Ollama.app" || fail "Could not put Ollama.app in $O_DIR."
  OLLAMA="$O_DIR/Ollama.app/Contents/Resources/ollama"
  note "Installed Ollama $(mf ollama.version) in $O_DIR."
fi
# Prefix proofs can supply their own disposable Ollama endpoint. A live install on
# a configured 8 GB card starts the same managed server that the app will later use.
if [ "$TOOLS_LIVE" = 1 ] && [ -n "${KINGMAKER_MODEL_CARD:-}" ] && [ "$(sysctl -n hw.memsize 2>/dev/null || echo 0)" -le 8589934592 ] \
    && { [ -z "$PREFIX" ] || [ -z "${KINGMAKER_OLLAMA_URL:-}" ]; }; then
  CARD_ENTRY="$STAGED_APP/Contents/Resources/sol-ghost/lib/kingmaker.mjs"
  [ -f "$STAGED_APP/Contents/Resources/sol-ghost/lib/model-storage.mjs" ] \
    || fail "This Kingmaker release has no model-card support for this Mac. Use a release with the 8 GB card layout."
  OLLAMA_URL="$(ELECTRON_RUN_AS_NODE=1 SOL_GHOST_HOME="$DATA" KINGMAKER_OLLAMA_BIN="$OLLAMA" \
    "$NODE_BIN" "$CARD_ENTRY" models card-ollama 2>&1)" || fail "$OLLAMA_URL"
fi
if ! ollama_up "$TAGS"; then
  if [ "$TOOLS_LIVE" = 1 ] && [ -n "$OLLAMA" ] && [ -z "${CARD_ENTRY:-}" ]; then
    nohup "$OLLAMA" serve >> "$CACHE/ollama-serve.log" 2>&1 &
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do ollama_up "$TAGS" && break; sleep 1; done
    ollama_up "$TAGS" || fail "Ollama did not start (see $CACHE/ollama-serve.log)."
  elif [ -n "${CARD_ENTRY:-}" ]; then
    fail "Kingmaker's model-card Ollama stopped. Insert the card and retry."
  else
    : > "$TAGS"; note "Ollama is not answering, so the models can only be listed."
  fi
fi
fail_at ollama

phase 64 16 "Checking available models (no downloads)"
MODEL_COUNT="$(mfn models)"; i=0; MODEL_AVAILABLE=0
MODEL_STATUS="$STAGE/model-availability.json"
printf '{"schema":"kingmaker.model-availability/v1","downloadPolicy":"disabled","models":[' > "$MODEL_STATUS"
while [ "$i" -lt "$MODEL_COUNT" ]; do
  model="$(mf "models.$i.name")"; pin="$(mf "models.$i.digest")"
  have="$(installed_digest "$TAGS" "$model")"
  state="missing"
  if [ -n "$have" ] && [ -n "$pin" ] && [ "$have" = "$pin" ]; then
    state="available"; MODEL_AVAILABLE=$((MODEL_AVAILABLE + 1))
    note "$model is here, digest matches the release's pin."
  else
    [ -z "$have" ] || state="digest-mismatch"
    [ -n "$pin" ] || state="unpinned"
    note "$model is unavailable ($state). No model weights downloaded; configure inference or explicitly provision a verified model separately."
  fi
  [ "$i" = 0 ] || printf ',' >> "$MODEL_STATUS"
  printf '{"name":%s,"status":%s,"expectedDigest":%s,"installedDigest":%s}' "$(json_str "$model")" "$(json_str "$state")" "$(json_str "$pin")" "$(json_str "$have")" >> "$MODEL_STATUS"
  progress "$(awk -v i="$i" -v n="$MODEL_COUNT" 'BEGIN { print (i + 1) / n }')"
  i=$((i + 1))
done
printf '],"availableCount":%s,"checkedAt":%s}\n' "$MODEL_AVAILABLE" "$(json_str "$(date -u +%FT%TZ)")" >> "$MODEL_STATUS"
note "Inference inventory: $MODEL_AVAILABLE pinned models available locally. Model downloads are disabled during installation, including with live tools. Remote inference or weight streaming is not verified by this installer."
fail_at models

phase 80 5 "Getting Hands of Horus, sox and Python"
BREW_COUNT="$(mfn brew)"; i=0
while [ "$i" -lt "$BREW_COUNT" ]; do
  formula="$(mf "brew.$i.formula")"; bin="$(mf "brew.$i.bin")"; check="$(mf "brew.$i.check")"; label="$(mf "brew.$i.label")"
  present=1; minm="$(mf "brew.$i.minMacos")"
  if [ -n "$minm" ] && [ "${MACOS%%.*}" -lt "${minm%%.*}" ] 2>/dev/null; then
    note "$label needs macOS $minm; this Mac has $MACOS, so it's left out. Kingmaker works without it (it can't click and type in other apps). Update macOS and run this installer again to add it."
    progress "$(awk -v i="$i" -v n="$BREW_COUNT" 'BEGIN { print (i + 1) / n }')"; i=$((i + 1)); continue
  fi
  if [ "$check" = "python3.10+" ]; then python_ok || present=0
  elif [ -n "$bin" ]; then command -v "$bin" >/dev/null 2>&1 || present=0; fi
  if [ "$present" = 1 ]; then note "$label is here."
  elif [ "$TOOLS_LIVE" = 0 ]; then note "Would install $label (brew install $formula)."
  else
    run_logged brew install "$formula" || fail "brew install $formula failed; see $LOG."
    note "Installed $label."
  fi
  progress "$(awk -v i="$i" -v n="$BREW_COUNT" 'BEGIN { print (i + 1) / n }')"
  i=$((i + 1))
done
fail_at brew

phase 85 3 "Setting up SearXNG (private web search)"
SX_SCRIPT="$STAGED_APP/$(mf searxng.script)"
SX_ROOT="$SYS_HOME/Library/Application Support/solomon-desktop/services/searxng-native"
if [ -z "$(mf searxng.script)" ] || [ ! -f "$SX_SCRIPT" ]; then fail "This Kingmaker.app carries no SearXNG installer."; fi
if [ "$TOOLS_LIVE" = 0 ]; then
  out="$(SOLOMON_SEARXNG_NATIVE_ROOT="$SX_ROOT" ELECTRON_RUN_AS_NODE=1 "$NODE_BIN" "$SX_SCRIPT" --dry-run 2>&1)" || fail "SearXNG's installer did not run under Kingmaker's own runtime: $(printf '%s' "$out" | tail -c 300)"
  note "SearXNG: $(printf '%s' "$out" | head -1) (dry run, under Kingmaker's own runtime)"
else
  SOLOMON_SEARXNG_NATIVE_ROOT="$SX_ROOT" ELECTRON_RUN_AS_NODE=1 run_logged "$NODE_BIN" "$SX_SCRIPT" || fail "SearXNG's installer failed; see $LOG."
  note "SearXNG is set up in $SX_ROOT."
fi
fail_at searxng

# Kingmaker Phone away from home (Tailscale): default-on, optional. Tailscale's own official Mac package, pinned by
# sha256 in the release manifest (never redistributed — fetched from Tailscale, the way Ollama is). It gives the Mac a
# stable name + 100.x address so the phone reaches it on cellular. Skipped when already present, unpinned, or opted out
# (KINGMAKER_NO_TAILSCALE). The iPhone side is the App Store Tailscale app (the launcher shows a QR). Kingmaker Phone is
# free and still works on the home Wi-Fi without this.
phase 87 1 "Kingmaker Phone away from home (Tailscale)"
TS_URL="$(mf tailscale.url)"; TS_SHA="$(mf tailscale.sha256)"; TS_SIZE="$(mfn tailscale.size)"
if [ -n "${KINGMAKER_NO_TAILSCALE:-}" ]; then
  note "Skipping Tailscale (KINGMAKER_NO_TAILSCALE set); Kingmaker Phone will work on your home Wi-Fi only."
elif [ -d "$SYS_APPS/Tailscale.app" ] || [ -d "$SYS_HOME/Applications/Tailscale.app" ] || command -v tailscale >/dev/null 2>&1; then
  note "Tailscale is already here; Kingmaker Phone can work away from home."
elif [ -z "$TS_URL" ] || [ "$TS_URL" = "null" ] || [ -z "$TS_SHA" ] || [ "$TS_SHA" = "null" ]; then
  note "This release carries no pinned Tailscale build, so Kingmaker Phone stays home-Wi-Fi only (add Tailscale from tailscale.com to use it away from home)."
elif [ "$TOOLS_LIVE" = 0 ]; then
  note "Would install Tailscale $(mf tailscale.version) (official build from Tailscale, sha256 $(printf '%s' "$TS_SHA" | cut -c1-12)…), so Kingmaker Phone works on cellular."
else
  fetch "$CACHE/Tailscale.pkg" "$TS_SHA" "$TS_SIZE" "$TS_URL" 0 0 "$TS_SIZE" || fail "Tailscale did not download or did not match its sha256."
  ts_admin="$STAGE/tailscale-admin.sh"; printf '#!/bin/sh\nset -e\n' > "$ts_admin"
  printf 'installer -pkg %q -target /\n' "$CACHE/Tailscale.pkg" >> "$ts_admin"
  if osascript -e 'on run argv' -e 'do shell script "/bin/sh " & quoted form of (item 1 of argv) with prompt "Kingmaker is installing Tailscale so Kingmaker Phone works away from home." with administrator privileges' -e 'end run' "$ts_admin" >>"$LOG" 2>&1; then
    note "Installed Tailscale $(mf tailscale.version). Open Tailscale once and sign in to use Kingmaker Phone away from home."
  else
    note "Tailscale didn't install (you can add it later from tailscale.com); Kingmaker Phone will work on your home Wi-Fi for now."
  fi
fi
fail_at tailscale

# --tools-only ends here.
if [ "$TOOLS_ONLY" = 1 ]; then
  cleanup
  phase 100 0 "Kingmaker has its tools"
  event "{\"t\":\"done\",\"app\":$(json_str "$STAGED_APP"),\"wakeWord\":$(json_str "$WAKE"),\"release\":$(json_str "$TAG"),\"launched\":false,\"toolsOnly\":true,\"dryRun\":$([ -n "$PREFIX" ] && echo true || echo false)}"
  exit 0
fi

# ── 5 the knowledge library ──────────────────────────────────────────────────────────────────────────────────────
phase 88 9 "Checking existing knowledge (no downloads)"
KNOW_STATUS="$STAGE/knowledge-availability.json"
total="$(mfn knowledge.corpora)"; i=0; present=0
printf '{"schema":"kingmaker.knowledge-availability/v1","downloadPolicy":"disabled","contentVerification":"not-performed","corpora":[' > "$KNOW_STATUS"
while [ "$i" -lt "$total" ]; do
  id="$(mf "knowledge.corpora.$i.id")"; field="$(mf "knowledge.corpora.$i.field")"
  state="unavailable"
  # Receipts indicate a previous provision, not a fresh content-integrity or retrieval proof.
  receipt="$KNOW_TARGET/.receipts/$id.json"
  if [ -f "$receipt" ] && [ "$(plutil -extract id raw -o - "$receipt" 2>/dev/null)" = "$id" ] && [ -n "$(ls -A "$KNOW_TARGET/$field/$id" 2>/dev/null)" ]; then
    state="present-with-receipt"; present=$((present + 1))
    note "$id: existing corpus and matching receipt left in place; content not reverified."
  else
    note "$id: unavailable. No corpus downloaded; provision requested sources separately."
  fi
  [ "$i" = 0 ] || printf ',' >> "$KNOW_STATUS"
  printf '{"id":%s,"field":%s,"status":%s}' "$(json_str "$id")" "$(json_str "$field")" "$(json_str "$state")" >> "$KNOW_STATUS"
  i=$((i + 1))
done
printf '],"presentCount":%s,"checkedAt":%s}\n' "$present" "$(json_str "$(date -u +%FT%TZ)")" >> "$KNOW_STATUS"
note "Knowledge inventory: $present of $total registered corpora present with receipts. Automatic corpus downloads disabled. Retrieval and streamed capability are not verified by installation."
fail_at knowledge

# ── 6 commit: everything Kingmaker owns moves into place, journaled ──────────────────────────────────────────────
phase 97 2 "Installing"
mkdir -p "$DSTAGE/config"
if [ "$KEEP_CONFIG" = 0 ]; then
  # The terms hook: which TERMS.md text was accepted on the install screen (its sha256), when the installer passed it.
  TERMS_JSON=""
  [ -n "$TERMS" ] && TERMS_JSON="$(printf '\n  "termsAccepted": { "sha256": "%s", "at": "%s" },' "$TERMS" "$(date -u +%FT%TZ)")"
  printf '{\n  "schema": "kingmaker.install/1",\n  "product": "Kingmaker",\n  "wakeWord": %s,\n  "cementedAt": "%s",\n  "release": %s,\n  "installer": "engine.sh",%s\n  "note": "Cemented at install. To change the wake word, delete Kingmaker and install it again."\n}\n' \
    "$(json_str "$WAKE")" "$(date -u +%FT%TZ)" "$(json_str "$TAG")" "$TERMS_JSON" > "$DSTAGE/config/install.json"
  printf 'Hey %s\n' "$WAKE" > "$DSTAGE/config/wake-word.txt"
  chmod 0444 "$DSTAGE/config/install.json" "$DSTAGE/config/wake-word.txt"
  [ "$(plutil -extract wakeWord raw -o - "$DSTAGE/config/install.json")" = "$WAKE" ] || fail "The install config did not read back."
fi

# BEGIN installed-release receipt staging
# Bind the authenticated manifest to this exact installed open payload and native executables.
# This remains staging-only until every app/config move succeeds.
RECEIPT="$DSTAGE/config/installed-release.json"
if [ "$RELEASE_VERIFIED" = 1 ]; then
  receipt_files=""
  for rel in Contents/MacOS/Kingmaker Contents/MacOS/KingmakerEngine Contents/Resources/sol-ghost/payload.json Contents/Info.plist Contents/_CodeSignature/CodeResources; do
    [ -f "$STAGED_APP/$rel" ] || fail "Cannot establish installed release provenance: $rel is missing."
    hash="$(shasum -a 256 "$STAGED_APP/$rel" | awk '{print $1}')"
    receipt_files="$receipt_files$( [ -n "$receipt_files" ] && printf ',' )$(json_str "$rel"):$(json_str "$hash")"
  done
  ( umask 077; printf '{"schema":"kingmaker.installed-release/1","manifest":"%s","signature":%s,"files":{%s}}\n' \
    "$(base64 < "$MANIFEST" | tr -d '\r\n')" "$(json_str "$(cat "$MANIFEST.sig")")" "$receipt_files" > "$RECEIPT" ) || fail "Could not stage release provenance."
fi
# END installed-release receipt staging

if [ "$REMOTE_NO_PROMPT" = 1 ] &&
   pgrep -f 'Contents/MacOS/(Kingmaker|KingmakerEngine|Sol Ghost)( |$)' >/dev/null 2>&1; then
  fail "Remote update stopped before replacement: authenticated Launcher must first complete the prompt-free shutdown and recovery handoff."
fi

# A running Kingmaker (or Sol Ghost) is asked to quit first: never in a dry run.
if [ "$REMOTE_NO_PROMPT" = 0 ] && [ -z "$PREFIX" ] && pgrep -f 'Contents/MacOS/(Kingmaker|Sol Ghost)$' >/dev/null 2>&1; then
  note "Asking the running Kingmaker to quit."
  osascript -e 'tell application id "com.ronininc.solghost" to quit' >>"$LOG" 2>&1
  for _ in $(seq 1 40); do pgrep -f 'Contents/MacOS/(Kingmaker|Sol Ghost)$' >/dev/null 2>&1 || break; sleep 1; done
  pgrep -f 'Contents/MacOS/(Kingmaker|Sol Ghost)$' >/dev/null 2>&1 && fail "Kingmaker is still running. Quit it (or run: kingmaker stop) and press Download & Install again."
fi

# BEGIN installed-update compare-and-swap guard
# Downloads and graceful shutdown may take minutes. Revalidate the approved app and receipt at the commit boundary.
if [ "$GUARD_INSTALLED_UPDATE" = 1 ]; then
  target_real="$(cd "$TARGET_APP" 2>/dev/null && pwd -P)" || fail "Update unconfirmed: installed app path is unavailable."
  expected_real="$(cd "${KINGMAKER_UPDATE_EXPECTED_APP:-}" 2>/dev/null && pwd -P)" || fail "Update unconfirmed: approved app path is unavailable."
  [ -n "${KINGMAKER_UPDATE_EXPECTED_APP:-}" ] && [ "$target_real" = "$expected_real" ] || fail "Update unconfirmed: installed app path changed."
  [ -n "${KINGMAKER_EXPECT_LEAF:-}" ] || fail "Update unconfirmed: missing installed signature pin."
  # The installed app must still be signed by a pinned certificate: the leaf the update brought from it
  # (KINGMAKER_EXPECT_LEAF) or any pin this installer carries — after the Developer ID repair an installed
  # Kingmaker may carry either certificate. The receipt and file hashes below bind its exact bytes.
  GUARD_REQ="$(pin_requirement)"
  [ -n "$GUARD_REQ" ] || fail "Update unconfirmed: missing installed signature pin."
  /usr/bin/codesign --verify --deep --strict -R="$GUARD_REQ" "$TARGET_APP" >>"$LOG" 2>&1 || fail "Update unconfirmed: installed bundle seal changed."
  [ -f "$DATA/installed-release.json" ] && [ "$(sha256 "$DATA/installed-release.json")" = "${KINGMAKER_UPDATE_EXPECTED_RECEIPT:-}" ] || fail "Update unconfirmed: installed receipt changed."
  expected="${KINGMAKER_UPDATE_EXPECTED_FILES:-}"
  set -f
  set -- $expected
  set +f
  [ "$#" = 5 ] || fail "Update unconfirmed: incomplete installed snapshot."
  for rel in Contents/MacOS/Kingmaker Contents/MacOS/KingmakerEngine Contents/Resources/sol-ghost/payload.json Contents/Info.plist Contents/_CodeSignature/CodeResources; do
    [ -f "$TARGET_APP/$rel" ] && [ "$(sha256 "$TARGET_APP/$rel")" = "$1" ] || fail "Update unconfirmed: installed app changed during staging ($rel)."
    shift
  done
fi
# END installed-update compare-and-swap guard

COMMITTING=1
: > "$JOURNAL"
mkdir -p "$STAGE/old"
if [ -e "$TARGET_APP" ]; then mv "$TARGET_APP" "$STAGE/old/$APP_NAME" || fail "Could not move the old Kingmaker.app aside."; jot moved "$TARGET_APP" "$STAGE/old/$APP_NAME"; fi
n=0
installed_apps | while IFS= read -r old; do
  [ -n "$old" ] && [ "$old" != "$TARGET_APP" ] || continue
  n=$((n + 1)); mv "$old" "$STAGE/old/Kingmaker.app.duplicate.$n" || fail "Could not move the duplicate $old aside."; jot moved "$old" "$STAGE/old/Kingmaker.app.duplicate.$n"
done
n=0
legacy_apps | while IFS= read -r old; do echo "$old"; done > "$STAGE/legacy.list"
while IFS= read -r old; do
  [ -n "$old" ] || continue
  n=$((n + 1)); mv "$old" "$STAGE/old/Sol Ghost.app.$n" || fail "Could not move the old $old aside."; jot moved "$old" "$STAGE/old/Sol Ghost.app.$n"
done < "$STAGE/legacy.list"
rm -f "$STAGE/legacy.list"
fail_at commit-aside
mv "$STAGED_APP" "$TARGET_APP" || fail "Could not move Kingmaker.app into $APPS."; jot moved "$STAGED_APP" "$TARGET_APP"
fail_at commit-app
# A Ronin Launcher that came from the Mac App Store (Apple puts a receipt in every copy) is Apple's to update. It is
# left exactly where it is; the verified copy from this release is not placed over it.
if [ -n "$LAUNCHER_STAGED" ] && [ -f "$APPS/Ronin Launcher.app/Contents/_MASReceipt/receipt" ]; then
  note "A Mac App Store copy of the Ronin Launcher is already here; leaving it in place."
  LAUNCHER_STAGED=""
fi
if [ -n "$LAUNCHER_STAGED" ]; then
  L_TARGET="$APPS/Ronin Launcher.app"
  if [ -e "$L_TARGET" ]; then mv "$L_TARGET" "$STAGE/old/Ronin Launcher.app" || fail "Could not move the old Ronin Launcher.app aside."; jot moved "$L_TARGET" "$STAGE/old/Ronin Launcher.app"; fi
  mv "$LAUNCHER_STAGED" "$L_TARGET" || fail "Could not move Ronin Launcher.app into $APPS."; jot moved "$LAUNCHER_STAGED" "$L_TARGET"
fi
fail_at commit-launcher
fail_at commit-knowledge
if [ "$KEEP_CONFIG" = 0 ]; then
  if [ ! -d "$DATA" ]; then mkdir -p "$DATA" && jot created "$DATA"; fi
  for f in install.json wake-word.txt; do
    if [ -e "$DATA/$f" ]; then mv "$DATA/$f" "$STAGE/old/$f" || fail "Could not move the old $f aside."; jot moved "$DATA/$f" "$STAGE/old/$f"; fi
    mv "$DSTAGE/config/$f" "$DATA/$f" || fail "Could not write $f."; jot moved "$DSTAGE/config/$f" "$DATA/$f"
  done
fi
# Inventories are advisory; rollback restores each prior inventory independently.
for inventory in model-availability knowledge-availability; do
  if [ -e "$DATA/$inventory.json" ]; then
    mv "$DATA/$inventory.json" "$STAGE/old/$inventory.json" || fail "Could not preserve $inventory."
    jot moved "$DATA/$inventory.json" "$STAGE/old/$inventory.json"
  fi
  mv "$STAGE/$inventory.json" "$DATA/$inventory.json" || fail "Could not commit $inventory."
  jot moved "$STAGE/$inventory.json" "$DATA/$inventory.json"
done
fail_at commit-config
ALIAS="$H/Library/Application Support/Kingmaker"
if [ ! -e "$ALIAS" ] && [ ! -L "$ALIAS" ]; then ln -s sol-ghost "$ALIAS" && jot created "$ALIAS"; fi
# BEGIN installed-release receipt commit
# Last journaled move: rollback restores the prior receipt together with the prior app.
if [ -e "$DATA/installed-release.json" ]; then
  if [ -f "$RECEIPT" ]; then
    cp -p "$DATA/installed-release.json" "$STAGE/old/installed-release.json" || fail "Could not preserve release provenance."
  else
    mv "$DATA/installed-release.json" "$STAGE/old/installed-release.json" || fail "Could not invalidate unsigned release provenance."
  fi
  jot moved "$DATA/installed-release.json" "$STAGE/old/installed-release.json"
fi
if [ -f "$RECEIPT" ]; then
  mv "$RECEIPT" "$DATA/installed-release.json" || fail "Could not commit release provenance."
  jot moved "$RECEIPT" "$DATA/installed-release.json"
fi
fail_at commit-receipt
# END installed-release receipt commit
fail_at commit-done
COMMITTING=0

# Done: the old copies go (an old Sol Ghost.app to the Trash, not deleted), the download cache is cleared.
mkdir -p "$H/.Trash"
for old in "$STAGE/old/Sol Ghost.app."*; do [ -e "$old" ] && mv "$old" "$H/.Trash/Sol Ghost $(date +%Y%m%d-%H%M%S)-$RANDOM.app"; done
[ -e "$STAGE/old/knowledge-sources" ] && mv "$STAGE/old/knowledge-sources" "$H/.Trash/Kingmaker knowledge (replaced $(date +%Y%m%d-%H%M%S))"
rm -f "$JOURNAL"
cleanup
rm -rf "$CACHE/parts" "$DSTAGE"
progress 1 "installed"
note "Kingmaker.app is in $APPS; the wake word \"$WAKE\" is cemented in $DATA/install.json."
# Where updates come from (kingmaker update reads it): written when the installer was given an update host and key.
if [ -n "${KINGMAKER_UPDATE_URL:-}" ] && [ -n "${KINGMAKER_UPDATE_KEY:-}" ]; then
  ( umask 077; printf '{\n  "schema": "kingmaker.update/1",\n  "url": %s,\n  "key": %s\n}\n' "$(json_str "$KINGMAKER_UPDATE_URL")" "$(json_str "$KINGMAKER_UPDATE_KEY")" > "$DATA/update.json" )
  note "Updates come from $KINGMAKER_UPDATE_URL."
fi
# Ronin pairing intent (lib/ronin-pairing.mjs): an installer that carries pair.json ({"crm": "ronininc"}) marks this Mac
# as a Ronin Mac, so Kingmaker's first start shows a pairing code and opens Connections; the owner approves it on the
# site and the Mac saves its keys in the Keychain. pair.json carries no key and no code. An existing pairing is kept.
if [ -z "$PREFIX" ] && [ -s "$HERE/pair.json" ] && [ "$(plutil -extract crm raw -o - "$HERE/pair.json" 2>/dev/null || true)" = "ronininc" ] && [ ! -s "$DATA/ronin-pairing.json" ]; then
  ( umask 077; printf '{\n  "schema": 1,\n  "crm": "ronininc",\n  "want": true\n}\n' > "$DATA/ronin-pairing.json" )
  note "When Kingmaker starts it shows a code to pair this Mac with Ronin CRM (Connections, Pair a Mac)."
fi

# ── 7 launch ─────────────────────────────────────────────────────────────────────────────────────────────────────
LAUNCHED=false
if [ -z "$PREFIX" ] && [ "$NO_LAUNCH" = 0 ]; then
  phase 99 0 "Preparing Screen Recording permissions"
  codesign --verify --deep --strict "$TARGET_APP" >>"$LOG" 2>&1 || fail "Kingmaker's installed signature failed before permission setup."
  "$TARGET_APP/Contents/MacOS/Kingmaker" --prepare-screen-recording >>"$LOG" 2>&1 || fail "Kingmaker could not open its permission setup."
  open "$TARGET_APP" >>"$LOG" 2>&1 && LAUNCHED=true
fi
phase 100 0 "Kingmaker is installed"
event "{\"t\":\"done\",\"app\":$(json_str "$TARGET_APP"),\"wakeWord\":$(json_str "$WAKE"),\"release\":$(json_str "$TAG"),\"launched\":$LAUNCHED,\"dryRun\":$([ -n "$PREFIX" ] && echo true || echo false)}"
exit 0
