#!/bin/bash
# Compiles the reader to WebAssembly for the scanner page: no C library, 128-bit vectors. Needs clang and lld. Version 18 gives the committed
# file, so it is taken if it is there under its own name.
#
#   still/core/build-wasm.sh           writes still/core/lux.wasm
#   still/core/build-wasm.sh --check   fails if the committed file is not what the sources give
set -e
cd "$(dirname "$0")"
out=lux.wasm
[ "$1" = --check ] && out=$(mktemp)
exports=(lux_reset lux_add lux_add_planes lux_solve lux_payload lux_info lux_class_count lux_class_bytes lux_encode __heap_base)
"$(command -v clang-18 || echo clang)" --target=wasm32 -O3 -msimd128 -mbulk-memory -mnontrapping-fptoint -ffast-math -ffreestanding -nostdlib -fvisibility=hidden \
  -Wall -Wextra -Wno-unused-function -Wl,--no-entry -Wl,--strip-all -Wl,--export-memory -Wl,-z,stack-size=1048576 \
  "${exports[@]/#/-Wl,--export=}" -o "$out" lux.c
if [ "$1" = --check ]; then
  cmp "$out" lux.wasm && echo "lux.wasm is up to date"
else
  ls -l "$out"
fi
