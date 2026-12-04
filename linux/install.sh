#!/bin/sh
# Kingmaker Engine — Linux installer (4.3: engine + surfaces; 4.5.2 PATH fix).
# Idempotent: safe to run again. Installs into "$HOME/.local/share/kingmaker-engine"
# (override with KINGMAKER_ENGINE_HOME), links `kingmaker` and `kingmaker-shell`
# into "$HOME/.local/bin", and — 4.5.2 — integrates "$HOME/.local/bin" into the
# owner's shell profiles (marker block in ~/.profile, ~/.bashrc, and ~/.zshrc
# when present or zsh is the login shell) so a FRESH shell resolves `kingmaker`.
# Before 4.5.2 the installer only printed a note when the installer's own PATH
# lacked the bindir, and a fresh interactive shell still could not find the CLI.
# Everything is bundled and hash-verified: the Node 24 runtime, the engine's
# dependencies (prebuilt from the shipped lockfile), Ghidra 12.2 and a
# Temurin 25 JDK for Scripture Armor's scan engine, the Electron shell
# runtime, and the voice lane (Python wheelhouses + model weights, verified
# against voice/MANIFEST.sha256). No sudo, no system changes. The kernel
# lane is NEVER auto-activated by this installer — loading eBPF is the
# owner's explicit act (surface/kernel/prove.sh, with sudo).
set -eu
here="$(cd "$(dirname "$0")" && pwd -P)"
dest="${KINGMAKER_ENGINE_HOME:-$HOME/.local/share/kingmaker-engine}"
bindir="$HOME/.local/bin"
voice_state="not attempted"
shell_state="not attempted"
hands_state="not attempted"
brain_state="not attempted"
brain_rc=0

echo "Kingmaker Engine installer (4.3)"
echo "  package: $here"
echo "  install: $dest"

# --- step zero: verify the whole unit against its own hash manifest ------------
# One unit, one build, one hash set: SHA256SUMS was generated over this exact
# tree in the same pass that built it. A unit that does not verify does not
# install. (The append-never-replace release key bundle for the signed line
# lives in launcher/keys/ inside the unit; these staging units verify by
# manifest — their hash authority is born at the public release.)
if [ -f "$here/SHA256SUMS" ]; then
  echo "  unit: verifying SHA256SUMS (the unit's one hash set)…"
  if ( cd "$here" && sha256sum -c SHA256SUMS --quiet ) > /tmp/kingmaker-unit-verify.log 2>&1; then
    echo "  unit: SHA256SUMS verified"
  else
    echo "✗ unit hash verification FAILED — this unit is damaged or mixed with another generation; nothing installed." >&2
    tail -5 /tmp/kingmaker-unit-verify.log >&2
    exit 65
  fi
fi

verify() { # verify <file> <expected-sha256>
  actual="$(sha256sum "$1" | awk '{print $1}')"
  if [ "$actual" != "$2" ]; then
    echo "✗ hash mismatch on $1" >&2
    echo "  expected $2" >&2; echo "  actual   $actual" >&2
    exit 65
  fi
}

# --- payload -------------------------------------------------------------------
mkdir -p "$dest"
( cd "$here" && tar -cf - --exclude='./node-runtime.tar.xz' --exclude='./tools-archives' --exclude='./surface-archives' . ) | ( cd "$dest" && tar --no-same-owner -xf - )

# --- bundled Node 24 runtime ---------------------------------------------------
if [ ! -x "$dest/node/bin/node" ]; then
  echo "  runtime: unpacking bundled Node 24"
  tar -xJf "$here/node-runtime.tar.xz" -C "$dest"
  mv "$dest"/node-v*-linux-x64 "$dest/node"
fi
"$dest/node/bin/node" --version

# --- engine server dependencies (prebuilt; npm ci is the fallback) -------------
if [ ! -f "$dest/engine/solomon/server/node_modules/tsx/dist/cli.mjs" ]; then
  echo "  deps: installing engine server dependencies (npm ci, one-time)"
  ( cd "$dest/engine/solomon/server" && "$dest/node/bin/npm" ci --no-audit --no-fund )
fi

# --- Scripture Armor's scan engine: Ghidra 12.2 + Temurin JDK 25 ---------------
tools="$dest/tools"
mkdir -p "$tools"
if [ ! -f "$tools/ghidra_12.2_PUBLIC/support/analyzeHeadless" ]; then
  echo "  armor: verifying Ghidra 12.2 (NSA release hash)"
  verify "$here/tools-archives/ghidra-12.2.zip" "2c2cd776db3c1f6a097ba418922378ac3649cadd5e844a6f5f088ae628a7be67"
  ( cd "$tools" && unzip -q "$here/tools-archives/ghidra-12.2.zip" )
fi
if [ ! -x "$tools/jdk25/bin/java" ]; then
  echo "  armor: verifying Temurin JDK 25 (Adoptium hash)"
  verify "$here/tools-archives/jdk25-linux.tar.gz" "dbb698396d478e7fa2b1e50f4103324b2a99b90569ee27c33f2261f9215cf41e"
  tar -xzf "$here/tools-archives/jdk25-linux.tar.gz" -C "$tools"
  mv "$tools"/jdk-25* "$tools/jdk25"
fi
"$tools/jdk25/bin/java" -version 2>&1 | head -1

# --- surface shell: Electron (the stack's shell runtime, hash-verified) --------
if [ -f "$here/surface-archives/electron-linux-x64.zip" ]; then
  if [ ! -x "$dest/surface/electron/electron" ]; then
    echo "  shell: verifying Electron (official release hash)"
    verify "$here/surface-archives/electron-linux-x64.zip" "2b7fd1b866667fd1562ea19afe3e358bd9c2b0f690d4f2369c3e14959e1f2272"
    mkdir -p "$dest/surface/electron"
    ( cd "$dest/surface/electron" && unzip -q "$here/surface-archives/electron-linux-x64.zip" )
    chmod +x "$dest/surface/electron/electron"
  fi
  shell_state="installed (kingmaker-shell)"
else
  shell_state="absent from this package"
fi

# --- voice lane: Python venvs from the bundled wheelhouse + bundled weights ----
# Mirrors the in-tree Linux pattern (solomon/desktop/linux/setup-voice.sh):
# pinned venvs, weights cached locally, one real synthesis as the proof.
voice_dir="$dest/voice"
if [ -d "$voice_dir/wheelhouse" ]; then
  echo "  voice: verifying wheelhouse + weights (voice/MANIFEST.sha256)"
  if ( cd "$voice_dir" && sha256sum -c MANIFEST.sha256 > /dev/null 2>&1 ); then
    py="$(command -v python3.12 || command -v python3 || true)"
    if [ -z "$py" ]; then
      voice_state="NOT BUILT — python3 not found. Install Python 3.12 (e.g. sudo apt install python3.12 python3.12-venv), then re-run ./install.sh"
      echo "  voice: $voice_state" >&2
    else
      case "$("$py" -c 'import sys; print("%d.%d" % sys.version_info[:2])')" in
        3.12) : ;;
        *) py="" ;;
      esac
      if [ -z "$py" ]; then
        voice_state="NOT BUILT — the pinned voice venvs need Python 3.12 (found a different python3). Install python3.12 + python3.12-venv, then re-run ./install.sh"
        echo "  voice: $voice_state" >&2
      else
        build_venv() { # build_venv <name> <requirements-file>
          if [ ! -x "$voice_dir/$1/bin/python" ]; then
            "$py" -m venv "$voice_dir/$1"
            "$voice_dir/$1/bin/python" -m pip install --quiet --no-index --find-links "$voice_dir/wheelhouse" -r "$voice_dir/$2"
          fi
        }
        echo "  voice: building venvs from the bundled wheelhouse (offline)"
        build_venv venv-fasterwhisper requirements-fasterwhisper.txt
        build_venv venv-kokoro requirements-kokoro.txt
        build_venv venv-wake requirements-wake.txt
        sidecar="$dest/engine/solomon/server/voice-sidecar"
        out="$(mktemp /tmp/kingmaker-voice-XXXXXX.wav)"
        # STT check: transcribe the package's own fixture (offline) and match
        # the expected phrase — a real recognition proof, not a file check.
        if HF_HUB_OFFLINE=1 SOLOMON_FW_MODEL_DIR="$voice_dir/models/faster-whisper" \
            "$voice_dir/venv-fasterwhisper/bin/python" "$sidecar/faster_whisper_stt.py" \
            "$voice_dir/test/stt-fixture.wav" en > /tmp/kingmaker-stt-check.json 2>&1 \
            && grep -qi 'yellow lamps' /tmp/kingmaker-stt-check.json; then
          stt_state="transcription proven (faster-whisper tiny.en, fixture matched)"
        else
          stt_state="STT check FAILED — see /tmp/kingmaker-stt-check.json"
        fi
        # Wake check: the spotter loads its model and reports readiness.
        if printf '%s\n' '{"op":"get_wake_readiness"}' | SOLOMON_WAKE_MODEL_DIR="$voice_dir/models/kws" \
            SOLOMON_WAKE_KEYWORDS="$sidecar/solomon-wake-keywords.txt" \
            timeout 120 "$voice_dir/venv-wake/bin/python" "$sidecar/wake_spotter.py" 2>/dev/null | grep -q 'MODEL_LOADED'; then
          wake_state="wake model loaded (sherpa-onnx kws)"
        else
          wake_state="wake check FAILED"
        fi
        # TTS check: one real synthesis per lane; either lane passing proves TTS.
        # Lane 1 = desktop ONNX lane (kokoro_onnx_tts.py); lane 2 = KPipeline.
        spacy_dir="$voice_dir/venv-kokoro/lib/python3.12/site-packages/en_core_web_sm/en_core_web_sm-3.8.0"
        # Lane 1 is driven the way the engine's voice runtime drives it:
        # kokoro_onnx_tts.py is a stdin JSON-lines sidecar (a synthesize op in,
        # a tts.synthesized event out). Calling it as an argv one-shot loads the
        # model, prints tts.ready, and then waits on stdin — no synthesis ever
        # happens (with a terminal stdin it hangs the install outright).
        if printf '%s\n%s\n' "{\"op\":\"synthesize\",\"text\":\"Kingmaker voice check.\",\"out\":\"$out\",\"voice\":\"af_heart\"}" '{"op":"shutdown"}' \
            | SOLOMON_KOKORO_ONNX_MODEL="$voice_dir/models/kokoro-onnx/kokoro-v1.0.onnx" \
              SOLOMON_KOKORO_ONNX_VOICES="$voice_dir/models/kokoro-onnx/voices-v1.0.bin" \
              SOLOMON_SPACY_MODEL="$spacy_dir" \
              timeout 600 "$voice_dir/venv-kokoro/bin/python" "$sidecar/kokoro_onnx_tts.py" > /tmp/kingmaker-voice-check.json 2>&1 \
            && grep -q '"event": "tts.synthesized"' /tmp/kingmaker-voice-check.json; then
          tts_state="synthesis proven (kokoro-onnx lane)"
        elif HF_HOME="$voice_dir/models/hf" HF_HUB_OFFLINE=1 "$voice_dir/venv-kokoro/bin/python" \
            "$sidecar/kokoro_tts.py" "Kingmaker voice check." "$out" > /tmp/kingmaker-voice-check.json 2>&1 \
            && grep -q '"ok": true' /tmp/kingmaker-voice-check.json; then
          tts_state="synthesis proven (kokoro pipeline lane)"
        else
          tts_state="TTS check FAILED on both lanes — see /tmp/kingmaker-voice-check.json and the spacy G2P note in SURFACE-REPORT.md"
        fi
        voice_state="STT: $stt_state | wake: $wake_state | TTS: $tts_state"
        echo "  voice: $voice_state"
        rm -f "$out"
      fi
    fi
  else
    voice_state="NOT BUILT — voice/MANIFEST.sha256 verification failed; the package is damaged, re-download it"
    echo "  voice: $voice_state" >&2
  fi
fi

# --- local brain: the bundled Ollama runtime + the default models ---------------
# The unit carries its own Ollama (brain/ollama, CPU runtime) so a fresh install
# provisions a working LOCAL brain through the unit's own door — no separate
# download, no cloud sign-in. If the owner already runs Ollama on :11434 the
# models are pulled through it (into its store); otherwise the bundled binary
# serves transiently, pulls into brain/models inside the install, and stops —
# `kingmaker start` starts it again from there (lib/ollama-runtime.mjs).
ollama_bin="$dest/brain/ollama/bin/ollama"
brain_models="$dest/brain/models"
if [ -x "$ollama_bin" ]; then
  mkdir -p "$brain_models"
  brain_started=0
  brain_pid=""
  if curl -fs --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    brain_state="owner's Ollama already answering on :11434; models pulled through it"
  else
    OLLAMA_MODELS="$brain_models" OLLAMA_HOST="127.0.0.1:11434" OLLAMA_MAX_LOADED_MODELS=1 \
      "$ollama_bin" serve >/tmp/kingmaker-ollama-install.log 2>&1 &
    brain_pid=$!
    brain_started=1
    bi=0
    while [ $bi -lt 60 ]; do
      curl -fs --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && break
      bi=$((bi + 1)); sleep 1
    done
    brain_state="bundled Ollama provisioned the model store at $brain_models"
  fi
  if curl -fs --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    # Payload seed (fix-lane rf5, patch 0002): the Granite router's manifest + config +
    # template ship inside the unit (brain/seed/..., ~8 KB, content-addressed), so install
    # no longer depends on small HuggingFace registry GETs — the class that failed every
    # attempt across the 4.3 gauntlet while the 2.1 GB layer downloaded fine over the CDN.
    # Each blob is copied only when its sha256 equals its name; the manifest is placed
    # only when absent. Afterwards the pull needs just the bulk layer (resumable) plus a
    # manifest re-check. When the owner's own Ollama serves :11434 its store is its own —
    # this seeds the bundled store; that path relies on the pull backoff alone.
    brain_seed="$here/brain/seed/hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF"
    if [ -d "$brain_seed" ]; then
      mkdir -p "$brain_models/manifests/hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF" "$brain_models/blobs"
      for brain_blob in f7cd6d0e3bf9d96cb93d2c64759c419ea1cb818151b59347e69e7f37dbe35c3b 0f6ec9740c765c3fb0dc38fe25f4d283c3bc1ede32b76f81c3a971daef20f76c; do
        if [ -f "$brain_seed/blobs/sha256-$brain_blob" ] && [ "$(sha256sum "$brain_seed/blobs/sha256-$brain_blob" | awk '{print $1}')" = "$brain_blob" ]; then
          if [ ! -f "$brain_models/blobs/sha256-$brain_blob" ]; then
            cp "$brain_seed/blobs/sha256-$brain_blob" "$brain_models/blobs/sha256-$brain_blob"
          fi
        else
          echo "  brain: payload seed blob sha256-$brain_blob failed verification — not seeded (the pull will fetch it)" >&2
        fi
      done
      if [ -f "$brain_seed/i1-Q4_K_M" ] && [ ! -f "$brain_models/manifests/hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF/i1-Q4_K_M" ]; then
        cp "$brain_seed/i1-Q4_K_M" "$brain_models/manifests/hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF/i1-Q4_K_M"
      fi
    fi
    brain_pulled=""
    brain_failed=""
    pull_model() { # bounded backoff: 5 attempts, 10/30/90/270 s apart — registry stalls
      # (HF manifest fetches especially) are a known blip class, and one 5 s retry did not
      # survive it (4.3 gauntlet: the Granite config fetch failed every attempt for ~5 h
      # while the 2.1 GB layer beside it downloaded fine).
      pm_try=1
      while [ "$pm_try" -le 5 ]; do
        if OLLAMA_MODELS="$brain_models" "$ollama_bin" pull "$1" >>/tmp/kingmaker-ollama-install.log 2>&1; then
          return 0
        fi
        if [ "$pm_try" -lt 5 ]; then
          case "$pm_try" in
            1) pm_delay=10 ;;
            2) pm_delay=30 ;;
            3) pm_delay=90 ;;
            *) pm_delay=270 ;;
          esac
          echo "  brain: pull of $1 failed (attempt $pm_try of 5); retrying in ${pm_delay}s" >>/tmp/kingmaker-ollama-install.log
          sleep "$pm_delay"
        fi
        pm_try=$((pm_try + 1))
      done
      return 1
    }
    # nomic-embed-text: the intent embedder's Ollama backend (runtime/intent-embedding-router.ts)
    # requests this model; provisioned here so selecting it never 404s (patch 0003).
    for bm in qwen3:0.6b qwen3:1.7b qwen2.5-coder:1.5b nomic-embed-text hf.co/mradermacher/Huihui-granite-4.1-3b-abliterated-i1-GGUF:i1-Q4_K_M; do
      if pull_model "$bm"; then
        brain_pulled="$brain_pulled $bm"
      else
        brain_failed="$brain_failed $bm"
      fi
    done
    if [ -n "$brain_failed" ]; then
      brain_state="BRAIN INCOMPLETE — model pull failed for:$brain_failed (log: /tmp/kingmaker-ollama-install.log). Re-run ./install.sh with a network connection."
      brain_rc=69
    else
      brain_state="$brain_state; models:$brain_pulled"
    fi
  else
    brain_state="BRAIN NOT PROVISIONED — Ollama did not answer on :11434 (log: /tmp/kingmaker-ollama-install.log). Re-run ./install.sh, then kingmaker doctor."
    brain_rc=69
  fi
  if [ "$brain_started" = "1" ]; then kill "$brain_pid" 2>/dev/null || true; fi
  echo "  brain: $brain_state"
else
  brain_state="bundled Ollama missing from this package (brain/ollama/bin/ollama)"
  brain_rc=69
  echo "  brain: $brain_state" >&2
fi

# --- hands (Linux): the governed MCP server + its probe ------------------------
if [ -f "$dest/surface/hands/ghost-hands-linux.mjs" ]; then
  chmod +x "$dest/surface/hands/ghost" "$dest/surface/hands/ghost-hands-linux.mjs" 2>/dev/null || true
  hands_state="$("$dest/node/bin/node" "$dest/surface/hands/ghost-hands-linux.mjs" --probe 2>/dev/null || echo 'probe failed — run it by hand for the reason')"
fi

# --- launchers on PATH -----------------------------------------------------------
# KINGMAKER-PATH-STEP-BEGIN — 4.5.2: this whole block is the PATH step. The test
# harness (pkg-work/linux/test-path-step.sh) extracts exactly the text between
# the BEGIN/END markers and runs it in a sandbox HOME, so keep the block
# self-contained: it may use only $dest, $bindir and $HOME.
mkdir -p "$bindir"
ln -sf "$dest/kingmaker" "$bindir/kingmaker"
ln -sf "$dest/kingmaker-shell" "$bindir/kingmaker-shell"
chmod +x "$dest/kingmaker" "$dest/kingmaker-shell" "$dest/engine/bin/kingmaker" 2>/dev/null || true
export PATH="$bindir:$PATH"
# Shell-profile integration: a symlink in ~/.local/bin only helps a shell whose
# PATH already contains it. Stock Ubuntu/Debian ~/.profile adds it at LOGIN when
# the directory exists, but interactive non-login bash reads ~/.bashrc (which
# does not add it), and zsh/fish never add it. Add one idempotent, marker-fenced
# block to each profile a fresh shell actually reads; re-runs change nothing.
km_path_marker='# >>> kingmaker PATH (installer) >>>'
km_path_line='case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
km_path_add() { # km_path_add <profile-file> <create:0|1>
  km_f="$1"
  if [ ! -f "$km_f" ] && [ "$2" != "1" ]; then return 0; fi
  if [ -f "$km_f" ] && grep -qF "$km_path_marker" "$km_f" 2>/dev/null; then return 0; fi
  {
    printf '%s\n' "$km_path_marker"
    printf '%s\n' "$km_path_line"
    printf '%s\n' '# <<< kingmaker PATH (installer) <<<'
  } >> "$km_f" || echo "  warning: could not update $km_f — add $bindir to your PATH by hand" >&2
}
# All four are written unconditionally: each file is read by exactly one shell
# family, so a file for a shell the owner does not use today is inert, and the
# CLI stays on PATH if they switch shells later. zsh reads ~/.zprofile (login)
# and ~/.zshrc (interactive) — never ~/.profile; bash reads ~/.profile or
# ~/.bash_profile (login) and ~/.bashrc (interactive).
km_path_add "$HOME/.profile" 1
km_path_add "$HOME/.bashrc" 1
km_path_add "$HOME/.zprofile" 1
km_path_add "$HOME/.zshrc" 1
km_path_add "$HOME/.bash_profile" 1
case ":$PATH:" in
  *":$bindir:"*) echo "  path: $bindir is on PATH (this shell, and fresh shells via your profiles)" ;;
  *) echo "  note: add $bindir to your PATH:  export PATH=\"$bindir:\$PATH\"" ;;
esac
# KINGMAKER-PATH-STEP-END

echo "✓ installed — engine + Scripture Armor + surfaces."
echo "  engine:  $("$dest/node/bin/node" --version) runtime, doctor: kingmaker doctor"
echo "  shell:   $shell_state"
echo "  brain:   $brain_state"
echo "  voice:   $voice_state"
echo "  hands:   $hands_state"
echo "  kernel:  observation lane present; activation is your act:  sudo $dest/surface/kernel/prove.sh"
echo "  Start the engine:  kingmaker"
echo "  Start the armor:   cd $dest/scripture-armor && node launch.mjs"
echo "  Brain: the local brain above is the default — it runs on this machine. Optional cloud brains (your own sign-ins): kingmaker brain claude | chatgpt | grok"
exit "$brain_rc"
