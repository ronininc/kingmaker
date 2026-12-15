#!/bin/bash
set -euo pipefail
source_dir="${1:?provide a fresh llama.cpp checkout}"
output_dir="${2:?provide an output directory}"
here="$(cd -- "$(dirname -- "$0")" && pwd)"
revision=b29c606e28a01b1bc8c1351026a0fa6e616bf6c4
[[ "$(git -C "$source_dir" rev-parse HEAD)" == "$revision" ]]
[[ -z "$(git -C "$source_dir" status --porcelain)" ]]
mkdir -p -- "$output_dir"
output_dir="$(cd -- "$output_dir" && pwd)"
git -C "$source_dir" apply "$here/llama-optional-tensors.patch"
git -C "$source_dir" apply "$here/llama-qwen35-layout.patch"
cmake -S "$source_dir" -B "$output_dir/cmake" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DLLAMA_USE_SYSTEM_GGML=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_SERVER=OFF -DLLAMA_CURL=OFF -DBUILD_SHARED_LIBS=ON
cmake --build "$output_dir/cmake" --target llama --parallel 2
prefix="$(brew --prefix ggml)"
c++ -std=c++17 -O2 -I"$source_dir/include" -I"$prefix/include" "$here/main.cpp" \
  -L"$output_dir/cmake/bin" -L"$prefix/lib" -Wl,-rpath,"$output_dir/cmake/bin" \
  -lllama -lggml -lggml-base -o "$output_dir/jev-tensor-slot"
shasum -a 256 "$output_dir/jev-tensor-slot" "$output_dir/cmake/bin/libllama.0.4.1.dylib"
