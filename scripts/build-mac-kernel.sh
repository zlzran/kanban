#!/bin/sh
set -eu
cd "$(dirname "$0")/../kernel"
mkdir -p ../build/native
tmp=$(mktemp -d ../build/native/kernel.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export GOCACHE=/tmp/yishankanban-go-build-cache GOOS=darwin CGO_ENABLED=0
for arch in arm64 amd64; do
  GOARCH=$arch go build -trimpath -o "$tmp/$arch" ./cmd/yishankanban-kernel
done
lipo -create "$tmp/arm64" "$tmp/amd64" -output "$tmp/kernel"
architectures=$(lipo -archs "$tmp/kernel")
for arch in arm64 x86_64; do
  case " $architectures " in
    *" $arch "*) ;;
    *) echo "Missing $arch in Kernel binary" >&2; exit 1 ;;
  esac
done
chmod 755 "$tmp/kernel"
mv "$tmp/kernel" ../build/native/yishankanban-kernel-universal
