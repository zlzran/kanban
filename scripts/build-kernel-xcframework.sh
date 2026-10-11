#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TOOLS_DIR="$ROOT_DIR/build/mobile-tools"
OUTPUT_DIR="$ROOT_DIR/build/ios"
TEMP_DIR=$(mktemp -d "/tmp/cardex-xcframework.XXXXXX")
NEXT_OUTPUT="$TEMP_DIR/Mobilebridge.xcframework"
GOMOBILE="$TOOLS_DIR/gomobile"
PATH="$TOOLS_DIR:$PATH"
export PATH
GOCACHE="/tmp/cardex-gomobile-build-cache"
CLANG_MODULE_CACHE_PATH="/tmp/cardex-gomobile-clang-cache"
export GOCACHE CLANG_MODULE_CACHE_PATH
trap 'rm -rf "$TEMP_DIR"' EXIT

if [ ! -x "$GOMOBILE" ]; then
  echo "gomobile is missing at $GOMOBILE. Run: npm run setup:kernel:ios" >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
cd "$ROOT_DIR/kernel"
"$GOMOBILE" bind -target=ios -iosversion=16.0 -o "$NEXT_OUTPUT" ./mobilebridge
rm -rf "$OUTPUT_DIR/Mobilebridge.xcframework"
mv "$NEXT_OUTPUT" "$OUTPUT_DIR/Mobilebridge.xcframework"
echo "Built $OUTPUT_DIR/Mobilebridge.xcframework"
