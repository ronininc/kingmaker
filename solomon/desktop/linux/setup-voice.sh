#!/bin/sh
# Server-side reply voice (Kokoro-82M, Apache-2.0) for the headless Solomon service, on the CPU.
#
#   sudo /opt/Solomon/resources/linux/setup-voice.sh [--rocm]
#
# 1. creates /var/lib/solomon/voice/venv-kokoro (Python 3.12) from the same pinned requirements the Mac
#    provisioner uses (resources/linux/voice/venv-kokoro.txt), with the CPU build of torch (PyPI's default
#    Linux torch is the CUDA build, ~3 GB of NVIDIA libraries this box cannot use);
# 2. downloads the Kokoro-82M weights ONCE into /var/lib/solomon/voice/hf and proves a real synthesis;
# 3. adds SOLOMON_KOKORO_PYTHON, HF_HOME and HF_HUB_OFFLINE=1 to /etc/solomon/solomon.env (inference then
#    never touches the network), unless they are already there.
# --rocm installs the ROCm torch build instead of CPU (unproven on gfx1151; the CPU path is the default).
# Needs: python3.12-venv (apt install python3-venv). The packaged whisper.cpp needs nothing from this.
set -eu

here=$(dirname -- "$(readlink -f -- "$0")")
voice_home=/var/lib/solomon/voice
venv=$voice_home/venv-kokoro
torch_index=https://download.pytorch.org/whl/cpu
[ "${1:-}" = "--rocm" ] && torch_index=https://download.pytorch.org/whl/rocm6.4

[ "$(id -u)" = 0 ] || { echo "setup-voice: run with sudo" >&2; exit 1; }
id solomon >/dev/null 2>&1 || { echo "setup-voice: run install-server.sh first (no solomon user)" >&2; exit 1; }
[ -f "$here/voice/venv-kokoro.txt" ] && [ -f "$here/voice/kokoro_tts.py" ] || { echo "setup-voice: $here/voice is incomplete (reinstall the package)" >&2; exit 1; }
py=$(command -v python3.12 || command -v python3 || true)
[ -n "$py" ] || { echo "setup-voice: python3 not found (apt install python3 python3-venv)" >&2; exit 1; }
case "$("$py" -c 'import sys; print("%d.%d" % sys.version_info[:2])')" in
  3.12) ;;
  *) echo "setup-voice: the pinned Kokoro venv is Python 3.12; $py is $("$py" -V 2>&1)" >&2; exit 1 ;;
esac

install -d -m 0750 -o solomon -g solomon "$voice_home" "$voice_home/hf"
as_solomon() { runuser -u solomon -- env HOME=/var/lib/solomon HF_HOME="$voice_home/hf" "$@"; }

if [ ! -x "$venv/bin/python" ]; then
  as_solomon "$py" -m venv "$venv"
fi
as_solomon "$venv/bin/python" -m pip install --quiet --upgrade pip
pin=$(grep -E '^torch==' "$here/voice/venv-kokoro.txt" | head -1)
as_solomon "$venv/bin/python" -m pip install --quiet --index-url "$torch_index" "$pin"
# Everything else exactly as pinned (torch is already satisfied by the build above).
as_solomon "$venv/bin/python" -m pip install --quiet -r "$here/voice/venv-kokoro.txt"

# One real synthesis: downloads the weights + the default voice into HF_HOME, and proves audio comes out.
out=$(mktemp /tmp/solomon-kokoro-XXXXXX.wav)
chown solomon "$out"
result=$(as_solomon "$venv/bin/python" "$here/voice/kokoro_tts.py" "Solomon voice check." "$out" | tail -1)
rm -f "$out"
case "$result" in
  *'"ok": true'*) echo "kokoro synthesis ok: $result" ;;
  *) echo "setup-voice: synthesis failed: $result" >&2; exit 1 ;;
esac

env_file=/etc/solomon/solomon.env
if [ -f "$env_file" ] && ! grep -q '^SOLOMON_KOKORO_PYTHON=' "$env_file"; then
  printf '\n# Added by setup-voice.sh: server-side Kokoro voice, weights cached locally, no network at inference.\nSOLOMON_KOKORO_PYTHON=%s\nHF_HOME=%s\nHF_HUB_OFFLINE=1\n' "$venv/bin/python" "$voice_home/hf" >> "$env_file"
  echo "added the Kokoro settings to $env_file; apply: systemctl restart solomon"
else
  echo "set in the service env: SOLOMON_KOKORO_PYTHON=$venv/bin/python HF_HOME=$voice_home/hf HF_HUB_OFFLINE=1"
fi
