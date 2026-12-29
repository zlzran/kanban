#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TOOLS_DIR="$ROOT_DIR/build/mobile-tools"
OUTPUT_DIR="$ROOT_DIR/build/ios"
TEMP_DIR=$(mktemp -d "/tmp/yishankanban-xcframework.XXXXXX")
NEXT_OUTPUT="$TEMP_DIR/Mobilebridge.xcframework"
GOMOBILE="$TOOLS_DIR/gomobile"
PATH="$TOOLS_DIR:$PATH"
export PATH
GOCACHE="/tmp/yishankanban-gomobile-build-cache"
CLANG_MODULE_CACHE_PATH="/tmp/yishankanban-gomobile-clang-cache"
export GOCACHE CLANG_MODULE_CACHE_PATH
trap 'rm -rf "$TEMP_DIR"' EXIT

if [ ! -x "$GOMOBILE" ]; then
  echo "gomobile is missing at $GOMOBILE. Run: npm run setup:kernel:ios" >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
cd "$ROOT_DIR"
node scripts/generate-kernel-contracts.mjs --check
INPUTS=$(node scripts/ios-kernel-inputs.mjs)
cd "$ROOT_DIR/kernel"
"$GOMOBILE" bind -target=ios -iosversion=16.0 -o "$NEXT_OUTPUT" ./mobilebridge
if [ "$INPUTS" != "$(node "$ROOT_DIR/scripts/ios-kernel-inputs.mjs")" ]; then
  echo "Kernel inputs changed during compilation. Rebuild from the current checkout." >&2
  exit 1
fi
printf '%s\n' "$INPUTS" > "$NEXT_OUTPUT/kernel-inputs.sha256"
rm -rf "$OUTPUT_DIR/Mobilebridge.xcframework"
mv "$NEXT_OUTPUT" "$OUTPUT_DIR/Mobilebridge.xcframework"
echo "Built $OUTPUT_DIR/Mobilebridge.xcframework"
