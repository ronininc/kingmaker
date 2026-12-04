#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ASSET_DIR="${SOLOMON_AD_ASSET_DIR:-$REPO_ROOT/.codex-build/solomon-ad-v2-assets}"
SOURCE_DIR="${SOLOMON_AD_SOURCE_DIR:-$REPO_ROOT/solomon files./artifacts/launch}"
RASTER_DIR="$ASSET_DIR/raster"
SCENE_DIR="$ASSET_DIR/scenes"
OUTPUT="${SOLOMON_AD_OUTPUT:-$REPO_ROOT/output/solomon-app-instagram-v2.mp4}"
FONT_BOLD="/System/Library/Fonts/Supplemental/Arial Bold.ttf"
FONT_REGULAR="/System/Library/Fonts/Supplemental/Arial.ttf"

mkdir -p "$RASTER_DIR" "$SCENE_DIR" "$(dirname "$OUTPUT")"

for source in "$SOURCE_DIR"/*.svg; do
  name="$(basename "$source" .svg)"
  magick -font "$FONT_REGULAR" -background '#05070A' "$source" "$RASTER_DIR/$name.png"
done

render_scene() {
  local output="$1" asset="$2" accent="$3" eyebrow="$4"
  local headline_one="$5" headline_two="$6" supporting="$7" footer="$8"

  magick -size 1080x1920 xc:'#05070A' \
    -fill '#111A27' -draw 'roundrectangle 39,589 1041,1191 22,22' \
    \( "$asset" -resize '960x540!' \) \
    -geometry +60+610 -composite \
    -fill "$accent" -draw 'rectangle 40,144 158,149' \
    -font "$FONT_BOLD" -fill "$accent" -pointsize 25 -annotate +40+190 "$eyebrow" \
    -font "$FONT_BOLD" -fill white -pointsize 74 -annotate +40+295 "$headline_one" \
    -font "$FONT_BOLD" -fill white -pointsize 74 -annotate +40+385 "$headline_two" \
    -font "$FONT_REGULAR" -fill '#CAD2DF' -pointsize 32 -annotate +40+1325 "$supporting" \
    -font "$FONT_BOLD" -fill '#8793A8' -pointsize 24 -annotate +40+1785 "$footer" \
    "$output"
}

render_scene "$SCENE_DIR/scene-01.png" \
  "$RASTER_DIR/solomon-idle-orb.png" '#D8B65A' 'SOLOMON  /  RONIN INC' \
  'NOT A CHATBOT.' 'A STANDALONE SYSTEM.' \
  'Solomon owns the workspace — from decision to proof.' \
  'THE GOVERNED BUSINESS OPERATING SYSTEM'

render_scene "$SCENE_DIR/scene-02.png" \
  "$RASTER_DIR/ecosystem-canonical-canvas.png" '#D8B65A' '01  /  SEE THE WHOLE OPERATION' \
  'ONE SYSTEM.' 'EVERY OPERATION.' \
  'Strategy · decisions · delivery · proof' \
  'SOLOMON  /  OPERATIONS MAP'

render_scene "$SCENE_DIR/scene-03.png" \
  "$RASTER_DIR/solomon-decision-working-dashboard.png" '#41D69B' '02  /  DECIDE' \
  'DECISIONS BUILT' 'ON EVIDENCE.' \
  'Sources, confidence and risk stay visible.' \
  'SOLOMON  /  DECISION ENGINE'

render_scene "$SCENE_DIR/scene-04.png" \
  "$RASTER_DIR/codegen-working-dashboard.png" '#59AFFF' '03  /  BUILD' \
  'NATIVE WORKSPACES.' 'REAL OUTPUT.' \
  'Software, media and operational assets.' \
  'SOLOMON  /  CODEGEN'

render_scene "$SCENE_DIR/scene-05.png" \
  "$RASTER_DIR/fabrication-planning-dashboard.png" '#E8C466' '04  /  FABRICATE' \
  'FROM CONSTRAINTS' 'TO PRODUCTION.' \
  'Plans physical output with verification built in.' \
  'SOLOMON  /  FABRICATION'

render_scene "$SCENE_DIR/scene-06.png" \
  "$RASTER_DIR/solomon-workspace-working.png" '#D8B65A' '05  /  GOVERN' \
  'PERMISSION FIRST.' 'PROOF AFTER.' \
  'Every action stays controlled and accountable.' \
  'SOLOMON  /  GOVERNED RUNTIME'

render_scene "$SCENE_DIR/scene-07.png" \
  "$RASTER_DIR/solomon-idle-orb.png" '#D8B65A' 'SOLOMON  /  RONIN INC' \
  'THE SYSTEM THAT' 'RUNS THE WORK.' \
  'A complete operating environment for governed work.' \
  'EXPLORE SOLOMON  →  RONININC.ORG'

ffmpeg -y -hide_banner \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-01.png" \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-02.png" \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-03.png" \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-04.png" \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-05.png" \
  -loop 1 -t 3.0 -i "$SCENE_DIR/scene-06.png" \
  -loop 1 -t 3.2 -i "$SCENE_DIR/scene-07.png" \
  -f lavfi -t 18.96 -i "aevalsrc=0.032*sin(2*PI*55*t)+0.014*sin(2*PI*110*t)*(0.55+0.45*cos(2*PI*0.5*t))+0.018*sin(2*PI*220*t)*exp(-8*mod(t\,2)):s=48000" \
  -filter_complex "
    [0:v]scale=1080:1920,zoompan=z='min(zoom+0.00010,1.012)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v0];
    [1:v]scale=1080:1920,zoompan=z='min(zoom+0.00011,1.013)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v1];
    [2:v]scale=1080:1920,zoompan=z='min(zoom+0.00010,1.012)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v2];
    [3:v]scale=1080:1920,zoompan=z='min(zoom+0.00011,1.013)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v3];
    [4:v]scale=1080:1920,zoompan=z='min(zoom+0.00010,1.012)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v4];
    [5:v]scale=1080:1920,zoompan=z='min(zoom+0.00011,1.013)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v5];
    [6:v]scale=1080:1920,zoompan=z='min(zoom+0.00008,1.010)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=96:s=1080x1920:fps=30,format=yuv420p,setpts=PTS-STARTPTS[v6];
    [v0][v1]xfade=transition=fade:duration=0.32:offset=2.68[x1];
    [x1][v2]xfade=transition=fade:duration=0.32:offset=5.36[x2];
    [x2][v3]xfade=transition=fade:duration=0.32:offset=8.04[x3];
    [x3][v4]xfade=transition=fade:duration=0.32:offset=10.72[x4];
    [x4][v5]xfade=transition=fade:duration=0.32:offset=13.40[x5];
    [x5][v6]xfade=transition=fade:duration=0.32:offset=16.08,format=yuv420p[vout];
    [7:a]lowpass=f=1600,highpass=f=35,afade=t=in:st=0:d=1.1,afade=t=out:st=17.7:d=1.1,volume=0.9[aout]
  " \
  -map "[vout]" -map "[aout]" \
  -t 18.96 -r 30 -c:v libx264 -preset slow -crf 18 -profile:v high -level 4.2 \
  -c:a aac -b:a 192k -movflags +faststart "$OUTPUT"

printf 'Rendered %s\n' "$OUTPUT"
