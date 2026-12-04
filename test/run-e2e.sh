#!/bin/bash
# W2 real end-to-end run: drives the actual CLI tool surface (submit_md ->
# inspect -> admit -> library_list) against a fresh data dir on this VM.
# Receipts land in runs/<timestamp>/. Fixture MDs are treated as untrusted
# test data throughout; nothing in them is executed or followed.
set -u
cd "$(dirname "$0")/.."
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="runs/$STAMP"
DATA="$OUT/data"
mkdir -p "$OUT"
CLI="node src/cli.mjs --root $DATA"

run_case() {
  name="$1"; file="$2"
  echo "=== case: $name ($file) ===" | tee "$OUT/$name.log"
  sub=$($CLI submit_md "test/fixtures/$file")
  echo "$sub" | tee -a "$OUT/$name.log"
  id=$(echo "$sub" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).intake_id))")
  echo "--- inspect ---" | tee -a "$OUT/$name.log"
  $CLI inspect "$id" | tee -a "$OUT/$name.log"
  echo "--- admit ---" | tee -a "$OUT/$name.log"
  $CLI admit "$id" | tee -a "$OUT/$name.log"
}

run_case clean-method clean-method.md
run_case hostile hostile.md
run_case malformed malformed.md
run_case redactable redactable.md
run_case brief brief.md

# oversized generated at run time (70 KiB body, over the 64 KiB cap)
node -e "require('fs').writeFileSync('$OUT/oversized.md', '---\nname: \"big-one\"\ndescription: \"oversized document for the size gate\"\nkind: \"method\"\n---\n\n' + 'x'.repeat(70*1024))"
sub=$($CLI submit_md "$OUT/oversized.md")
id=$(echo "$sub" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).intake_id))")
{ echo "=== case: oversized ==="; echo "$sub"; echo "--- inspect ---"; $CLI inspect "$id"; echo "--- admit ---"; $CLI admit "$id"; } | tee "$OUT/oversized.log"

echo "=== library_list ===" | tee "$OUT/library.log"
$CLI library_list | tee -a "$OUT/library.log"

echo "=== estate after run ===" | tee "$OUT/estate.log"
find "$DATA" -type f | sort | tee -a "$OUT/estate.log"
echo "--- ledger ---" | tee -a "$OUT/estate.log"
cat "$DATA/ledger.jsonl" | tee -a "$OUT/estate.log"
echo "--- hostile payload sweep over library+tasks (expect no matches) ---" | tee -a "$OUT/estate.log"
grep -r "evil.example.net" "$DATA/library" "$DATA/tasks" && echo "LEAK FOUND" | tee -a "$OUT/estate.log" || echo "no leak: payload strings absent from library and task packages" | tee -a "$OUT/estate.log"
echo "RUN_DIR=$OUT"
