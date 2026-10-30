#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODULE_DIR=/tmp/yishankanban-ios-feature-modules
CACHE_DIR=/tmp/yishankanban-ios-swift-module-cache

mkdir -p "$MODULE_DIR" "$CACHE_DIR"
xcrun --sdk iphonesimulator swiftc -emit-module -parse-as-library \
  -target arm64-apple-ios16.0-simulator -module-name YishanKanbanKernelContract \
  -emit-module-path "$MODULE_DIR/YishanKanbanKernelContract.swiftmodule" \
  "$ROOT/native/ios/YishanKanbanKernelContract/Sources/YishanKanbanKernelContract/KernelV1.generated.swift" \
  "$ROOT/native/ios/YishanKanbanKernelContract/Sources/YishanKanbanKernelContract/KernelTransport.swift" \
  -module-cache-path "$CACHE_DIR"

xcrun --sdk iphonesimulator swiftc -typecheck -parse-as-library \
  -target arm64-apple-ios16.0-simulator -module-name YishanKanbanIOSFeatures \
  -I "$MODULE_DIR" \
  "$ROOT/native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceModel.swift" \
  "$ROOT/native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift" \
  "$ROOT/native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanS3Sync.swift" \
  -module-cache-path "$CACHE_DIR"

echo "iOS 16 SwiftUI feature module typecheck passed."
