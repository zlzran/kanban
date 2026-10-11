#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODULE_DIR=/tmp/cardex-ios-feature-modules
CACHE_DIR=/tmp/cardex-ios-swift-module-cache

mkdir -p "$MODULE_DIR" "$CACHE_DIR"
xcrun --sdk iphonesimulator swiftc -emit-module -parse-as-library \
  -target arm64-apple-ios16.0-simulator -module-name CardexKernelContract \
  -emit-module-path "$MODULE_DIR/CardexKernelContract.swiftmodule" \
  "$ROOT/native/ios/CardexKernelContract/Sources/CardexKernelContract/KernelV1.generated.swift" \
  "$ROOT/native/ios/CardexKernelContract/Sources/CardexKernelContract/KernelTransport.swift" \
  -module-cache-path "$CACHE_DIR"

xcrun --sdk iphonesimulator swiftc -typecheck -parse-as-library \
  -target arm64-apple-ios16.0-simulator -module-name CardexIOSFeatures \
  -I "$MODULE_DIR" \
  "$ROOT/native/ios/CardexKernelContract/Sources/CardexIOSFeatures/CardexWorkspaceModel.swift" \
  "$ROOT/native/ios/CardexKernelContract/Sources/CardexIOSFeatures/CardexWorkspaceView.swift" \
  "$ROOT/native/ios/CardexKernelContract/Sources/CardexIOSFeatures/CardexS3Sync.swift" \
  -module-cache-path "$CACHE_DIR"

echo "iOS 16 SwiftUI feature module typecheck passed."
