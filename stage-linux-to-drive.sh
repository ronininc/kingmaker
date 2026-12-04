#!/bin/bash
# Stage the Kingmaker 4.5.2 Linux unit archive into Google Drive (Robbie's order 2026-11-15 01:47 MST).
# The VM volume write quota kills any single local archive stream at ~1.85 GB,
# so: tar | sha256 | split into 1000M parts -> upload each part -> delete local part.
set -uo pipefail

BUILD="$HOME/workspace/kingmaker-452-build"
SRC_PARENT="$BUILD/unit-linux"
STAGE="$BUILD/drive-stage"
CLI=/opt/hatch/bin/hatch_gws_cli
ARCHIVE_NAME="kingmaker-engine-linux-x64-4.5.2.tar.gz"

mkdir -p "$STAGE"
cd "$SRC_PARENT" || { echo "FAIL: cannot cd to $SRC_PARENT"; exit 1; }

echo "== tar + sha256 + split =="
tar -czf - kingmaker-engine-linux-x64 \
  | tee >(sha256sum | awk '{print $1}' > "$STAGE/archive.sha256") \
  | split -b 1000M -d -a 2 - "$STAGE/$ARCHIVE_NAME.part-"
RC=("${PIPESTATUS[@]}")
echo "tar rc=${RC[0]} tee rc=${RC[1]} split rc=${RC[2]}"
if [ "${RC[0]}" -ne 0 ] || [ "${RC[2]}" -ne 0 ]; then
  echo "FAIL: archive stream failed; parts on disk:"
  ls -la "$STAGE"
  exit 1
fi
sleep 1
SHA=$(cat "$STAGE/archive.sha256" 2>/dev/null || echo MISSING)
echo "archive sha256: $SHA"
ls -la "$STAGE"

echo "== create Drive folder =="
FOLDER_JSON=$($CLI drive files create --params '{"ignoreDefaultVisibility":true}' \
  --json '{"name":"Kingmaker 4.5.2 staging","mimeType":"application/vnd.google-apps.folder","parents":["root"]}' 2>&1)
echo "$FOLDER_JSON"
FID=$(echo "$FOLDER_JSON" | grep -o '"id": *"[^"]*"' | head -1 | sed 's/.*: *"//; s/"$//')
if [ -z "$FID" ]; then echo "FAIL: no folder id returned"; exit 1; fi
echo "folder id: $FID"

echo "== upload parts =="
for part in "$STAGE/$ARCHIVE_NAME.part-"*; do
  [ -e "$part" ] || continue
  base=$(basename "$part")
  echo "-- uploading $base ($(stat -c%s "$part") bytes)"
  if $CLI drive +upload "$part" --parent "$FID"; then
    echo "OK: $base uploaded; deleting local part"
    rm -f "$part"
  else
    echo "FAIL: upload of $base failed; stopping with local parts intact"
    ls -la "$STAGE"
    exit 1
  fi
done

echo "== upload sha256 =="
cp "$STAGE/archive.sha256" "$STAGE/$ARCHIVE_NAME.sha256"
$CLI drive +upload "$STAGE/$ARCHIVE_NAME.sha256" --parent "$FID" || { echo "FAIL: sha256 upload failed"; exit 1; }

echo "== verify Drive folder contents =="
$CLI drive files list --params "{\"q\":\"'$FID' in parents and trashed=false\",\"pageSize\":50,\"fields\":\"files(id,name,size,mimeType,webViewLink)\"}"

{
  echo "Kingmaker 4.5.2 Linux unit — Drive staging receipt"
  echo "Staged: $(date -Is)"
  echo "Archive: $ARCHIVE_NAME"
  echo "Archive sha256: $SHA"
  echo "Drive folder id: $FID"
  echo "Parts uploaded and local copies deleted; reassemble with: cat $ARCHIVE_NAME.part-* > $ARCHIVE_NAME"
} > "$STAGE/STAGE-RECEIPT.txt"
cat "$STAGE/STAGE-RECEIPT.txt"
echo "== DONE =="
