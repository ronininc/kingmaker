# A quarter of Kingmaker's own test suite, each file on its own. $OUT/failed.txt lists every test that failed, $OUT/numbers.txt the counts.
npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1
sudo apt-get update -qq > /dev/null 2>&1; sudo apt-get install -y -qq ffmpeg jq > /dev/null 2>&1
[ "$SHARD" = 0 ] && { npm run -s typecheck > "$OUT/typecheck.txt" 2>&1; echo "typecheck exit $?" | tee -a "$OUT/typecheck.txt"; }
export KINGMAKER_TEST_SHARD=$SHARD KINGMAKER_TEST_SHARDS=$SHARDS KINGMAKER_TEST_FILE_TIMEOUT_MS=180000 KINGMAKER_TEST_OUTPUT_DIR="$OUT/results"
node scripts/run-test-shard.mjs > "$OUT/tests.txt" 2>&1; code=$?
grep -E "^ *✖ " "$OUT/tests.txt" | grep -v "failing tests:" | sed -E 's/ \([0-9.]+ms\)//' | sort -u > "$OUT/failed.txt"
for k in tests pass fail skipped; do echo "$k $(grep -E "^ℹ $k " "$OUT/tests.txt" | awk '{s+=$3} END {print s+0}')"; done | tee "$OUT/numbers.txt"
cat "$OUT/failed.txt"; exit $code
