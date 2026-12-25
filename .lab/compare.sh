# The same installer tests with the installer as it is on main and with the switch, so a fault of the machine is told from a fault of the change.
sw_vers -productVersion; for t in codesign plutil bsdtar hdiutil python3 git brew tart xcode-select; do printf '%s: ' "$t"; command -v "$t" || echo none; done
npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1
cp installer/engine.sh /tmp/engine.new.sh; cp test/installer.test.mjs /tmp/new.test.mjs
cp .lab/engine.before.sh installer/engine.sh; chmod +x installer/engine.sh
node --test --test-timeout=600000 test/installer.test.mjs > "$OUT/main.txt" 2>&1; echo "── installer as on main: exit $?"
cp /tmp/engine.new.sh installer/engine.sh
node --test --test-timeout=600000 test/installer.test.mjs > "$OUT/switch.txt" 2>&1; echo "── installer with the switch: exit $?"
for f in main switch; do echo "══ $f"; grep -E "^ℹ (tests|pass|fail|skipped)" "$OUT/$f.txt"; sed -n '1,/failing tests/p' "$OUT/$f.txt" | grep -E "^ *✖ " | sed -E 's/ \([0-9.]+ms\)//' | sort -u; done
echo "══ why, on main"; sed -n '/failing tests/,$p' "$OUT/main.txt" | cut -c1-700 | head -150
echo "══ why, with the switch"; sed -n '/failing tests/,$p' "$OUT/switch.txt" | cut -c1-900 | head -260
