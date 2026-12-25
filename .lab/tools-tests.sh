# Every installer test against the installer as it is on main (only the new ones may fail), then every test that reads the installer against the new one.
sw_vers -productVersion
npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1
only() { sed -n '1,/failing tests/p' "$1" | grep -E "^ *✖ " | grep -v "failing tests" | sed -E 's/ \([0-9.]+ms\)//' | sort -u; }
cp installer/engine.sh /tmp/engine.new.sh
cp .lab/engine.before.sh installer/engine.sh; chmod +x installer/engine.sh
node --test --test-timeout=300000 test/installer.test.mjs > "$OUT/before.txt" 2>&1; before=$?
echo "── the installer as on main: exit $before (must not be 0)"; grep -E "^ℹ (tests|pass|fail|skipped)" "$OUT/before.txt"; only "$OUT/before.txt"
others="$(only "$OUT/before.txt" | grep -v -e 'tools-only' -e 'a second run that finds another one' || true)"; [ -z "$others" ] || echo "NOT RIGHT: older tests fail with the installer as on main: $others"
cp /tmp/engine.new.sh installer/engine.sh; git diff --stat | cat
files=$(grep -ln "engine\.sh\|ENGINE" test/*.test.mjs)
node --test --test-timeout=300000 $files > "$OUT/after.txt" 2>&1; after=$?
echo "── the installer with the switch: exit $after"; echo "$files" | tr '\n' ' '; echo
grep -E "^ℹ (tests|pass|fail|skipped|duration)" "$OUT/after.txt"; only "$OUT/after.txt"; grep -E "✔ .*(tools-only|second run)" "$OUT/after.txt" | sort -u | head
echo "══ why, with the switch"; sed -n '/failing tests/,$p' "$OUT/after.txt" | cut -c1-900 | head -260
[ "$before" != 0 ] && [ -z "$others" ] && [ "$after" = 0 ]
