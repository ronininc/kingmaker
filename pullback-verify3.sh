#!/bin/bash
# Attempt 3: parallel pre-download (parts 00-02), pipelined feed in order, per-part files deleted as fed.
set -u
SCRATCH=/home/hatch/workspace/kingmaker-452-build/pullback-scratch
CLI=/opt/hatch/bin/hatch_gws_cli
mkdir -p "$SCRATCH"
cd "$SCRATCH" || exit 1
LOG="$SCRATCH/verify3.log"
: > "$LOG"
rm -f hashfifo hash.out part.bin
declare -A IDS=( [00]=1_f1TKYtlU4lz52fwuTtQqLcdcn-4R5zq [01]=1SlQhh7BWsOyDTKLIXop3yYcrINMSMo1H [02]=1iB7Q4nip0KIsL43XqkuDnTWDSr7pYCd9 [03]=1WyzxQBqITsKCbHc9NqUxl7iawRaFRSme [04]=1cnk51WnJXAcYS98mWlnPuKPYzAkNS9uB )
declare -A EXP=( [00]=524288000 [01]=524288000 [02]=524288000 [03]=524288000 [04]=491404918 )
dl() { # $1 = part num
  local p="$1" f="part-$1.bin"
  if [ -f "$f" ] && [ "$(stat -c %s "$f")" = "${EXP[$p]}" ]; then
    echo "[$(date -u +%H:%M:%S)] part-$p already complete on disk, reusing" >> "$LOG"
    return 0
  fi
  echo "[$(date -u +%H:%M:%S)] downloading part-$p" >> "$LOG"
  "$CLI" drive files get --params "{\"fileId\":\"${IDS[$p]}\",\"alt\":\"media\"}" --output "$SCRATCH/$f" >> "$LOG" 2>&1
  local rc=$?
  local sz=0; [ -f "$f" ] && sz=$(stat -c %s "$f")
  echo "part-$p download rc=$rc bytes=$sz expected=${EXP[$p]}" >> "$LOG"
  [ $rc -eq 0 ] && [ "$sz" = "${EXP[$p]}" ]
}
mkfifo hashfifo
sha256sum < hashfifo > hash.out &
SUMPID=$!
exec 3> hashfifo
feed() { # $1 = part num; assumes file present and complete
  local p="$1" f="part-$1.bin"
  cat "$f" >&3
  rm -f "$f"
  echo "part-$p fed+deleted" >> "$LOG"
}
fail() { echo "VERIFY3 FAILED: $1" >> "$LOG"; exec 3>&-; wait $SUMPID 2>/dev/null; echo "VERIFY3 ABORTED" >> "$LOG"; exit 1; }
dl 00 & D0=$!
dl 01 & D1=$!
dl 02 & D2=$!
wait $D0 || fail "part-00 download"
feed 00
wait $D1 || fail "part-01 download"
feed 01
dl 03 & D3=$!
wait $D2 || fail "part-02 download"
feed 02
wait $D3 || fail "part-03 download"
feed 03
dl 04 || fail "part-04 download"
feed 04
exec 3>&-
wait $SUMPID
echo "sha256sum output: $(cat hash.out)" >> "$LOG"
echo "VERIFY3 DONE" >> "$LOG"
