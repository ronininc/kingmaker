#!/bin/sh
# Prove the headless Solomon service on THIS machine. Prints PASS / FAIL / SKIP / INFO lines and exits non-zero
# on any FAIL. Used in the Linux proof container and on each EVO-X2 (docs/EVO_X2_ARRIVAL_CHECKLIST.md).
#
#   sudo /opt/Solomon/resources/linux/proof-server.sh [--wav <speech.wav>] [--no-kill]
#
#   --wav      a speech WAV (any rate/channels; it is converted to 16 kHz mono) sent through
#              POST /api/voice-sidecar/transcribe-audio, i.e. the service's own whisper.cpp lane
#   --no-kill  skip the restart-after-SIGKILL check
set -u

port=${SOLOMON_PORT:-3001}
base=http://127.0.0.1:$port
wav=
kill_check=1
while [ $# -gt 0 ]; do
  case "$1" in
    --wav) wav=${2:?--wav needs a file}; shift 2 ;;
    --no-kill) kill_check=0; shift ;;
    *) echo "proof-server: unknown option $1" >&2; exit 2 ;;
  esac
done
for tool in curl jq python3 systemctl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "proof-server: needs $tool (apt install curl jq python3)" >&2; exit 2; }
done
here=$(dirname -- "$(readlink -f -- "$0")")
resources=$(dirname -- "$here")
fails=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; fails=$((fails + 1)); }
skip() { echo "SKIP $1"; }
info() { echo "INFO $1"; }
healthy() { curl -fsS -m 5 "$base/api/health" 2>/dev/null | grep -q '"ok":true'; }
wait_healthy() { i=0; while [ $i -lt "$1" ]; do healthy && return 0; sleep 2; i=$((i + 2)); done; return 1; }

# 1. the unit
[ "$(systemctl is-enabled solomon 2>/dev/null)" = enabled ] && pass "solomon.service is enabled (starts at boot)" || fail "solomon.service is not enabled"
[ "$(systemctl is-active solomon 2>/dev/null)" = active ] && pass "solomon.service is active" || fail "solomon.service is not active ($(systemctl is-active solomon 2>&1))"
restart=$(systemctl show solomon -p Restart --value 2>/dev/null)
[ "$restart" = always ] && pass "Restart=always" || fail "Restart=$restart"
user=$(systemctl show solomon -p User --value 2>/dev/null)
info "runs as user=${user:-?} pid=$(systemctl show solomon -p MainPID --value) since=$(systemctl show solomon -p ActiveEnterTimestamp --value)"

# 2. health
if healthy; then
  pass "GET /api/health ok on 127.0.0.1:$port"
  info "health: $(curl -fsS -m 5 "$base/api/health" | head -c 300)"
else
  fail "GET /api/health is not ok on 127.0.0.1:$port"
fi
if command -v ss >/dev/null 2>&1; then
  if ss -ltnH "sport = :$port" | awk '{print $4}' | grep -qvE '^(127\.0\.0\.1|\[::1\]):'; then fail "port $port listens beyond loopback"; else pass "port $port listens on loopback only"; fi
fi

# 3. restart after a crash
if [ "$kill_check" = 1 ]; then
  before=$(systemctl show solomon -p MainPID --value)
  systemctl kill -s KILL solomon
  started=$(date +%s)
  if wait_healthy 300; then
    # health can answer while the unit is still "activating" (its ExecStartPost gate polls every 2 s)
    i=0; while [ "$(systemctl is-active solomon)" != active ] && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
    after=$(systemctl show solomon -p MainPID --value)
    if [ "$after" != "$before" ] && [ "$(systemctl is-active solomon)" = active ]; then
      pass "restarted after SIGKILL in $(( $(date +%s) - started ))s (pid $before -> $after)"
    else
      fail "health answered after SIGKILL but the unit did not restart (pid $before -> $after)"
    fi
  else
    fail "no healthy restart within 300s after SIGKILL"
  fi
else
  skip "restart-after-SIGKILL (--no-kill)"
fi

# 4. speech to text through the service
vr=$resources/voice-runtime
if [ -x "$vr/stt/whisper-cli" ]; then
  pass "packaged whisper.cpp present ($(jq -r '.stt.upstream.tag + " backends=" + (.stt.backends | length | tostring) + " vulkan=" + (.stt.vulkan | tostring)' "$vr/manifest.json" 2>/dev/null))"
  if [ -n "$wav" ]; then
    tmp=$(mktemp -d)
    if python3 - "$wav" "$tmp/in.wav" <<'PY'
import sys, wave
src, dst = sys.argv[1], sys.argv[2]
with wave.open(src, 'rb') as r:
    ch, width, rate, frames = r.getnchannels(), r.getsampwidth(), r.getframerate(), r.readframes(r.getnframes())
if (ch, width, rate) != (1, 2, 16000):
    import audioop  # Python <= 3.12 (Ubuntu 24.04); a 16 kHz mono 16-bit WAV needs no conversion
    if width != 2: frames = audioop.lin2lin(frames, width, 2)
    if ch == 2: frames = audioop.tomono(frames, 2, 0.5, 0.5)
    if rate != 16000: frames, _ = audioop.ratecv(frames, 2, 1, rate, 16000, None)
frames = frames[: 16000 * 2 * 19]
with wave.open(dst, 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(frames)
PY
    then
      printf '{"audioBase64":"%s"}' "$(base64 -w0 "$tmp/in.wav")" > "$tmp/body.json"
      started=$(date +%s%N)
      out=$(curl -sS -m 120 -H 'content-type: application/json' --data-binary @"$tmp/body.json" "$base/api/voice-sidecar/transcribe-audio")
      ms=$(( ($(date +%s%N) - started) / 1000000 ))
      text=$(printf '%s' "$out" | jq -r '.data.transcript // empty' 2>/dev/null)
      lane=$(printf '%s' "$out" | jq -r '.data.lane // empty' 2>/dev/null)
      if [ -n "$text" ]; then pass "service transcribed the WAV via $lane in ${ms}ms: \"$(printf '%s' "$text" | cut -c1-100)\""; else fail "transcription through the service failed: $(printf '%s' "$out" | head -c 300)"; fi
    else
      fail "could not convert $wav to 16 kHz mono"
    fi
    rm -rf "$tmp"
  else
    skip "service transcription (pass --wav <speech.wav>)"
  fi
  dev=$("$vr/stt/whisper-cli" -m "$vr/models/stt/ggml-base.bin" -f /dev/null 2>&1 | grep -E 'ggml_vulkan: [0-9]+ = ' | head -2 | sed 's/^ *//')
  [ -n "$dev" ] && info "whisper Vulkan devices: $dev" || info "whisper sees no Vulkan device (runs on the CPU backend)"
else
  skip "no packaged whisper.cpp (see LINUX_BUILD_DISCLOSURE.txt)"
fi
voice_ready=$(curl -fsS -m 10 "$base/api/voice-sidecar/readiness" 2>/dev/null | jq -c '[.data.inventory[]? | {lane, state}]' 2>/dev/null)
[ -n "$voice_ready" ] && info "voice lanes: $voice_ready"

# 5. GPU, Ollama, Tailscale facts (recorded, not judged here)
for card in /sys/class/drm/card*/device; do
  [ "$(cat "$card/vendor" 2>/dev/null)" = 0x1002 ] || continue
  info "amdgpu $card vram=$(cat "$card/mem_info_vram_total" 2>/dev/null) gtt=$(cat "$card/mem_info_gtt_total" 2>/dev/null)"
done
grep -hE '^(gfx_target_version|simd_count|cpu_cores_count) ' /sys/class/kfd/kfd/topology/nodes/*/properties 2>/dev/null | paste -sd' ' | sed 's/^/INFO kfd: /'
if curl -fsS -m 3 http://127.0.0.1:11434/api/version >/dev/null 2>&1; then
  info "ollama $(curl -fsS -m 3 http://127.0.0.1:11434/api/version) loaded=$(curl -fsS -m 3 http://127.0.0.1:11434/api/ps | jq -c '[.models[]? | {name, size_vram}]')"
else
  skip "ollama not answering on 127.0.0.1:11434"
fi
command -v tailscale >/dev/null 2>&1 && info "tailscale: $(tailscale status --self --peers=false 2>/dev/null | head -1)" || skip "tailscale not installed"

echo
[ "$fails" = 0 ] && echo "PROOF: all checks passed" || echo "PROOF: $fails check(s) FAILED"
[ "$fails" = 0 ]
