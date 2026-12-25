# The new tests against the installer as it was (they must fail), then every test that reads the installer against the new one.
sw_vers -productVersion
npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1
cp installer/engine.sh /tmp/engine.new.sh
cp .lab/engine.before.sh installer/engine.sh; chmod +x installer/engine.sh
node --test --test-name-pattern='tools-only|second run' test/installer.test.mjs > "$OUT/before.txt" 2>&1; before=$?
echo "── the installer as it was: exit $before (must not be 0)"; grep -E "^(ℹ (tests|pass|fail)|✖ |✔ )" "$OUT/before.txt" | sort -u | cut -c1-200
cp /tmp/engine.new.sh installer/engine.sh; git diff --stat | cat
files=$(grep -ln "engine\.sh\|ENGINE" test/*.test.mjs)
node --test --test-timeout=600000 $files > "$OUT/after.txt" 2>&1; after=$?
echo "── the installer with the switch: exit $after"; echo "$files" | tr '\n' ' '; echo
grep -E "^ℹ (tests|pass|fail|skipped|duration)" "$OUT/after.txt"; grep -E "^ *✖ " "$OUT/after.txt" | sort -u | head -40; grep -E "tools-only|second run" "$OUT/after.txt" | sort -u | head
[ "$before" != 0 ] && [ "$after" = 0 ]
