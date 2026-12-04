#!/bin/bash
# v2 wrapper: create the Drive staging folder, then run the interleaved streamer.
set -uo pipefail
CLI=/opt/hatch/bin/hatch_gws_cli
FOLDER_JSON=$($CLI drive files create --params '{"ignoreDefaultVisibility":true}' \
  --json '{"name":"Kingmaker 4.5.2 staging","mimeType":"application/vnd.google-apps.folder","parents":["root"]}' 2>&1)
echo "$FOLDER_JSON"
FID=$(echo "$FOLDER_JSON" | grep -o '"id": *"[^"]*"' | head -1 | sed 's/.*: *"//; s/"$//')
if [ -z "$FID" ]; then echo "FAIL: no staging folder id"; exit 1; fi
echo "staging folder id: $FID"
python3 "$HOME/workspace/kingmaker-452-build/stage2.py" "$FID"
RC=$?
echo "== verify Drive folder contents =="
$CLI drive files list --params "{\"q\":\"'$FID' in parents and trashed=false\",\"pageSize\":50,\"fields\":\"files(id,name,size,mimeType,webViewLink)\"}"
exit $RC
