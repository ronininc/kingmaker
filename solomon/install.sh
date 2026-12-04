#!/usr/bin/env bash
# Solomon fresh-machine installer (macOS + Linux). Run from anywhere:  ./install.sh   (or: bash path/to/TSS/install.sh)
#   ./install.sh             base setup; on an Apple-silicon Mac it ALSO offers the voice bundle (one prompt, default Yes)
#   ./install.sh --no-voice  base setup only (same as SOLOMON_SKIP_VOICE=1)
#   ./install.sh --voice     only the voice bundle (wake word + speech), e.g. after a base install
#   ./install.sh --full      everything the RAM tier selects (npm run provision)
#
# Best-effort automation with HONEST fallbacks: it checks each prerequisite (Xcode CLT, Node 22.13+ —
# 24 LTS recommended, Ollama), installs what it safely can, and stops with a clear instruction where a step
# needs YOU (a system dialog, a download). Then it runs the device-adaptive setup, which starts the local
# brain, pulls the model tier that fits this machine and provisions embeddings + the browser runtime.
# install.sh itself never runs sudo; a third-party installer that asks for your password is announced first.
# It never pretends success: the final line says READY, NOT READY (with the exact next command) or FAILED.
set -euo pipefail
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\n\033[1;33m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; }

# Always work from the repo this script lives in (so `bash TSS/install.sh` from the parent dir works).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
INSTALL_ARG="${1:-}"
# The PATH this terminal started with: what a NEW terminal will have too, unless the profile block below is added.
ORIG_PATH="$PATH"
MODE=base; NO_VOICE=0
for arg in "$@"; do
  case "$arg" in
    --full) MODE=full ;;
    --voice) MODE=voice ;;
    --no-voice) NO_VOICE=1 ;;
    *) fail "Unknown option '$arg'. Use: ./install.sh [--no-voice | --voice | --full]"; exit 1 ;;
  esac
done
if [ "${SOLOMON_SKIP_VOICE:-}" = "1" ]; then NO_VOICE=1; fi

# Interactive = a person at the keyboard can answer (stdin is a terminal). SOLOMON_INTERACTIVE=1/0 forces it either
# way. A non-interactive run never waits on a prompt: it takes the SAFE answer (no profile edit, no Homebrew install,
# no voice download unless SOLOMON_VOICE=1, no launch) and prints what to run instead.
is_interactive() {
  case "${SOLOMON_INTERACTIVE:-}" in 1) return 0 ;; 0) return 1 ;; esac
  [ -t 0 ]
}
ask_yes() { # <question> → 0 for yes (the default: Enter), 1 for n/no
  local ans=""
  printf '%s [Y/n] ' "$1"
  if ! IFS= read -r ans; then ans=""; echo; fi
  case "$ans" in [nN]*) return 1 ;; *) return 0 ;; esac
}
path_has() { case ":$1:" in *":$2:"*) return 0 ;; esac; return 1; }

OS="$(uname -s)"; ARCHM="$(uname -m)"
say "Solomon installer — $OS $ARCHM"

# 0) Windows shells (Git Bash / MSYS2 / Cygwin) are not supported by this script.
case "$OS" in
  MINGW*|MSYS*|CYGWIN*)
    fail "install.sh is for macOS and Linux. On Windows, follow the Windows steps in SETUP.md#windows (Solomon-Setup.bat, or 'npm run setup' from PowerShell)."
    exit 1 ;;
esac

# Homebrew on Apple silicon lives in /opt/homebrew and is not on PATH until `brew shellenv` runs.
# SOLOMON_BREW=<path to brew> picks one explicitly (a non-standard prefix); SOLOMON_BREW=none runs as if
# Homebrew were absent (no brew installs, no `brew services`).
find_brew() {
  local candidate
  if [ -n "${SOLOMON_BREW:-}" ]; then
    if [ "$SOLOMON_BREW" != "none" ]; then echo "$SOLOMON_BREW"; fi
    return 0
  fi
  for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$candidate" ]; then echo "$candidate"; return 0; fi
  done
  if command -v brew >/dev/null 2>&1; then command -v brew; fi
  return 0
}
BREW="$(find_brew)"
if [ -n "$BREW" ]; then eval "$("$BREW" shellenv)"; fi

# No Homebrew on a Mac (a bare Mac has none): offer Homebrew's OFFICIAL installer instead of stopping. It asks for the
# Mac login password itself (sudo, to create /opt/homebrew) — said BEFORE it runs; install.sh never runs sudo. A run
# nobody can answer stops with the exact commands instead. Returns 0 with BREW set, 1 when Homebrew is still absent.
# SOLOMON_BREW=none means "run as if Homebrew were absent", so nothing is offered then.
HOMEBREW_INSTALL_URL="https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh"
offer_homebrew() { # <why Homebrew is needed>
  local tmp status
  if [ "$OS" != "Darwin" ] || [ "${SOLOMON_BREW:-}" = "none" ]; then return 1; fi
  say "Homebrew is not installed — $1"
  if ! is_interactive; then
    echo "This run cannot ask you (no terminal), so nothing was installed. Install Homebrew yourself (it asks for your Mac password):"
    echo "  /bin/bash -c \"\$(curl -fsSL $HOMEBREW_INSTALL_URL)\""
    echo "then open a NEW terminal and re-run ./install.sh ${INSTALL_ARG}"
    return 1
  fi
  echo "Solomon can install Homebrew now with its official installer ($HOMEBREW_INSTALL_URL)."
  echo "Homebrew's installer will ask for your Mac login PASSWORD (it uses sudo to create /opt/homebrew) and to press RETURN."
  echo "That password prompt is Homebrew's, not Solomon's — install.sh itself never runs sudo."
  if ! ask_yes "Install Homebrew now?"; then
    echo "Skipped. Install it later from https://brew.sh, then re-run ./install.sh ${INSTALL_ARG}"
    return 1
  fi
  tmp="$(mktemp "${TMPDIR:-/tmp}/homebrew-install.XXXXXX")"
  if curl -fsSL "$HOMEBREW_INSTALL_URL" -o "$tmp"; then
    say "Running Homebrew's official installer — enter your Mac password when IT asks."
    if bash "$tmp"; then status=0; else status=$?; fi
  else
    warn "Could not download Homebrew's installer (network?)."
    status=1
  fi
  rm -f "$tmp"
  if [ "$status" != "0" ]; then warn "Homebrew's installer did not finish (exit $status)."; return 1; fi
  BREW="$(find_brew)"
  if [ -z "$BREW" ]; then warn "Homebrew's installer finished, but no brew was found at /opt/homebrew/bin/brew or /usr/local/bin/brew."; return 1; fi
  eval "$("$BREW" shellenv)"
  hash -r
  echo "✓ Homebrew installed ($BREW)"
  return 0
}

# Installing a NEW formula never upgrades one the operator already has without consent: HOMEBREW_NO_INSTALL_UPGRADE
# covers the named formula, but Homebrew still upgrades an installed-but-outdated DEPENDENCY (icu4c, openssl…),
# which can break their other tools. Name those first; SOLOMON_BREW_ALLOW_UPGRADE=1 is the consent (M12).
brew_install_guarded() {
  local deps outdated up
  if [ "${SOLOMON_BREW_ALLOW_UPGRADE:-}" != "1" ]; then
    if ! deps="$("$BREW" deps --union --formula "$@" 2>/dev/null)" || ! outdated="$("$BREW" outdated --formula --quiet 2>/dev/null)"; then
      warn "Could not check which installed Homebrew formulae 'brew install $*' would upgrade — nothing was installed. Re-run when Homebrew works, or allow upgrades: SOLOMON_BREW_ALLOW_UPGRADE=1 ./install.sh ${INSTALL_ARG}"
      return 1
    fi
    up="$(printf '%s\n' "$outdated" | sed 's#.*/##' | grep -Fx -f <(printf '%s\n' "$deps" | sed 's#.*/##' | grep -v '^$') | sort -u | tr '\n' ' ' | sed 's/ $//' || true)"
    if [ -n "$up" ]; then
      warn "'brew install $*' would make Homebrew UPGRADE formulae you already have: $up — nothing was installed."
      echo "Upgrade them yourself (brew upgrade $up), or allow it for this run: SOLOMON_BREW_ALLOW_UPGRADE=1 ./install.sh ${INSTALL_ARG}"
      return 1
    fi
  fi
  HOMEBREW_NO_INSTALL_UPGRADE=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1 "$BREW" install "$@"
}

# Disk preflight for what install.sh ITSELF downloads: Node (if it is missing or too old, ~0.5 GB) and Ollama
# (if it is not installed, ~2 GB with its runtime libraries). Everything after that is sized by setup / provision,
# which know what is already on disk (installed models, built dependencies, pinned repos, verified venvs) — so a
# re-run to repair one step is not refused for space it will never use. SOLOMON_MIN_FREE_GB=<GB> sets the floor
# for all three (0 disables the checks).
free_kb="$(df -Pk "$SCRIPT_DIR" 2>/dev/null | awk 'NR==2 {print $4}')"
if [ -n "${SOLOMON_MIN_FREE_GB:-}" ]; then
  # Whole or decimal GB (setup and provision accept 2.5 too). Anything else is refused by name — never replaced
  # with a floor the user did not give.
  if ! printf '%s' "$SOLOMON_MIN_FREE_GB" | grep -Eq '^([0-9]+(\.[0-9]*)?|\.[0-9]+)$'; then
    fail "SOLOMON_MIN_FREE_GB must be a number of GB (for example 20 or 2.5; 0 disables the check) — got '$SOLOMON_MIN_FREE_GB'."
    exit 1
  fi
  need_gb="$SOLOMON_MIN_FREE_GB"
  need_what="the SOLOMON_MIN_FREE_GB floor"
else
  need_mb=0; need_what=""
  if ! command -v node >/dev/null 2>&1 || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' >/dev/null 2>&1; then
    need_mb=$((need_mb + 512)); need_what="Node 24"
    # A bare Mac gets Node through Homebrew, which install.sh offers to install first (~1 GB with its git checkout).
    if [ "$OS" = "Darwin" ] && [ -z "$BREW" ] && [ "${SOLOMON_BREW:-}" != "none" ]; then need_mb=$((need_mb + 1024)); need_what="Homebrew + Node 24"; fi
  fi
  if ! command -v ollama >/dev/null 2>&1 && [ ! -x /Applications/Ollama.app/Contents/Resources/ollama ]; then
    need_mb=$((need_mb + 2048)); need_what="${need_what:+$need_what + }Ollama"
  fi
  need_gb=$(( (need_mb + 1023) / 1024 ))
fi
need_kb="$(awk -v g="$need_gb" 'BEGIN { k = g * 1048576; printf "%d", (k == int(k)) ? k : int(k) + 1 }')"
if [ "$need_kb" -gt 0 ] && [ -n "$free_kb" ] && [ "$free_kb" -lt "$need_kb" ]; then
  fail "Only $((free_kb / 1024 / 1024)) GB free on the disk holding $SCRIPT_DIR; installing ${need_what} needs about ${need_gb} GB."
  echo "Free up space (empty the Trash, remove old downloads), then re-run. To override: SOLOMON_MIN_FREE_GB=<GB> ./install.sh ${INSTALL_ARG}"
  exit 1
fi

APPLE_SILICON=0
if [ "$OS" = "Darwin" ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then APPLE_SILICON=1; fi

# 1) Xcode command-line tools (macOS) — needed to build native dependencies.
if [ "$OS" = "Darwin" ]; then
  if ! xcode-select -p >/dev/null 2>&1; then
    # The dialog installs in the background: wait for it here and carry on, instead of exit + "re-run" (a bare Mac).
    # SOLOMON_CLT_WAIT=<seconds> (default 1800) bounds the wait; SOLOMON_CLT_POLL=<seconds> (default 5) the poll.
    clt_wait="${SOLOMON_CLT_WAIT:-1800}"; clt_poll="${SOLOMON_CLT_POLL:-5}"
    case "$clt_wait" in ''|*[!0-9]*) clt_wait=1800 ;; esac
    case "$clt_poll" in ''|*[!0-9]*|0) clt_poll=5 ;; esac
    say "Xcode command-line tools are needed. A system dialog opens now — click Install (and Agree)."
    echo "This installer WAITS for them (up to $(( (clt_wait + 59) / 60 )) min) and then continues by itself — leave this window open."
    xcode-select --install || true
    clt_waited=0
    until xcode-select -p >/dev/null 2>&1; do
      if [ "$clt_waited" -ge "$clt_wait" ]; then
        fail "Timed out: the Xcode command-line tools were still not installed after $(( (clt_wait + 59) / 60 )) min."
        echo "If the dialog was closed or failed, run:  xcode-select --install   — and when it finishes, re-run ./install.sh ${INSTALL_ARG}"
        exit 1
      fi
      if [ "$clt_waited" -gt 0 ] && [ $((clt_waited % 60)) -lt "$clt_poll" ]; then echo "  …still waiting for the Xcode command-line tools ($((clt_waited / 60)) min so far)"; fi
      sleep "$clt_poll"; clt_waited=$((clt_waited + clt_poll))
    done
    echo "✓ Xcode command-line tools installed — continuing"
  fi
  echo "✓ Xcode command-line tools"
  if [ "$APPLE_SILICON" = "1" ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
    fail "This terminal runs under Rosetta (x86_64) on an Apple-silicon Mac. Open a native (arm64) terminal and re-run ./install.sh."
    exit 1
  fi
fi

# 2) Node 22.13+ (node:sqlite unflagged; pdfjs-dist + Electron's installer need it). 24 LTS recommended.
node_ok() {
  command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' >/dev/null 2>&1
}
node_found() { if command -v node >/dev/null 2>&1; then node -v 2>/dev/null || echo "unknown"; else echo "none"; fi; }
NODE_HINT="Solomon needs Node 22.13+ (24 LTS recommended): brew install node@24 | https://nodejs.org (LTS) | nvm install 24"
NODE_KEG_BIN=""
if ! node_ok; then
  if [ -z "$BREW" ] && [ "$OS" = "Darwin" ]; then
    offer_homebrew "this installer gets Node 24 through it (and, for voice, cmake + Python)." || true
  fi
  if [ -n "$BREW" ]; then
    if "$BREW" list --formula node@24 >/dev/null 2>&1; then
      say "Node $(node_found) found — using the Homebrew Node 24 LTS already installed (node@24)"
    else
      say "Node $(node_found) found — installing Node 24 LTS via Homebrew (brew install node@24)"
      if ! brew_install_guarded node@24; then fail "Node 24 was not installed (see above). $NODE_HINT"; exit 1; fi
    fi
    NODE_KEG_BIN="$("$BREW" --prefix node@24)/bin"
    PATH="$NODE_KEG_BIN:$PATH"; export PATH
    hash -r
    if ! node_ok; then
      fail "Node $(node_found) is still first on PATH ($(command -v node || echo none)). $NODE_HINT"
      echo "Put \"$("$BREW" --prefix node@24)/bin\" first on PATH (or switch your nvm/fnm default), open a new terminal, and re-run ./install.sh"
      exit 1
    fi
  else
    fail "Node $(node_found) found — $NODE_HINT"
    echo "Install Node 24 LTS from https://nodejs.org (or install Homebrew from https://brew.sh), then open a NEW terminal and re-run ./install.sh"
    exit 1
  fi
fi
if [ "$APPLE_SILICON" = "1" ] && [ "$(node -p process.arch)" != "arm64" ]; then
  fail "Node $(node -v) at $(command -v node) is an $(node -p process.arch) build running under Rosetta on this Apple-silicon Mac."
  echo "Install a native arm64 Node (e.g. brew at /opt/homebrew: brew install node@24) and put it first on PATH, then re-run ./install.sh"
  exit 1
fi
echo "✓ Node $(node -v)"

# 2b) Make brew + Node 24 reachable from EVERY new terminal. node@24 is keg-only and Apple-silicon Homebrew is not on
#     the default PATH, so without this a new terminal says "command not found: npm". With consent (default Yes when
#     asked; a non-interactive run edits only with SOLOMON_PROFILE_EDIT=1; SOLOMON_NO_PROFILE_EDIT=1 never edits) ONE
#     clearly marked block goes into ~/.zprofile — replaced in place on a re-run, never duplicated. ./solomon (repo
#     root) sets PATH itself, so the app starts from any terminal even without this block.
PROFILE_BEGIN="# >>> Solomon (added by TSS/install.sh — delete this block to undo) >>>"
PROFILE_END="# <<< Solomon <<<"
persist_path() {
  local lines="" q profile="${HOME}/.zprofile" tmp
  [ "$OS" = "Darwin" ] || return 0
  if [ -n "$BREW" ] && ! path_has "$ORIG_PATH" "$(dirname "$BREW")"; then
    printf -v q '%q' "$BREW"
    lines="${lines}if [ -x ${q} ]; then eval \"\$(${q} shellenv)\"; fi"$'\n'
  fi
  if [ -n "$NODE_KEG_BIN" ] && ! path_has "$ORIG_PATH" "$NODE_KEG_BIN"; then
    printf -v q '%q' "$NODE_KEG_BIN"
    lines="${lines}if [ -d ${q} ]; then export PATH=${q}:\"\$PATH\"; fi"$'\n'
  fi
  [ -n "$lines" ] || return 0
  say "A NEW terminal would not find Homebrew / Node 24 (they are not on your login PATH)."
  if [ "${SOLOMON_NO_PROFILE_EDIT:-}" = "1" ]; then
    echo "Not editing $profile (SOLOMON_NO_PROFILE_EDIT=1). Start Solomon with ./solomon (it sets PATH itself), or add to your profile:"
    printf '%s' "$lines" | sed 's/^/  /'
    return 0
  fi
  if is_interactive; then
    echo "Solomon can add this marked block to $profile:"
    printf '%s' "$lines" | sed 's/^/  /'
    if ! ask_yes "Add it so node/npm work in every new terminal?"; then
      echo "Left $profile alone. Start Solomon with ./solomon (it sets PATH itself)."
      return 0
    fi
  elif [ "${SOLOMON_PROFILE_EDIT:-}" != "1" ]; then
    echo "Non-interactive run: $profile left alone (SOLOMON_PROFILE_EDIT=1 allows the edit). Start Solomon with ./solomon, or add:"
    printf '%s' "$lines" | sed 's/^/  /'
    return 0
  fi
  tmp="$(mktemp "${TMPDIR:-/tmp}/solomon-zprofile.XXXXXX")"
  if [ -f "$profile" ]; then
    awk -v b="$PROFILE_BEGIN" -v e="$PROFILE_END" '$0 == b { skip = 1; next } $0 == e { skip = 0; next } !skip' "$profile" > "$tmp"
  fi
  { printf '%s\n' "$PROFILE_BEGIN"; printf '%s' "$lines"; printf '%s\n' "$PROFILE_END"; } >> "$tmp"
  cat "$tmp" > "$profile"
  rm -f "$tmp"
  echo "✓ Added the Solomon PATH block to $profile (new terminals find node/npm; this one already does)"
}
persist_path

# 3) Ollama (the local brain). A failed download never aborts the install: setup still builds Solomon and
#    reports NOT READY with the exact command to finish once Ollama is installed.
OLLAMA_APP_BIN="/Applications/Ollama.app/Contents/Resources/ollama"
if ! command -v ollama >/dev/null 2>&1 && [ -x "$OLLAMA_APP_BIN" ]; then PATH="$PATH:$(dirname "$OLLAMA_APP_BIN")"; export PATH; fi
OLLAMA_GUIDANCE="Could not install Ollama (network?) - install it from https://ollama.com/download, then run: npm run setup -- --models-only"
install_ollama_script() {
  local tmp status
  tmp="$(mktemp "${TMPDIR:-/tmp}/ollama-install.XXXXXX")"
  if curl -fsSL https://ollama.com/install.sh -o "$tmp"; then
    say "Running Ollama's official installer — it may ask for your password (sudo) to install system-wide."
    if sh "$tmp"; then status=0; else status=$?; fi
  else
    status=1
  fi
  rm -f "$tmp"
  return "$status"
}
if command -v ollama >/dev/null 2>&1; then
  echo "✓ Ollama installed ($(command -v ollama))"
else
  say "Installing Ollama (the local brain)"
  installed_ollama=0
  if [ "$OS" = "Darwin" ] && [ -n "$BREW" ]; then
    if brew_install_guarded ollama; then installed_ollama=1; fi
  elif install_ollama_script; then
    installed_ollama=1
  fi
  hash -r
  if [ "$installed_ollama" = "1" ] && command -v ollama >/dev/null 2>&1; then
    echo "✓ Ollama installed ($(command -v ollama))"
  else
    warn "$OLLAMA_GUIDANCE"
    echo "(continuing: dependencies and the build do not need Ollama)"
  fi
fi

# 4) On macOS with a Homebrew-managed Ollama, run it as a persistent, capped service (survives reboots;
#    one resident model + one request at a time fits an 8 GB Mac). Otherwise setup starts a capped
#    `ollama serve` itself when nothing is answering.
#    "Started" is not "working": brew reports success even when the service then crash-loops because :11434 is
#    already held by another Ollama (the Ollama app, a manual `ollama serve`) — and then the caps never reach the
#    server that actually answers. So the ✓ is printed only after checking that the process LISTENING on the port is
#    the brew service's own PID and that its environment (or the "server config" line it logged after this restart)
#    carries the caps. Anything less is said plainly, with the fix; none of it aborts the install.
SOLOMON_OLLAMA_MODELS_DIR="${SOLOMON_OLLAMA_MODELS_DIR:-$(node --input-type=module -e "import {resolveSolomonOllamaModelsDir} from './scripts/lib/solomon-user-data.mjs'; process.stdout.write(resolveSolomonOllamaModelsDir())")}";
export SOLOMON_OLLAMA_MODELS_DIR
mkdir -p "$SOLOMON_OLLAMA_MODELS_DIR"
OLLAMA_CAPS="OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1"
ollama_service_field() { # <json> <field> → value from `brew services info ollama --json` (first entry), or empty
  printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const e=Array.isArray(j)?j[0]:j;const v=e&&e[process.argv[1]];process.stdout.write(v===undefined||v===null?"":String(v))}catch{}})' "$2" 2>/dev/null || true
}
ollama_port_pids() { # PIDs listening on TCP :$1 (empty when nothing listens; "?" when lsof is unavailable)
  if ! command -v lsof >/dev/null 2>&1; then echo "?"; return; fi
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u | tr '\n' ' ' | sed 's/ $//' || true
}
ollama_caps_in() { # <text> <sep: = or :> → 0 when every cap is present with exactly its value
  local cap
  for cap in $OLLAMA_CAPS; do
    printf '%s' "$1" | grep -Eq "(^|[[:space:][])${cap%%=*}$2${cap#*=}([[:space:]]|]|$)" || return 1
  done
}
ollama_caps_seen() { # <text> <sep> → the OLLAMA_MAX_LOADED_MODELS / OLLAMA_NUM_PARALLEL settings actually present
  printf '%s' "$1" | grep -Eo "OLLAMA_(MAX_LOADED_MODELS|NUM_PARALLEL)$2[^[:space:]]*" | tr -d ']' | sort -u | tr '\n' ' ' | sed 's/ $//' || true
}
ollama_foreign_fix() { # <listener pids> <command line of the first>
  case "$2" in
    *Ollama.app*) echo "Fix: quit the Ollama app (menu-bar llama icon → Quit Ollama), then run:  brew services restart ollama" ;;
    *) echo "Fix: stop that Ollama (Ctrl-C the 'ollama serve' terminal, or: kill ${1%% *}), then run:  brew services restart ollama" ;;
  esac
}
ollama_brew_service() {
  local port=11434 info="" running="" status="" pid="" exit_code="" listeners="" who="" log log_lines_before=0 cfg="" env_text="" seen="" waited=0 wait_s
  wait_s="${SOLOMON_OLLAMA_SERVICE_WAIT:-15}"
  launchctl setenv OLLAMA_MAX_LOADED_MODELS 1 || true
  launchctl setenv OLLAMA_NUM_PARALLEL 1 || true
  launchctl setenv OLLAMA_MODELS "$SOLOMON_OLLAMA_MODELS_DIR" || true
  log="$("$BREW" --prefix 2>/dev/null || true)/var/log/ollama.log"
  if [ -f "$log" ]; then log_lines_before="$(wc -l < "$log" | tr -d ' ')"; fi

  # Another Ollama already on the port (not brew's service)? Starting the service would only crash-loop.
  info="$("$BREW" services info ollama --json 2>/dev/null || true)"
  pid="$(ollama_service_field "$info" pid)"
  listeners="$(ollama_port_pids "$port")"
  if [ -n "$listeners" ] && [ "$listeners" != "?" ] && [ "$listeners" != "$pid" ]; then
    who="$(ps -o command= -p "${listeners%% *}" 2>/dev/null | head -n 1 || true)"
    warn "Ollama is NOT running as the capped Homebrew service: port $port is already held by another Ollama (PID ${listeners}: ${who:-unknown command})."
    echo "The caps ($OLLAMA_CAPS) cannot reach that server, and brew's service cannot bind the port (it would crash-loop)."
    ollama_foreign_fix "$listeners" "$who"
    echo "(continuing: setup will use the Ollama that is answering, UNCAPPED — an 8 GB Mac may swap with two models loaded)"
    return 0
  fi

  # restart, not start: a service that is ALREADY running kept the environment it was launched with, so the
  # launchctl caps above reach it only through a fresh process. restart also starts a stopped service.
  if ! "$BREW" services restart ollama >/dev/null 2>&1; then
    warn "brew services could not start Ollama — setup will start it for this session."
    return 0
  fi

  while :; do
    info="$("$BREW" services info ollama --json 2>/dev/null || true)"
    running="$(ollama_service_field "$info" running)"; status="$(ollama_service_field "$info" status)"
    pid="$(ollama_service_field "$info" pid)"; exit_code="$(ollama_service_field "$info" exit_code)"
    listeners="$(ollama_port_pids "$port")"
    if [ "$running" = "true" ] && [ -n "$pid" ] && [ "$listeners" = "$pid" ] \
      && curl -fsS -m 2 "http://127.0.0.1:$port/api/version" >/dev/null 2>&1; then break; fi
    if [ "$waited" -ge "$wait_s" ]; then break; fi
    sleep 1; waited=$((waited + 1))
  done

  if [ -n "$listeners" ] && [ "$listeners" != "?" ] && [ "$listeners" != "$pid" ]; then
    who="$(ps -o command= -p "${listeners%% *}" 2>/dev/null | head -n 1 || true)"
    warn "Ollama service NOT running (brew status: ${status:-unknown}${exit_code:+, exit code $exit_code}): port $port is held by another Ollama (PID ${listeners}: ${who:-unknown command}), so brew's capped service keeps failing to start."
    echo "The server answering Solomon is that other Ollama — the caps ($OLLAMA_CAPS) do not apply to it."
    ollama_foreign_fix "$listeners" "$who"
    return 0
  fi
  if [ "$running" != "true" ] || [ -z "$pid" ]; then
    warn "Ollama service NOT running (brew status: ${status:-unknown}${exit_code:+, exit code $exit_code}) — setup will start Ollama for this session. See $log, then run:  brew services restart ollama"
    return 0
  fi
  if [ "$listeners" != "$pid" ] || ! curl -fsS -m 2 "http://127.0.0.1:$port/api/version" >/dev/null 2>&1; then
    warn "Ollama service started (brew, PID $pid) but could not be confirmed answering on port $port (listener: ${listeners:-none}) — caps not confirmed. If setup cannot reach it, run:  brew services restart ollama"
    return 0
  fi

  # The listener IS the service. Do the caps reach it? Its own environment first (ps -E); else the "server config"
  # line the server logged after THIS restart (older lines describe an older process).
  env_text="$(ps -E -ww -o command= -p "$pid" 2>/dev/null || true)"
  if [ -f "$log" ]; then cfg="$(tail -n +"$((log_lines_before + 1))" "$log" 2>/dev/null | grep 'server config' | tail -n 1 || true)"; fi
  if ollama_caps_in "$env_text" "=" || ollama_caps_in "$cfg" ":"; then
    echo "✓ Ollama service running (brew services, PID $pid on :$port; caps confirmed on the live server: 1 model / 1 request)"
    return 0
  fi
  seen="$(ollama_caps_seen "$env_text" "=")"
  [ -n "$seen" ] || seen="$(ollama_caps_seen "$cfg" ":")"
  if [ -n "$seen" ]; then
    warn "Ollama service running (brew services, PID $pid), but the caps did NOT reach it: the live server has ${seen} (wanted ${OLLAMA_CAPS})."
    echo "Fix: launchctl setenv OLLAMA_MAX_LOADED_MODELS 1; launchctl setenv OLLAMA_NUM_PARALLEL 1; brew services restart ollama"
  else
    warn "Ollama service running (brew services, PID $pid), caps not confirmed: its environment was not readable and it logged no server config since this restart."
    echo "To check: grep 'server config' \"$log\" | tail -n 1   (expect OLLAMA_MAX_LOADED_MODELS:1 and OLLAMA_NUM_PARALLEL:1)"
  fi
}
if [ "$MODE" != "voice" ] && [ "$OS" = "Darwin" ] && [ -n "$BREW" ] && "$BREW" list --formula ollama >/dev/null 2>&1; then
  ollama_brew_service
fi

# 5) Device-adaptive provisioning.
#    Default (`./install.sh`)        = base setup: deps + build + the local-model tier that fits + embeddings; then, on an
#                                      Apple-silicon Mac, the VOICE bundle (step 6) after one prompt (default Yes).
#    Full   (`./install.sh --full`)  = ALSO clones the pinned OSS upstreams + rebuilds the Python venvs +
#                                      builds the voice/media runtimes, choosing which engine bundles by RAM.
#    Voice  (`./install.sh --voice`) = only step 6 (no base setup): the repair / add-later path for voice.
# npm run setup must not ask "Launch Solomon now?" itself: install.sh has more to do (voice) and asks at the very end.
export SOLOMON_SETUP_NO_LAUNCH_PROMPT=1
rc=0
if [ "$MODE" = "full" ]; then
  if [ "$OS" = "Darwin" ] && [ -z "$BREW" ]; then
    offer_homebrew "--full on macOS needs it (compilers, cmake, Python 3.12/3.13)." || true
  fi
  if [ "$OS" = "Darwin" ] && [ -z "$BREW" ]; then
    fail "--full on macOS needs Homebrew (compilers, cmake, Python 3.12/3.13). Install it from https://brew.sh, then re-run ./install.sh --full  (plain ./install.sh works without it)."
    exit 1
  fi
  say "Running device-adaptive FULL provision (voice/media sources scaled to this machine — large download + builds)"
  set +e; npm run provision; rc=$?; set -e
elif [ "$MODE" = "base" ]; then
  say "Running device-adaptive setup (typed Solomon + fitting local models). Add --full to also provision voice/media sources."
  set +e; npm run setup; rc=$?; set -e
fi

# 6) Voice (wake word + speech) — ON by default on an Apple-silicon Mac, where the packaged voice runtime builds. It is
#    exactly the bundle the 8 GB RAM tier selects (scripts/lib/solomon-ram-tiers.mjs bundlesForRam → ['voice']), run
#    through the same provisioner as --full (npm run provision with SOLOMON_PROVISION_BUNDLES=voice), which builds
#    AND stages the packaged voice runtime (npm run solomon:build-voice-runtime) and keeps provision's own disk
#    preflight and the Homebrew upgrade-consent gate (SOLOMON_BREW_ALLOW_UPGRADE). One prompt, default Yes; skipped
#    with --no-voice / SOLOMON_SKIP_VOICE=1; a run nobody can answer installs it only with SOLOMON_VOICE=1. A skip or a
#    failure is NEVER fatal for the rest of the install — it ends with a loud VOICE NOT INSTALLED line instead.
VOICE_STATE="n/a"; VOICE_WHY=""
VOICE_SIZE_NOTE="about 15 GB of downloads and builds (about 8 GB on an 8 GB Mac, which gets the lean voice bundle; the provisioner checks free space first), typically 20–45 minutes"
voice_step() {
  local vrc
  if [ "$OS" != "Darwin" ] || [ "$APPLE_SILICON" != "1" ]; then
    if [ "$MODE" = "voice" ]; then VOICE_STATE="skipped"; VOICE_WHY="the packaged voice runtime builds on Apple-silicon macOS only (this is $OS $ARCHM); typed Solomon works here"; fi
    return 0
  fi
  if [ "$NO_VOICE" = "1" ]; then VOICE_STATE="skipped"; VOICE_WHY="skipped by request (--no-voice / SOLOMON_SKIP_VOICE=1)"; return 0; fi
  if [ "$MODE" = "base" ]; then
    say "Voice: wake word + speech-to-text + text-to-speech, all on this Mac — ${VOICE_SIZE_NOTE}."
    if is_interactive; then
      if ! ask_yes "Install voice now?"; then VOICE_STATE="skipped"; VOICE_WHY="you answered no"; return 0; fi
    elif [ "${SOLOMON_VOICE:-}" != "1" ]; then
      VOICE_STATE="skipped"; VOICE_WHY="non-interactive run (SOLOMON_VOICE=1 installs it without asking)"; return 0
    fi
  fi
  if [ -z "$BREW" ]; then
    if ! offer_homebrew "voice needs it (cmake, Python 3.12/3.13, uv, portaudio)."; then
      VOICE_STATE="failed"; VOICE_WHY="Homebrew is not installed (voice needs cmake + Python from it: https://brew.sh)"; return 0
    fi
  fi
  say "Provisioning the voice bundle (SOLOMON_PROVISION_BUNDLES=voice npm run provision, base setup not repeated)"
  set +e; SOLOMON_PROVISION_BUNDLES=voice SOLOMON_PROVISION_SKIP_SETUP=1 npm run provision; vrc=$?; set -e
  if [ "$vrc" = "0" ]; then VOICE_STATE="installed"; else VOICE_STATE="failed"; VOICE_WHY="the voice provisioner exited $vrc — the • lines in its PROVISION REPORT above name what did not finish"; fi
}
voice_report() {
  case "$VOICE_STATE" in
    installed) echo "✓ Voice installed and staged (wake word + speech). Say the wake word after launch; the mic permission prompt comes on first run." ;;
    skipped|failed)
      fail "VOICE NOT INSTALLED — run: ./install.sh --voice"
      echo "  (why: ${VOICE_WHY}. Typed Solomon works without it.)" ;;
  esac
}
if [ "$MODE" = "voice" ] || { [ "$MODE" = "base" ] && { [ "$rc" = "0" ] || [ "$rc" = "3" ]; }; }; then
  voice_step
fi

# The launch command comes from setup itself, so it carries an endpoint setup took from OLLAMA_HOST
# (the app reads only SOLOMON_OLLAMA_ENDPOINT; a bare command would check localhost:11434).
LAUNCH_CMD="$(node scripts/fresh-clone-setup.mjs --print-launch-command 2>/dev/null || true)"
[ -n "$LAUNCH_CMD" ] || LAUNCH_CMD="npm run desktop:run"

# At READY, a person at the keyboard is asked once; ./solomon sets PATH itself (keg-only node@24 + brew shellenv),
# so the launch works even where this terminal's PATH would not. Never asked in a non-interactive run.
offer_launch() {
  if ! is_interactive || [ "${SOLOMON_NO_LAUNCH:-}" = "1" ] || [ ! -x "$SCRIPT_DIR/solomon" ]; then return 0; fi
  if ask_yes "Launch Solomon now?"; then
    say "Launching Solomon (./solomon)…"
    exec "$SCRIPT_DIR/solomon"
  fi
  echo "Later, from any terminal:  $SCRIPT_DIR/solomon"
}

if [ "$MODE" = "voice" ]; then
  voice_report
  if [ "$VOICE_STATE" = "installed" ]; then
    say "Voice READY. Launch Solomon with:  ./solomon   (or: $LAUNCH_CMD)"
    offer_launch
    exit 0
  fi
  if [ "$VOICE_STATE" = "failed" ]; then exit 4; fi
  exit 0
fi

case "$rc" in
  0)
    say "READY. Launch Solomon with:  $LAUNCH_CMD"
    echo "From any NEW terminal:  $SCRIPT_DIR/solomon   (sets PATH for Homebrew + Node 24 itself, then runs npm run desktop:run)"
    echo "First run: the app's \"Get Solomon Ready\" screen walks you through the microphone/permission prompts; an external-brain key is optional (Set up accounts → Advanced). See SETUP.md#first-run"
    voice_report
    offer_launch ;;
  3)
    warn "Installed, but the local brain is NOT READY (no local model yet — see the NOT READY block above)."
    echo "Once Ollama is running:  npm run setup -- --models-only    then launch:  $LAUNCH_CMD"
    voice_report
    exit 3 ;;
  4)
    warn "READY for typed use, but some --full components did not provision (the • lines in the PROVISION REPORT above)."
    echo "Fix what they name, then re-run ./install.sh --full (finished steps are verified and skipped). Launch now with:  $LAUNCH_CMD"
    exit 4 ;;
  *)
    fail "Setup FAILED (exit $rc) — the error is printed above. Fix it and re-run ./install.sh"
    exit "$rc" ;;
esac
