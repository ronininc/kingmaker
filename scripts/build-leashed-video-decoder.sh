#!/bin/sh
# Build the AV1 software worker from hash-pinned upstream archives.
set -eu
[ "$#" = 3 ] || { echo "usage: $0 ffmpeg-9.1.tar.xz dav1d-1.5.3.tar.gz output-directory" >&2; exit 2; }
here="$(cd "$(dirname "$0")/.." && pwd -P)"
ffmpeg=$1
dav1d=$2
out=$3
check() {
  actual=$(shasum -a 256 "$2")
  [ "${actual%% *}" = "$1" ] || { echo 'Decoder source hash mismatch' >&2; exit 1; }
}
check 1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 "$ffmpeg"
check cbe212b02faf8c6eed5b6d55ef8a6e363aaab83f15112e960701a9c3df813686 "$dav1d"

work=$(mktemp -d "${TMPDIR:-/tmp}/kingmaker-video-decoder.XXXXXX")
echo "Decoder build directory: $work"
mkdir -p "$work/ffmpeg" "$work/dav1d" "$work/ffbuild" "$out"
tar -xJf "$ffmpeg" -C "$work/ffmpeg" --strip-components 1
tar -xzf "$dav1d" -C "$work/dav1d" --strip-components 1
# FFmpeg probes these on Darwin even with the Apple decoder disabled.
sed -i '' -E '/^check_apple_framework (CoreFoundation|CoreMedia|CoreVideo|CoreAudio)$/d' "$work/ffmpeg/configure"
patch -d "$work/ffmpeg" -p1 < "$here/native/video-decode/ffmpeg-disable-url-io.patch"
uv tool run --from meson==1.9.2 meson setup "$work/davbuild" "$work/dav1d" \
  --prefix="$work/prefix" --default-library=static -Denable_tools=false -Denable_tests=false -Denable_asm=false
ninja -C "$work/davbuild" -j3 install
(
  cd "$work/ffbuild"
  PKG_CONFIG_PATH="$work/prefix/lib/pkgconfig" "$work/ffmpeg/configure" \
    --disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug \
    --disable-programs --disable-avdevice --disable-avfilter --disable-swresample --disable-videotoolbox --disable-audiotoolbox \
    --enable-libdav1d --enable-demuxer=mov --enable-decoder=libdav1d --enable-swscale
  make -j3
  clang -Wall -Wextra -Werror -O2 -Wl,-dead_strip -I"$work/ffmpeg" -I. \
    "$here/native/video-decode/main.c" libavformat/libavformat.a libavcodec/libavcodec.a \
    libswscale/libswscale.a libavutil/libavutil.a "$work/prefix/lib/libdav1d.a" -o video-decode
)
links=$(otool -L "$work/ffbuild/video-decode")
printf '%s\n' "$links"
[ "$(printf '%s\n' "$links" | awk 'NR > 1 && $1 !~ /^\/usr\/lib\// { n++ } END { print n+0 }')" = 0 ]
install -m 755 "$work/ffbuild/video-decode" "$out/video-decode"
install -m 644 "$work/ffmpeg/COPYING.LGPLv2.1" "$out/LICENSE.video-decode.ffmpeg"
install -m 644 "$work/dav1d/COPYING" "$out/LICENSE.video-decode.dav1d"
shasum -a 256 "$out/video-decode"
shasum -a 256 "$out/video-decode" | awk '{ print $1 }' > "$out/video-decode.sha256"
