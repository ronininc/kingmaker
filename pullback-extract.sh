#!/bin/bash
# Extraction pass: one part on disk at a time, fed into a FIFO consumed by tar -xzf - into a fresh install dir.
set -u
SCRATCH=/home/hatch/workspace/kingmaker-452-build/pullback-scratch
INSTALL=/home/hatch/workspace/kingmaker-452-build/pullback-install
CLI=/opt/hatch/bin/hatch_gws_cli
mkdir -p "$SCRATCH" "$INSTALL"
cd "$SCRATCH" || exit 1
LOG="$SCRATCH/extract.log"
: > "$LOG"
rm -f tarfifo part.bin
mkfifo tarfifo
tar -xzf - -C "$INSTALL" < tarfifo > tar.out 2> tar.err &
TARPID=$!
exec 3> tarfifo
declare -A IDS=( [00]=1_f1TKYtlU4lz52fwuTtQqLcdcn-4R5zq [01]=1SlQhh7BWsOyDTKLIXop3yYcrINMSMo1H [02]=1iB7Q4nip0KIsL43XqkuDnTWDSr7pYCd9 [03]=1WyzxQBqITsKCbHc9NqUxl7iawRaFRSme [04]=1cnk51WnJXAcYS98mWlnPuKPYzAkNS9uB )
declare -A EXP=( [00]=524288000 [01]=524288000 [02]=524288000 [03]=524288000 [04]=491404918 )
STOPPED=""
for p in 00 01 02 03 04; do
  if ! kill -0 $TARPID 2>/dev/null; then STOPPED="tar died before part-$p download"; break; fi
  echo "[$(date -u +%H:%M:%S)] downloading part-$p" >> "$LOG"
  "$CLI" drive files get --params "{\"fileId\":\"${IDS[$p]}\",\"alt\":\"media\"}" --output "$SCRATCH/part.bin" >> "$LOG" 2>&1
  rc=$?
  sz=0; [ -f part.bin ] && sz=$(stat -c %s part.bin)
  echo "part-$p download rc=$rc bytes=$sz expected=${EXP[$p]}" >> "$LOG"
  if [ $rc -ne 0 ] || [ "$sz" != "${EXP[$p]}" ]; then STOPPED="download failed part-$p rc=$rc"; break; fi
  cat part.bin >&3 2>> "$LOG"
  crc=$?
  rm -f part.bin
  echo "part-$p fed (cat rc=$crc); extracted so far: $(du -sb "$INSTALL" | cut -f1) bytes" >> "$LOG"
  if [ $crc -ne 0 ]; then STOPPED="feed failed part-$p cat rc=$crc (tar likely died)"; break; fi
done
exec 3>&-
wait $TARPID; TARRC=$?
echo "tar exit code: $TARRC" >> "$LOG"
[ -n "$STOPPED" ] && echo "STOPPED: $STOPPED" >> "$LOG"
echo "tar stderr (tail):" >> "$LOG"; tail -5 tar.err >> "$LOG" 2>/dev/null
echo "extracted bytes: $(du -sb "$INSTALL" | cut -f1)" >> "$LOG"
echo "extracted files: $(find "$INSTALL" | wc -l)" >> "$LOG"
echo "EXTRACT DONE" >> "$LOG"
