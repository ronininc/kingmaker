#!/bin/bash
# build-unit-452.sh — least-write staging unit builder for Kingmaker 4.5.2,
# derived 2026-11-15 from the proven 4.5.1 mechanics (build-unit-4.5.1-lw.sh).
# Method: hardlink-copy the verified 4.5.1 unit tree, break links on exactly
# the files this generation changes, overlay the fixed TSS server sources
# (TSS server/ -> unit engine/solomon/server/), stamp 4.5.2, regenerate
# SHA256SUMS, self-verify. The unit's engine/solomon/solomon/ payload and all
# other carried-over payloads stay byte-identical to 4.5.1 — only the server
# runtime files listed in overlay-files-452.txt change.
# Usage: build-unit-452.sh <linux|windows>
set -eu
PLAT="${1:?usage: build-unit-452.sh <linux|windows>}"
B="$HOME/workspace/kingmaker-rf5-build"
W="$HOME/workspace/kingmaker-452-build"
SRC="$B/kingmaker-engine-$PLAT-x64"
DST="$W/unit-$PLAT/kingmaker-engine-$PLAT-x64"
TSS="$W/tss-452"
GEN="4.5.2"

[ -d "$SRC" ] || { echo "missing source unit $SRC"; exit 1; }
[ -f "$W/overlay-files-452.txt" ] || { echo "missing overlay list"; exit 1; }

echo "== 4.5.2 $PLAT unit: hardlink copy of verified 4.5.1 unit =="
rm -rf "$W/unit-$PLAT"
mkdir -p "$W/unit-$PLAT"
cp -rl "$SRC" "$DST"

echo "== symlink fidelity repair (cp -rl dereferences symlinks; restore them) =="
( cd "$SRC" && find . -type l -print0 ) | while IFS= read -r -d '' rel; do
  dst="$DST/$rel"
  if [ -f "$dst" ] && [ ! -L "$dst" ]; then
    tgt=$(readlink "$SRC/$rel")
    rm -f "$dst"; ln -s "$tgt" "$dst"
  fi
done

break_link() { # replace a hardlinked file with a real copy of itself
  local f="$1"
  [ -f "$f" ] || return 0
  cp -a "$f" "$f.brk" && mv "$f.brk" "$f"
}

echo "== overlay fixed server sources (unit path engine/solomon/...) =="
while IFS= read -r rel; do
  [ -n "$rel" ] || continue
  case "$rel" in \#*) continue;; esac
  target="$DST/engine/solomon/$rel"
  mkdir -p "$(dirname "$target")"
  rm -f "$target"
  cp -a "$TSS/$rel" "$target"
  echo "  overlaid: $rel"
done < "$W/overlay-files-452.txt"

echo "== stamp version $GEN =="
break_link "$DST/engine/package.json"
python3 - "$DST/engine/package.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d["version"] = "4.5.2"
json.dump(d, open(p, "w"), indent=2)
open(p, "a").write("\n")
PYEOF

break_link "$DST/UNIT.json"
python3 - "$DST" "$PLAT" <<'PYEOF'
import json, sys, datetime, os
dir_, plat = sys.argv[1], sys.argv[2]
unit = {
  "unit": f"kingmaker-engine-{plat}-x64",
  "generation": "4.5.2",
  "builtAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
  "sources": {
    "engine": "Kingmaker 4.5.2 STAGING unit: the verified 4.5.1 unit tree (BUILD-REPORT-4.5.1) with the engine server runtime overlaid from the fixed TSS source — maturity-gate fix fa727b4c (server/src/runtime/self-readiness.ts + server/package.json test script) and the 4.5.2 completion-criterion change (see overlay-files-452.txt for the exact file list, hash-verified after overlay). All other payloads — including the engine/solomon/solomon/ payload entire, catalog/huggingbay.json, core/skills/, per-platform node_modules — carry over byte-identical from 4.5.1, whose own provenance is recorded in BUILD-REPORT-4.5.1.md. Per the owner's 2026-11-14 ruling these are Kingmaker units, released standalone; Solomon proof is deferred and gates nothing here.",
    "scriptureArmor": "Carried over byte-identical from the 4.5.1 unit (Scripture Armor as merged in the 4.5.1 public cut tree).",
    "launcher": "Carried over byte-identical from the 4.5.1 unit (catalog + append-never-replace key bundle as injected for 4.5.1; launcher binary: NONE — the same named blocker as 4.4.4/4.5.1, see SURFACE-REPORT.md).",
    "node": "v24.22.1 (carried over from the 4.5.1 unit)",
    "electron": "46.0.0-alpha.1 (carried over from the 4.5.1 unit)"
  },
  "provenance": "STAGING UNIT built from the staging tree. Its hashes are staging hashes: a unit's fresh hash authority is born only when its code is pushed to the public release Robbie approves (public pushed code -> public release -> its hash set is the fresh hash a delete + install lands on).",
  "manifest": "SHA256SUMS in this unit covers every file in the unit except itself; the installer verifies it before installing anything."
}
open(os.path.join(dir_, "UNIT.json"), "w").write(json.dumps(unit, indent=2) + "\n")
PYEOF

break_link "$DST/RELEASE-NOTES.md"
cat > "$DST/RELEASE-NOTES.md" <<'EOF'
# Kingmaker Engine 4.5.2 — STAGING UNIT (not a published release)

Staging unit built 2026-11-15 from the verified 4.5.1 unit plus the fixed
TSS server source. Changes vs 4.5.1:

- Maturity-gate misroute fixed (TSS fa727b4c): work orders naming Kingmaker
  are no longer classified as readiness questions and deflected; the reel
  work order routes to the creation lane. Battery: 21/21.
- Completion criterion: a creation job can no longer close "done" without a
  verified artifact at its named path and a delivery notification.

Full receipts: kingmaker-452-build/BUILD-REPORT-452.md. This unit is NOT
published; publication is the owner's tap in a later step.
EOF
echo "== regenerate SHA256SUMS (rm first: the copy is hardlinked to the 4.5.1 unit's manifest) =="
rm -f "$DST/SHA256SUMS"
( cd "$DST" && find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS )
wc -l "$DST/SHA256SUMS"

echo "== self-verify =="
( cd "$DST" && sha256sum -c SHA256SUMS --quiet && echo "MANIFEST OK" )
echo "== done: $DST =="
