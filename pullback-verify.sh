#!/bin/bash
# Stream verification: download parts one at a time, feed into sha256sum via FIFO, delete each part before the next download.
set -u
SCRATCH=/home/hatch/workspace/kingmaker-452-build/pullback-scratch
CLI=/opt/hatch/bin/hatch_gws_cli
mkdir -p "$SCRATCH"
cd "$SCRATCH" || exit 1
LOG="$SCRATCH/verify.log"
: > "$LOG"
rm -f hashfifo hash.out part.bin
mkfifo hashfifo
sha256sum < hashfifo > hash.out &
SUMPID=$!
exec 3> hashfifo
feed() {
  local id="$1" name="$2" expect="$3"
  echo "[$(date -u +%H:%M:%S)] downloading $name ($id)" >> "$LOG"
  "$CLI" drive files get --params "{\"fileId\":\"$id\",\"alt\":\"media\"}" --output "$SCRATCH/part.bin" >> "$LOG" 2>&1
  local rc=$?
  if [ $rc -ne 0 ] || [ ! -f part.bin ]; then
    echo "DOWNLOAD FAILED $name rc=$rc" >> "$LOG"
    exec 3>&-
    wait $SUMPID
    echo "VERIFY ABORTED" >> "$LOG"
    exit 1
  fi
  local sz
  sz=$(stat -c %s part.bin)
  echo "$name downloaded bytes=$sz expected=$expect" >> "$LOG"
  cat part.bin >&3
  rm -f part.bin
  echo "$name fed+deleted" >> "$LOG"
}
feed 1_f1TKYtlU4lz52fwuTtQqLcdcn-4R5zq part-00 524288000
feed 1SlQhh7BWsOyDTKLIXop3yYcrINMSMo1H part-01 524288000
feed 1iB7Q4nip0KIsL43XqkuDnTWDSr7pYCd9 part-02 524288000
feed 1WyzxQBqITsKCbHc9NqUxl7iawRaFRSme part-03 524288000
feed 1cnk51WnJXAcYS98mWlnPuKPYzAkNS9uB part-04 491404918
exec 3>&-
wait $SUMPID
echo "sha256sum output: $(cat hash.out)" >> "$LOG"
echo "VERIFY DONE" >> "$LOG"
