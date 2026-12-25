# The Mac app compiled with Apple's compiler, then opened on this Mac by the branch's own picture script when it has one (.lab/pictures.sh).
sudo xcode-select -s "$(ls -d /Applications/Xcode_*.app | grep -E 'Xcode_[0-9.]+\.app$' | sort -V | tail -1)"; xcrun swiftc --version 2>&1 | head -1
export APP_BIN="$RUNNER_TEMP/Kingmaker"
xcrun swiftc -O -target arm64-apple-macosx14.0 -o "$APP_BIN" app/Kingmaker.swift -framework AppKit -framework ApplicationServices -framework QuartzCore -framework ServiceManagement > "$OUT/swiftc.txt" 2>&1; code=$?
grep -E "error:|warning:" "$OUT/swiftc.txt" | sort | uniq -c | sort -rn | head -40; echo "swiftc exit $code"; [ $code = 0 ] || exit $code
npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1
if [ -f .lab/pictures.sh ]; then mkdir -p "$OUT/pictures"; PICTURES="$OUT/pictures" bash .lab/pictures.sh; code=$?; ls -la "$OUT/pictures"; fi
if [ -f .lab/mac-tests.txt ]; then node --test $(cat .lab/mac-tests.txt) > "$OUT/mac-tests.txt" 2>&1; t=$?; tail -40 "$OUT/mac-tests.txt"; [ $t = 0 ] || code=$t; fi
exit $code
